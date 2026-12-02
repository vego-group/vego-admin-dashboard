/**
 * Is a point in the fleet's country? (FAQ-5)
 *
 * `GET /fleet-admin/cabinets` and `/piles` have answered with every station on
 * the platform, so a Jordanian fleet saw Saudi and Chinese ones on its map.
 * The backend is scoping both lists to the fleet's country; until then, and as
 * a harmless second check afterwards, the client keeps only the stations of
 * the fleet's own country.
 *
 * A station that states its country is judged on that. Most rows only carry a
 * position, so this module answers for a position — for the two live markets,
 * which share a border:
 *
 * - **Jordan** is its outline: the low-resolution Natural Earth polygon. Its
 *   border with Saudi Arabia is the 1965 treaty line, straight between the
 *   same points, so the polygon is close to exact there; the river borders in
 *   the west and north are within a few kilometres.
 * - **Saudi Arabia** is its bounding box, less Jordan. A box cannot hide a
 *   Saudi station, which a hand-simplified coastline could. It also takes in
 *   neighbours with no stations on this platform; scoping those out is the
 *   backend's job.
 *
 * Both give the benefit of the doubt within {@link BORDER_MARGIN_DEG} of the
 * line: a station is never hidden from its own fleet because an outline is a
 * few kilometres off.
 *
 * Any other country has no geometry here, and the answer is **undefined**:
 * "cannot tell", which callers treat as "keep".
 */

import { pointInPolygon } from '@/lib/zone-geometry';

interface LatLng {
  lat: number;
  lng: number;
}

/** Jordan, Natural Earth 1:110m, as [lng, lat]. Starts on the Jordan River and runs clockwise. */
const JORDAN_OUTLINE: ReadonlyArray<readonly [number, number]> = [
  [35.545665, 32.393992],
  [35.719918, 32.709192],
  [36.834062, 32.312938],
  [38.792341, 33.378686],
  [39.195468, 32.161009], // Iraq–Jordan–Saudi Arabia
  [39.004886, 32.010217],
  [37.002166, 31.508413],
  [37.998849, 30.5085],
  [37.66812, 30.338665],
  [37.503582, 30.003776],
  [36.740528, 29.865283],
  [36.501214, 29.505254],
  [36.068941, 29.197495],
  [34.956037, 29.356555], // the Gulf of Aqaba
  [34.922603, 29.501326],
  [35.420918, 31.100066],
  [35.397561, 31.489086],
  [35.545252, 31.782505],
];

const JORDAN: LatLng[] = JORDAN_OUTLINE.map(([lng, lat]) => ({ lat, lng }));

/** The Jordan–Saudi Arabia border: the outline from the Iraqi tripoint to the Gulf of Aqaba. */
const JORDAN_SAUDI_BORDER: LatLng[] = JORDAN.slice(4, 14);

/** Saudi Arabia's extent, a little generous on every side. */
const SAUDI_BOX = { south: 16.0, north: 32.4, west: 34.4, east: 55.8 };

/** About 10 km: more than the outline is off by anywhere. */
const BORDER_MARGIN_DEG = 0.1;

/** Distance from `p` to segment `a`–`b`, in degrees of latitude. */
function distanceToSegment(p: LatLng, a: LatLng, b: LatLng): number {
  // A degree of longitude is shorter than one of latitude; even them out.
  const k = Math.cos((p.lat * Math.PI) / 180);
  const px = p.lng * k, ax = a.lng * k, bx = b.lng * k;
  const dx = bx - ax;
  const dy = b.lat - a.lat;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (p.lat - a.lat) * dy) / lengthSq));
  return Math.hypot(px - (ax + t * dx), p.lat - (a.lat + t * dy));
}

function isNearLine(p: LatLng, line: readonly LatLng[], closed: boolean): boolean {
  const last = closed ? line.length : line.length - 1;
  for (let i = 0; i < last; i++) {
    if (distanceToSegment(p, line[i], line[(i + 1) % line.length]) <= BORDER_MARGIN_DEG) return true;
  }
  return false;
}

/**
 * Whether `point` is in the country `iso`, or **undefined** when this app has
 * no geometry for that country.
 */
export function isPointInCountry(iso: string, point: LatLng): boolean | undefined {
  switch (iso.toUpperCase()) {
    case 'JO':
      return pointInPolygon(point, JORDAN) || isNearLine(point, JORDAN, true);
    case 'SA': {
      const inBox =
        point.lat >= SAUDI_BOX.south && point.lat <= SAUDI_BOX.north &&
        point.lng >= SAUDI_BOX.west && point.lng <= SAUDI_BOX.east;
      if (!inBox) return false;
      // Inside Jordan is not Saudi Arabia, except right along their border.
      return !pointInPolygon(point, JORDAN) || isNearLine(point, JORDAN_SAUDI_BORDER, false);
    }
    default:
      return undefined;
  }
}

/** What a station needs to be placed in a country. */
export interface CountrySite {
  /** The country the row itself states, when it states one. */
  isoCountryCode?: string;
  coordinates?: LatLng;
}

/**
 * Whether a station belongs to the country `iso`:
 *
 * 1. the row's own country, when it states one;
 * 2. otherwise its position, where this app knows the country's outline;
 * 3. otherwise **kept**: with no country and no position, nothing says it is
 *    somewhere else, and it is on no map anyway.
 *
 * With no `iso` (the fleet's country is unknown) everything is kept, as before.
 */
export function isSiteInCountry(site: CountrySite, iso: string | null | undefined): boolean {
  if (!iso) return true;
  if (site.isoCountryCode) return site.isoCountryCode.toUpperCase() === iso.toUpperCase();
  if (site.coordinates) return isPointInCountry(iso, site.coordinates) ?? true;
  return true;
}
