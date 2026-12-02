import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  ApiError, isAccountDisabledAnswer, isAccountDisabledError, requestLanguage,
  setAccountDisabledHandler, setUnauthorizedHandler,
} from '@/lib/api/client';
import { fieldErrorFrom, type FieldError } from '@/lib/api-errors';
import { toE164 } from '@/lib/country';
import { logger } from '@/lib/logger';
import type { DialCode, IsoCountryCode, User } from '@/types';

// ── Raw API shapes ────────────────────────────────────────────────────────────

interface LoginResponse {
  message?: string;
}

interface VerifyOtpResponse {
  token: string;
  user?: {
    id: number | string;
    name: string;
    email: string;
    role?: string;
  };
}

// ── Store ─────────────────────────────────────────────────────────────────────

/** The market this operator signs in to. Persisted, so re-login pre-selects it. */
export interface LoginCountry {
  isoCountryCode: IsoCountryCode;
  dialCode: DialCode;
}

export interface SendOtpInput {
  /** National number — the digits after the dial code, no trunk `0`. */
  phone: string;
  country: LoginCountry;
}

/**
 * Outcome of an auth call.
 *
 * `fieldError` is set when the backend rejected an *input* — an unsupported
 * country or a number that does not match it. Those never touch the store's
 * `error`, are never a reason to sign out, and are the caller's to render next
 * to the offending field. Everything else lands in `error` as before.
 */
export interface AuthResult {
  ok: boolean;
  fieldError?: FieldError;
}

/**
 * Why the app signed the operator out on its own, for the login page to say.
 *
 * - `not_fleet_admin` — the shared staff OTP login let a non-fleet-admin account
 *   (e.g. a superadmin) in, and `/fleet-admin/me` answered 403.
 * - `session_expired` — an authenticated request answered 401: the token
 *   expired or was revoked.
 * - `revoke_unconfirmed` — the operator signed out, but the server did not
 *   confirm it revoked the token (network error, timeout or a non-2xx answer).
 *   The session ended in this browser only, and the login page says so (FA-004).
 * - `account_disabled` — a request answered 403 with an `account_*` error
 *   code: the account is blocked or inactive, and the backend refuses it
 *   everywhere (FAQ-7).
 */
export type SignOutReason = 'not_fleet_admin' | 'session_expired' | 'revoke_unconfirmed' | 'account_disabled';

const SIGN_OUT_REASONS: readonly SignOutReason[] = [
  'not_fleet_admin', 'session_expired', 'revoke_unconfirmed', 'account_disabled',
];

/**
 * The store's `error` when an auth request never reached the server. It is the
 * one auth failure with no server message to show, so the pages word it
 * themselves, in the UI language (`auth.cannotConnect`).
 */
export const AUTH_NETWORK_ERROR = 'network_error';

/**
 * The store's `error` when sign-in itself was refused because the account is
 * blocked or inactive (403 `account_*` from login or verify-OTP). The two
 * sign-in screens show their own sentence for it, inline (`auth.accountDisabled`).
 */
export const AUTH_ACCOUNT_DISABLED = 'account_disabled';

class AuthNetworkError extends Error {
  constructor() {
    super('Cannot connect to the server.');
    this.name = 'AuthNetworkError';
  }
}

// ── Sign-out reason across a full page load ──────────────────────────────────
//
// The reason lives in memory, so a full reload loses it — and the payment
// callback leaves by `window.location`. It is therefore also kept in
// sessionStorage until the login page has shown it once.

const SIGN_OUT_REASON_KEY = 'myvego.signOutReason';

function storeSignOutReason(reason: SignOutReason | null): void {
  try {
    if (reason) sessionStorage.setItem(SIGN_OUT_REASON_KEY, reason);
    else sessionStorage.removeItem(SIGN_OUT_REASON_KEY);
  } catch {
    // Storage blocked: the in-memory reason still covers in-app navigation.
  }
}

/** Read and remove the stored reason, so it is shown once. */
function takeStoredSignOutReason(): SignOutReason | null {
  try {
    const stored = sessionStorage.getItem(SIGN_OUT_REASON_KEY);
    sessionStorage.removeItem(SIGN_OUT_REASON_KEY);
    return SIGN_OUT_REASONS.find((reason) => reason === stored) ?? null;
  } catch {
    return null;
  }
}

// ── State that belongs to the signed-in account ─────────────────────────────
//
// Other stores hold data fetched for the account that is signed in: the fleet
// profile (country, currency, decimals, vehicle term) and the notifications.
// None of it may survive into the next account in the same tab, or a Saudi
// fleet signing in after a Jordanian one would see JOD amounts with three
// decimals (FA-001). So each of those stores registers its reset here, and the
// session boundary runs them all: `signOut()` always, and a successful sign-in
// as well, in case a session ended without passing through `signOut()`.
//
// Registered rather than imported, because those stores import this one.

const accountResets = new Set<() => void>();

/** Register a reset to run whenever the signed-in account ends or changes. */
export function onAccountChange(reset: () => void): void {
  accountResets.add(reset);
}

