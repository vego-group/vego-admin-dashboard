import { logger } from '@/lib/logger';
import { fractionDigitsOf, parseAmount, toMinorUnits } from '@/lib/money';
import type { CurrencyCode, Locale } from '@/types';

/**
 * Arabic keeps its own words, currency labels (`د.أ.`, `ر.س.`) and RTL layout,
 * but Latin digits (`-u-nu-latn`). With Arabic-Indic digits and the Arabic
 * decimal separator a JOD amount reads `٩٥٫٠٠٠ د.أ.` — easily taken for 95,000 —
 * and a lone `٠` in a stat card looks like a dot. Latin digits also match what
 * the amount field accepts.
 */
const localeMap: Record<Locale, string> = {
  en: 'en-US',
  ar: 'ar-SA-u-nu-latn',
};

/**
 * Stands in for an amount whose currency has not been resolved yet.
 *
 * Money is the one thing that must never render optimistically: a JOD balance
 * shown for even one frame as "SAR 120.50" is wrong, and nothing on screen says
 * so. Waiting is the only safe default.
 */
export const PENDING_AMOUNT = '—';

export function formatNumber(value: number, locale: Locale = 'en'): string {
  return new Intl.NumberFormat(localeMap[locale]).format(value);
}

/**
 * Render an amount with no currency unit and no assumed precision — exactly the
 * digits the value already carries, with locale grouping.
 *
 * This is what an unresolved currency looks like: an honestly unlabelled number
 * rather than a number wearing the wrong label.
 */
