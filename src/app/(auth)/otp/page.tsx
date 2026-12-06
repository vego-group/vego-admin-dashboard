'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { AUTH_ACCOUNT_DISABLED, AUTH_NETWORK_ERROR, useAuthStore } from '@/store/auth';
import { useI18n } from '@/i18n/I18nProvider';
import { BrandPanel } from '@/components/auth/BrandPanel';
import { LanguageSwitcher } from '@/components/layout/LanguageSwitcher';
import { toE164 } from '@/lib/country';
import { cn } from '@/lib/cn';
import { LEGAL_LINKS } from '@/lib/legal-links';

const OTP_LENGTH = 6;
const RESEND_COUNTDOWN = 60;

/** "0:59" — the same left-to-right token in both languages. */
function formatCountdown(seconds: number): string {
  const s = Math.max(0, seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export default function OtpPage() {
  const router = useRouter();
  const { t, locale } = useI18n();
  const { verifyOtp, sendOtp, isLoading, error, isAuthenticated, pendingPhone, loginCountry } =
    useAuthStore();

  const [digits, setDigits] = useState<string[]>(Array(OTP_LENGTH).fill(''));
  const [countdown, setCountdown] = useState(RESEND_COUNTDOWN);
  const [canResend, setCanResend] = useState(false);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (isAuthenticated) router.replace('/dashboard');
  }, [isAuthenticated, router]);

  useEffect(() => {
    if (!pendingPhone) router.replace('/login');
  }, [pendingPhone, router]);

  useEffect(() => {
    if (countdown <= 0) { setCanResend(true); return; }
    const id = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(id);
  }, [countdown]);

  const handleChange = (value: string, index: number) => {
    if (!/^\d?$/.test(value)) return;
    const next = [...digits];
    next[index] = value;
    setDigits(next);
    if (value && index < OTP_LENGTH - 1) inputRefs.current[index + 1]?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, index: number) => {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, OTP_LENGTH);
    if (!pasted) return;
    const next = Array(OTP_LENGTH).fill('');
    pasted.split('').forEach((ch, i) => { next[i] = ch; });
    setDigits(next);
    inputRefs.current[Math.min(pasted.length, OTP_LENGTH - 1)]?.focus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const result = await verifyOtp(digits.join(''));
    if (result.ok) router.replace('/dashboard');
  };

  const handleResend = useCallback(async () => {
    if (!pendingPhone || !loginCountry || !canResend) return;
    setCountdown(RESEND_COUNTDOWN);
    setCanResend(false);
    setDigits(Array(OTP_LENGTH).fill(''));
    await sendOtp({ phone: pendingPhone, country: loginCountry });
    inputRefs.current[0]?.focus();
  }, [pendingPhone, loginCountry, canResend, sendOtp]);

  const otp = digits.join('');
  // The number the code actually went to, in the same E.164 form it was sent as.
  const displayPhone = toE164(pendingPhone, loginCountry?.dialCode);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#eeeef8] px-4 py-12">
      <div className="mb-4 flex w-full max-w-[880px] justify-end">
        <LanguageSwitcher alwaysLight />
      </div>

      <div className="flex w-full max-w-[880px] items-stretch gap-5">

        {/* ── OTP card ──────────────────────────────── */}
        <div className="flex flex-1 flex-col rounded-3xl bg-white px-10 pb-10 pt-8 shadow-sm">
          {/* Back link */}
          <button
            type="button"
            onClick={() => router.back()}
            className="flex w-fit items-center gap-1.5 text-sm font-medium text-indigo-600 transition-colors hover:text-indigo-800"
          >
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
            {t('common.back')}
          </button>

          {/* Heading */}
          <h1 className="mt-6 text-[28px] font-bold text-slate-900">{t('auth.verifyTitle')}</h1>
          <p className="mt-2 text-base text-slate-500">{t('auth.codeSentTo')}</p>
          <p className="mt-0.5 text-base font-semibold text-slate-800">
            <span dir="ltr">{displayPhone}</span>
          </p>

          <form onSubmit={handleSubmit} className="mt-8">
            <label className="mb-3 block text-sm font-semibold text-slate-700">
              {t('auth.verificationCode')}
            </label>

            {/* OTP digit boxes — first digit on the left in both languages, as
                the code is read and typed. */}
            <div className="flex gap-3" dir="ltr" onPaste={handlePaste}>
              {digits.map((digit, i) => (
                <input
                  key={i}
                  ref={(el) => { inputRefs.current[i] = el; }}
                  type="text"
                  inputMode="numeric"
                  maxLength={1}
                  value={digit}
                  onChange={(e) => handleChange(e.target.value, i)}
                  onKeyDown={(e) => handleKeyDown(e, i)}
                  className={cn(
                    'h-16 w-full rounded-xl border bg-white text-center text-2xl font-bold text-slate-900 outline-none transition-all focus:ring-2 focus:ring-indigo-500/20',
                    digit ? 'border-indigo-400' : 'border-slate-200 focus:border-indigo-500'
                  )}
                  aria-label={t('auth.otpDigit', { n: i + 1 })}
                  autoComplete="one-time-code"
                />
              ))}
            </div>

            {/* A disabled account is refused at verify-OTP too (FAQ-7). */}
            {error && (
              <p role="alert" className="mt-3 text-center text-sm text-rose-500">
                {error === AUTH_NETWORK_ERROR ? t('auth.cannotConnect')
                  : error === AUTH_ACCOUNT_DISABLED ? t('auth.accountDisabled')
                  : error}
              </p>
            )}

            <button
              type="submit"
              disabled={isLoading || otp.length < OTP_LENGTH}
              className="mt-7 w-full rounded-xl bg-indigo-500 py-4 text-base font-semibold text-white transition-colors hover:bg-indigo-600 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoading ? t('auth.verifying') : t('auth.verifyAndSignIn')}
            </button>

            {/* Resend */}
            <p className="mt-5 text-center text-sm text-slate-500">
              {t('auth.didntReceiveCode')}{' '}
              <button
                type="button"
                onClick={handleResend}
                disabled={!canResend}
                className="font-semibold text-indigo-600 transition-colors hover:text-indigo-700 disabled:opacity-50"
              >
                {canResend ? t('auth.resendCode') : (
                  <>
                    {t('auth.resendCode')}{' '}
                    <span dir="ltr" className="tabular-nums">({formatCountdown(countdown)})</span>
                  </>
                )}
              </button>
            </p>
          </form>
        </div>

        <BrandPanel />
      </div>

      {/* Footer */}
      <p className="mt-5 text-center text-sm text-slate-400">
        {t('auth.agreePrefix')}{' '}
        <a href={LEGAL_LINKS[locale].terms} target="_blank" rel="noopener noreferrer" className="underline hover:text-slate-600">{t('auth.termsOfService')}</a>
        {t('auth.agreeJoin')}
        <a href={LEGAL_LINKS[locale].privacy} target="_blank" rel="noopener noreferrer" className="underline hover:text-slate-600">{t('auth.privacyPolicy')}</a>
      </p>
    </div>
  );
}