function resetAccountState(): void {
  accountResets.forEach((reset) => {
    try {
      reset();
    } catch (err) {
      logger.warn('[auth] A store failed to reset at the session boundary:', err);
    }
  });
}

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  /** National number awaiting an OTP. In memory only — never persisted. */
  pendingPhone: string | null;
  /** The country the phone belongs to. Persisted across sessions. */
  loginCountry: LoginCountry | null;
  /**
   * Set when the app signed the operator out itself. In memory, and in
   * sessionStorage until the login page has shown it — see
   * {@link takeSignOutReason}.
   */
  signOutReason: SignOutReason | null;

  setLoginCountry: (country: LoginCountry) => void;
  sendOtp: (input: SendOtpInput) => Promise<AuthResult>;
  verifyOtp: (otp: string) => Promise<AuthResult>;
  /** The operator's own sign-out: revoke the token on the server, then end the session here. */
  logout: () => Promise<void>;
  /** End the session in this browser only. */
  signOut: (reason?: SignOutReason) => void;
  /**
   * For the login page, on mount: pick up a reason that outlived a full page
   * load, and drop the stored copy so a later visit doesn't show it again.
   */
  takeSignOutReason: () => void;
  clearError: () => void;
}

const BASE_URL = (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/$/, '');

/**
 * Auth calls run outside the shared apiClient because they are the calls that
 * *produce* the token — but they throw the same {@link ApiError}, so
 * `error_code` and `meta` are available to classify the failure exactly as
 * anywhere else in the app.
 */
async function authFetch<T>(path: string, body: Record<string, string>): Promise<T> {
  if (!BASE_URL) {
    throw new Error('API URL is not configured. Please set NEXT_PUBLIC_API_URL in your .env.local file.');
  }

  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Accept-Language': requestLanguage(),
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AuthNetworkError();
  }

  if (!res.ok) {
    let message = `Server error (${res.status})`;
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = (await res.json()) as Record<string, unknown>;
      if (typeof parsed?.['message'] === 'string') message = parsed['message'] as string;
    } catch {
      // ignore
    }
    throw new ApiError(res.status, message, parsed);
  }

  return res.json() as Promise<T>;
}

/** How long sign-out waits for the server before ending the session locally anyway. */
const LOGOUT_TIMEOUT_MS = 5_000;

/**
 * Revoke the token on the server: `POST /super-admin/logout`, the shared staff
 * auth this app signs in through (`/super-admin/login`, `/super-admin/verify-otp`).
 * The backend serves it under `auth:sanctum` with no role check, so it takes a
 * fleet-admin token.
 *
 * Best effort: the caller signs out locally regardless — the operator asked to
 * leave, and nothing here may keep them signed in. Returns what the login page
 * should say afterwards:
 *
 * - **undefined** (nothing) when the server confirmed the token is no longer
 *   valid: a 2xx, or a 401 (it had already expired);
 * - `account_disabled` when it refused the account itself (403 `account_*`):
 *   the operator is signed out either way, and that is the thing to tell them;
 * - `revoke_unconfirmed` for anything else — another 403, a 5xx, the network,
 *   the timeout: "signed out on this device only".
 *
 * It runs outside the shared apiClient so that a 401 here does not read as
 * "your session expired".
 */
