'use client';

import { useCallback } from 'react';
import { useFleetContext } from '@/hooks/useFleetContext';
import { isSiteInCountry, type CountrySite } from '@/lib/country-bounds';

/**
 * The stations of the fleet's own country (FAQ-5).
 *
 * `inFleetCountry(list)` keeps the cabinets or piles that are in the fleet's
 * country — see {@link isSiteInCountry} for how that is decided. Every count,
 * list and map of stations goes through it, so they all agree, and agree with
 * what the backend will send once it scopes the two endpoints itself.
 *
 * `countryPending` is true while the fleet profile is still loading. Until it
 * has answered there is no country to filter by, and showing the unfiltered
 * list for a moment would both flash another country's stations and frame the
 * map on them (a map frames its markers once). Pages hold their station
 * content back while it is true. If the profile fails to load, nothing is
 * filtered: the page behaves as it did before this filter existed.
 */
export function useFleetSites(): {
  countryPending: boolean;
  inFleetCountry: <T extends CountrySite>(sites: readonly T[]) => T[];
} {
  const { isoCountryCode, currencyStatus } = useFleetContext();

  const inFleetCountry = useCallback(
    <T extends CountrySite>(sites: readonly T[]): T[] =>
      sites.filter((site) => isSiteInCountry(site, isoCountryCode)),
    [isoCountryCode],
  );

  return { countryPending: currencyStatus === 'pending', inFleetCountry };
}
