'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import en, { type Translations } from './locales/en';
import ar from './locales/ar';
import { LOCALE_STORAGE_KEY, readStoredLocale } from './locale-storage';
import type { Direction, Locale } from '@/types';

const dictionaries: Record<Locale, Translations> = { en, ar };

const directionByLocale: Record<Locale, Direction> = {
  en: 'ltr',
  ar: 'rtl',
};

interface I18nContextValue {
  locale: Locale;
  dir: Direction;
  setLocale: (locale: Locale) => void;
  /**
   * Lookup with dot-path key, e.g. t("dashboard.title"). Falls back to the key if
   * missing, and to an empty string if the key itself is not a string.
   */
  t: (key: string, params?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function resolvePath(obj: unknown, path: string): string | undefined {
  return path.split('.').reduce<unknown>((acc, segment) => {
    if (acc && typeof acc === 'object' && segment in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[segment];
    }
    return undefined;
  }, obj) as string | undefined;
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) =>
    params[k] !== undefined ? String(params[k]) : `{{${k}}}`
  );
}

/**
 * What `t()` does, in a stated language. Components use `t()`; this is for text
 * that must not follow the UI language, such as an English column in a CSV.
 */
export function translate(locale: Locale, key: string, params?: Record<string, string | number>): string {
  // A key looked up from data (`MAP[row.status]`) is `undefined` at runtime
  // whatever its type says, and `resolvePath` would throw on it. A missing
  // label must never take a page down.
  if (typeof key !== 'string') return '';
  const value = resolvePath(dictionaries[locale], key);
  if (typeof value === 'string') return interpolate(value, params);
  // Fall back to English if key missing in current locale
  const fallback = resolvePath(dictionaries.en, key);
  if (typeof fallback === 'string') return interpolate(fallback, params);
  return key;
}

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('en');

  // Hydrate locale from storage on first render
  useEffect(() => {
    const stored = readStoredLocale();
    if (stored) setLocaleState(stored);
  }, []);

  // Sync html lang/dir whenever locale changes — works without page reload
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = locale;
    document.documentElement.dir = directionByLocale[locale];
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    }
  }, []);

  const t = useCallback<I18nContextValue['t']>(
    (key, params) => translate(locale, key, params),
    [locale]
  );

  const value = useMemo<I18nContextValue>(
    () => ({ locale, dir: directionByLocale[locale], setLocale, t }),
    [locale, setLocale, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}