async function revokeToken(token: string): Promise<SignOutReason | undefined> {
  if (!BASE_URL) return 'revoke_unconfirmed';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LOGOUT_TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}/super-admin/logout`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Accept-Language': requestLanguage(),
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    if (res.ok || res.status === 401) return undefined;
    if (res.status === 403) {
      const body = await res.json().catch(() => null) as { error_code?: unknown } | null;
      if (isAccountDisabledAnswer(res.status, body?.error_code)) return 'account_disabled';
    }
    logger.warn(`[auth] Server logout answered ${res.status}; signing out locally anyway.`);
    return 'revoke_unconfirmed';
  } catch (err) {
    logger.warn('[auth] Server logout failed; signing out locally anyway:', err);
    return 'revoke_unconfirmed';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Split a thrown error into "belongs on a field" and "belongs on the page".
 *
 * A `country_not_supported` or `phone_invalid_for_country` 422 is a typo, not a
 * failed session: it must leave `error` untouched so no global banner appears,
 * and it must never reach `signOut`.
 */
function toAuthResult(err: unknown, fallbackMessage: string): {
  result: AuthResult;
  globalError: string | null;
} {
  const fieldError = fieldErrorFrom(err);
  if (fieldError) {
    return { result: { ok: false, fieldError }, globalError: null };
  }
  if (err instanceof AuthNetworkError) {
    return { result: { ok: false }, globalError: AUTH_NETWORK_ERROR };
  }
  // Sign-in refused because the account is blocked or inactive: the screens
  // say so in their own words, inline (FAQ-7).
  if (isAccountDisabledError(err)) {
    return { result: { ok: false }, globalError: AUTH_ACCOUNT_DISABLED };
  }
  const message = err instanceof Error ? err.message : fallbackMessage;
  return { result: { ok: false }, globalError: message };
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      token: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,
      pendingPhone: null,
      loginCountry: null,
      signOutReason: null,

      setLoginCountry: (country) => set({ loginCountry: country }),

      // ── Step 1: send OTP ────────────────────────────────────────────────────
      //
      // Sends `{ country_code, phone }` with the phone in full E.164. Until now
      // this posted a bare 9-digit number with no country code at all, which
      // could only ever resolve to a Saudi account.
      sendOtp: async ({ phone, country }) => {
        set({ isLoading: true, error: null, loginCountry: country, signOutReason: null });
        storeSignOutReason(null);

        const e164 = toE164(phone, country.dialCode);
        try {
          await authFetch<LoginResponse>('/super-admin/login', {
            country_code: country.dialCode,
            phone: e164,
          });
          set({ pendingPhone: phone, isLoading: false });
          return { ok: true };
        } catch (err) {
          const { result, globalError } = toAuthResult(err, 'Failed to send OTP');
          set({ error: globalError, isLoading: false });
          return result;
        }
      },

      // ── Step 2: verify OTP ──────────────────────────────────────────────────
      //
      // Sends the same number in full E.164 — the backend repairs legacy shapes,
      // but this app stops producing them.
      verifyOtp: async (otp) => {
        const { pendingPhone, loginCountry } = get();
        if (!pendingPhone || !loginCountry) {
          set({ error: 'No pending phone number', isLoading: false });
          return { ok: false };
        }

        set({ isLoading: true, error: null });
        try {
          const res = await authFetch<VerifyOtpResponse>('/super-admin/verify-otp', {
            phone: toE164(pendingPhone, loginCountry.dialCode),
            code: otp,
          });

          // The server's own id and name, or empty: never a made-up person.
          // These were 'admin' / 'Fleet Admin' when the answer had no user,
          // shown in English in the top bar (FA-005).
          const user: User = {
            id: res.user?.id != null ? String(res.user.id) : '',
            name: res.user?.name?.trim() ?? '',
            email: res.user?.email ?? '',
            role: 'admin',
          };

          // Nothing fetched for an earlier account may reach this one.
          resetAccountState();
          set({
            token: res.token,
            user,
            isAuthenticated: true,
            isLoading: false,
            pendingPhone: null,
          });
          return { ok: true };
        } catch (err) {
          const { result, globalError } = toAuthResult(err, 'Invalid OTP code. Please try again.');
          set({ error: globalError, isLoading: false });
          return result;
        }
      },

      logout: async () => {
        const { token } = get();
        get().signOut(token ? await revokeToken(token) : undefined);
      },

      // The country choice survives sign-out on purpose: it is a preference, not
      // a credential, and re-login should not ask for it again. Everything that
      // was fetched for this account does not (FA-001): the session ends first,
      // so nothing reloads it for the old token, and then the stores reset.
      signOut: (reason) => {
        set({
          user: null, token: null, isAuthenticated: false, error: null, pendingPhone: null,
          signOutReason: reason ?? null,
        });
        storeSignOutReason(reason ?? null);
        resetAccountState();
      },

      takeSignOutReason: () => {
        const stored = takeStoredSignOutReason();
        if (stored && !get().signOutReason) set({ signOutReason: stored });
      },

      clearError: () => set({ error: null }),
    }),
    {
      name: 'myvego.auth',
      // v1 (FA-005): a session stored by v0 with no user in the OTP answer has
      // the invented id 'admin' and name 'Fleet Admin'; blank them so the top
      // bar shows no placeholder person. Everything else is kept as it was.
      version: 1,
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Partial<AuthState>;
        if (version < 1 && state.user?.id === 'admin' && state.user.name === 'Fleet Admin') {
          return { ...state, user: { ...state.user, id: '', name: '' } } as AuthState;
        }
        return state as AuthState;
      },
      partialize: (state) => ({
        user: state.user,
        token: state.token,
        isAuthenticated: state.isAuthenticated,
        loginCountry: state.loginCountry,
      }),
    }
  )
);

// A 401 from any API call ends the session. Only the first one acts: signing
// out clears `isAuthenticated`, so the 401s of requests that were in flight
// alongside it, or that land after a deliberate sign-out, change nothing.
// Signing out is enough to reach the login page: DashboardShell sends a
// signed-out operator there once, and the login page reads the reason. A 403
// stays a per-page "no access" state.
setUnauthorizedHandler(() => {
  const { isAuthenticated, signOut } = useAuthStore.getState();
  if (!isAuthenticated) return;
  logger.warn('[auth] An API request answered 401 — the session has expired; signing out.');
  signOut('session_expired');
});

// A 403 with an `account_*` error code from any API call ends the session the
// same way (FAQ-7): the account is blocked or inactive, every request will be
// refused, and the login page says so. Other 403s are not this and stay a
// per-page "no access" state.
setAccountDisabledHandler(() => {
  const { isAuthenticated, signOut } = useAuthStore.getState();
  if (!isAuthenticated) return;
  logger.warn('[auth] An API request answered 403 account_* — the account is disabled; signing out.');
  signOut('account_disabled');
});
