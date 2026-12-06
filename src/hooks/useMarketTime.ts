'use client';

import { useCallback } from 'react';
import { useCountries } from '@/hooks/useCountries';
import { useFleetContext } from '@/hooks/useFleetContext';
import { seededTimeZoneFor } from '@/lib/country';
import { formatDateTime as formatDateTimeIn, isTimeZone } from '@/lib/format';

/**
 * Times of day in the fleet's **market timezone**, with the offset shown
 * (FAQ-6): "14 Nov 2026, 11:48 GMT+3".
 *
 * They used to follow the browser's timezone with no label, so the same
 * top-up read 11:48 in Amman and 08:48 on a laptop set to London, and neither
 * said which.
 *
 * The zone is the market's own: the fleet profile's when it carries one, else
 * `timezone` for the fleet's country on `GET /countries`, else the seed
 * (`Asia/Amman` for JO, `Asia/Riyadh` for SA). Until the fleet's country is
 * known — or for a country with no timezone on record — `timeZone` is
 * undefined and times fall back to the browser's zone, still with its offset.
 *
 * Components call `formatDateTime()` from here rather than building a date
 * format of their own.
 */
export function useMarketTime(): {
  /** The market's IANA timezone, or undefined while it is not known. */
  timeZone: string | undefined;
  /** A backend timestamp in the market timezone; `fallback` ("—") when unreadable. */
  formatDateTime: (value: string | null | undefined, fallback?: string) => string;
} {
  const { fleet, isoCountryCode } = useFleetContext();
  const { byIso } = useCountries();

  const timeZone = [fleet?.timeZone, byIso(isoCountryCode)?.timeZone, seededTimeZoneFor(isoCountryCode)]
    .find(isTimeZone);

  const formatDateTime = useCallback(
    (value: string | null | undefined, fallback?: string) => formatDateTimeIn(value, { timeZone, fallback }),
    [timeZone],
  );

  return { timeZone, formatDateTime };
}