function formatUnlabelledAmount(amount: string | number, locale: Locale): string {
  const text = typeof amount === 'number'
    ? (Number.isFinite(amount) ? String(amount) : '0')
    : String(amount).trim();

  const digits = fractionDigitsOf(text);
  const value  = toMinorUnits(text, digits) / 10 ** digits;
  if (!Number.isFinite(value)) return text;

  return new Intl.NumberFormat(localeMap[locale], {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

// ── Dev-only diagnostics ─────────────────────────────────────────────────────
//
// Every call site that trips this is one that renders money before the fleet
// profile has resolved, i.e. one that still needs the loading treatment.

const warnedCallSites = new Set<string>();

/**
 * Best-effort name of the React component that called us. Dev builds only —
 * production minifies these frames into uselessness, which is why the warning is
 * gated on NODE_ENV rather than merely being quiet in production.
 */
function callerName(): string {
  const frames = new Error().stack?.split('\n').slice(1) ?? [];
  // Skip this module and the fleet hook that wraps it.
  const internal = /[\\/](?:format|money)\.ts|useFleetContext/;
  // PascalCase names that are runtime plumbing rather than components.
  const notAComponent = /^(?:Object|Module|Function|Array|Promise|Error|HTML\w*)$/;

  for (const frame of frames) {
    if (internal.test(frame)) continue;
    // React components are PascalCase by convention.
    const named = /at\s+(?:async\s+)?([A-Z][A-Za-z0-9_$]*)/.exec(frame);
    if (named && !notAComponent.test(named[1])) return named[1];
  }
  // No recognisable component frame — the raw frame still points at a file:line.
  return frames.find((f) => !internal.test(f))?.trim() ?? 'an unknown call site';
}

function warnUnresolvedCurrency(): void {
  if (process.env.NODE_ENV === 'production') return;

  const caller = callerName();
  if (warnedCallSites.has(caller)) return;   // once per call site, not per render
  warnedCallSites.add(caller);

  logger.warn(
    `[formatCurrency] ${caller} rendered a money value while the fleet's currency ` +
    'was unresolved — the amount is shown without a currency unit. This call site ' +
    'needs the loading treatment (see useFleetContext().currencyStatus).',
  );
}

/**
 * Format a fixed-precision amount in the fleet's own currency.
 *
 * `currency` and `decimals` come from `useFleetContext()`. Passing **null** for
 * either means the fleet profile has not resolved, and the amount is rendered
 * bare — no symbol, no code, no assumed decimal count. There is deliberately no
 * SAR default: assuming a currency is precisely the bug this module exists to
 * prevent.
 *
 * Components should normally call `useFleetContext().formatMoney()`, which also
 * defers while the profile is still loading.
 *
 * Amounts arrive as backend decimal strings ("120.500") and are parsed
 * digit-wise, never with parseFloat.
 */
export function formatCurrency(
  amount: string | number,
  currency: CurrencyCode | null,
  decimals: number | null,
  locale: Locale = 'en',
): string {
  if (currency == null || decimals == null) {
    warnUnresolvedCurrency();
    return formatUnlabelledAmount(amount, locale);
  }

  const value = parseAmount(amount, decimals);

  // Intl throws a RangeError on anything that is not a well-formed ISO 4217
  // code; degrade to a plain number with the code alongside rather than
  // taking the page down with it.
  if (!/^[A-Za-z]{3}$/.test(currency)) {
    const num = new Intl.NumberFormat(localeMap[locale], {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
    return currency ? `${num} ${currency}` : num;
  }

  return new Intl.NumberFormat(localeMap[locale], {
    style: 'currency',
    currency,
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

/**
 * Wrap a value of unknown direction — a raw backend key, a name — in Unicode
 * first-strong isolates, so it cannot reorder the translated text around it.
 * Without this an Arabic label such as "أخرى ({{value}})" can lose its closing
 * parenthesis to the wrong side when the value ends in punctuation.
 */
export function bidiIsolate(value: string): string {
  return `⁨${value}⁩`;
}

/**
 * Wrap a left-to-right token — a phone number, a plate, a masked card number —
 * in a left-to-right isolate, for when it is interpolated into a translated
 * sentence. In Arabic, "+962780009005" otherwise renders as "962780009005+",
 * and "Visa •••• 0010" as "0010 •••• Visa". In JSX, wrap the token in
 * `<span dir="ltr">` instead.
 */
export function ltrIsolate(value: string): string {
  return `\u2066${value}\u2069`;
}

/**
 * A battery level as "64%", or "—" when it was not reported. A vehicle with no
 * telemetry used to read "0%" — an empty battery — which is a claim, not an
 * absence (FA-207).
 */
export function formatBatteryLevel(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${Math.round(Math.min(100, Math.max(0, value)))}%`
    : '—';
}

/**
 * A battery's state of health as "97.5%", always one decimal, or **"—"** when
 * there is no reading (FAQ-11). The backend sends `soh` from one source, at one
 * decimal, and `null` when it has none; a missing reading used to be read as
 * a healthy 100 %, which is a claim, not an absence. Latin digits in both
 * languages; keep it left-to-right inside Arabic text.
 */
export function formatSoh(value: number | null | undefined, locale: Locale = 'en'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${new Intl.NumberFormat(localeMap[locale], {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(Math.min(100, Math.max(0, value)))}%`;
}

/**
 * `part` as a whole-number share of `whole` (0–100), or **undefined** when the
 * share cannot be known: a capacity of 0, an absent capacity (which the mappers
 * read as 0) or a non-numeric count. `ready / 0` used to print "NaN%" or
 * "Infinity%" on the swapping cards (FA-308); the callers show "—" instead.
 */
export function sharePercent(part: number | null | undefined, whole: number | null | undefined): number | undefined {
  if (typeof part !== 'number' || typeof whole !== 'number') return undefined;
  if (!Number.isFinite(part) || !Number.isFinite(whole) || whole <= 0) return undefined;
  return Math.round(Math.min(100, Math.max(0, (part / whole) * 100)));
}

export function formatPercent(value: number, locale: Locale = 'en'): string {
  return new Intl.NumberFormat(localeMap[locale], {
    style: 'percent',
    maximumFractionDigits: 1,
  }).format(value / 100);
}

/**
 * A backend timestamp as a Date, or **null** when it cannot be read.
 *
 * A date-time with no zone — `"2026-10-20 12:00:00"`, Laravel's plain
 * serialisation — is read as **UTC**. `new Date()` would take it as the
 * browser's local time, and every timestamp would shift by the viewer's
 * offset (three hours in Riyadh and Amman). Anything with a `Z` or an offset
 * is read as written. ⏳ The backend is confirming its exact format (D1.2);
 * ISO-8601 with an offset everywhere is what we asked for.
 */
export function parseBackendDate(value: string | null | undefined): Date | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  const zoneless = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(text);
  const date = new Date(zoneless ? `${zoneless[1]}T${zoneless[2]}Z` : text);
  return Number.isFinite(date.getTime()) ? date : null;
}

const warnedUnreadableDates = new Set<string>();

// ── Dates and times on screen (FAQ-6) ────────────────────────────────────────
//
// A time of day is shown in the fleet's **market timezone** — `Asia/Amman` for a
// Jordanian fleet, `Asia/Riyadh` for a Saudi one — never the browser's, and
// always with its offset: "14 Nov 2026, 11:48 GMT+3". An operator, a driver and
// the support desk then read the same clock time for the same event, wherever
// each of them is sitting, and nobody has to guess which zone it is in.
//
// `formatDateTime` is the one place that does this. The zone comes from
// `useMarketTime()`; with none (the fleet's country is not known yet) the
// browser's zone is used, and its offset is still shown.

/** True when `zone` is an IANA timezone this browser can format in. */
export function isTimeZone(zone: string | null | undefined): zone is string {
  if (typeof zone !== 'string' || !zone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const clockFormats = new Map<string, Intl.DateTimeFormat>();

/** Wall-clock fields of an instant in a zone ('' = the browser's). Cached per zone. */
function clockFormat(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? '';
  let format = clockFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
      ...(timeZone ? { timeZone } : {}),
    });
    clockFormats.set(key, format);
  }
  return format;
}

/**
 * "GMT+3", "GMT-5", "GMT+5:30" or "GMT": how far `timeZone` is from UTC at
 * `date`. Worked out from the zone's own wall clock rather than asked of Intl
 * (`timeZoneName: 'shortOffset'`), which older browsers refuse.
 */
export function gmtOffsetLabel(date: Date, timeZone?: string): string {
  const parts: Record<string, string> = {};
  for (const part of clockFormat(timeZone).formatToParts(date)) parts[part.type] = part.value;
  const monthIndex = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    .indexOf(parts.month?.slice(0, 3) ?? '');
  const wallClockAsUtc = Date.UTC(
    Number(parts.year), monthIndex, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second),
  );
  const minutes = Math.round((wallClockAsUtc - date.getTime()) / 60_000);
  if (!Number.isFinite(minutes) || minutes === 0) return 'GMT';
  const abs = Math.abs(minutes);
  const rest = abs % 60;
  return `GMT${minutes < 0 ? '-' : '+'}${Math.floor(abs / 60)}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}

/**
 * A backend timestamp as "14 Nov 2026, 11:48 GMT+3" in `timeZone`, or
 * `fallback` ("—") when it is missing or unreadable.
 *
 * The timestamp is read by {@link parseBackendDate}: with a `Z` or an offset it
 * is taken as written, and a date-time with no zone is UTC. An unusable
 * `timeZone` falls back to the browser's, still labelled with its offset.
 *
 * The digits and month names stay Latin and English in both UI languages, as
 * every date on screen already was; wrap the result in `dir="ltr"` inside
 * Arabic text.
 */
export function formatDateTime(
  value: string | null | undefined,
  { timeZone, fallback = '—' }: { timeZone?: string | null; fallback?: string } = {},
): string {
  const date = parseBackendDate(value);
  if (!date) {
    if (value && !warnedUnreadableDates.has(value)) {
      warnedUnreadableDates.add(value);
      logger.warn(`[format] Unreadable date from the backend: "${value}". Showing "${fallback}".`);
    }
    return fallback;
  }
  const zone = isTimeZone(timeZone) ? timeZone : undefined;
  const parts: Record<string, string> = {};
  for (const part of clockFormat(zone).formatToParts(date)) parts[part.type] = part.value;
  return `${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute} ${gmtOffsetLabel(date, zone)}`;
}

/**
 * "5 min ago" / "منذ 5 دقائق", or **"—"** for a missing or unreadable date.
 *
 * `Intl.RelativeTimeFormat` throws a RangeError on NaN, and one bad
 * timestamp used to take the whole page down into the error boundary
 * (alarms, sessions, IoT devices, recent swaps — FA-301).
 */
export function formatRelativeTime(iso: string | null | undefined, locale: Locale = 'en'): string {
  const date = parseBackendDate(iso);
  if (!date) {
    if (iso && !warnedUnreadableDates.has(iso)) {
      warnedUnreadableDates.add(iso);
      logger.warn(`[format] Unreadable date from the backend: "${iso}". Showing "—".`);
    }
    return '—';
  }
  const rtf = new Intl.RelativeTimeFormat(localeMap[locale], { numeric: 'auto' });
  const diffMs = date.getTime() - Date.now();
  const diffMin = Math.round(diffMs / 60_000);
  const diffHour = Math.round(diffMin / 60);
  const diffDay = Math.round(diffHour / 24);

  if (Math.abs(diffMin) < 60) return rtf.format(diffMin, 'minute');
  if (Math.abs(diffHour) < 24) return rtf.format(diffHour, 'hour');
  return rtf.format(diffDay, 'day');
}
