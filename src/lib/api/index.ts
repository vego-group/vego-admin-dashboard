/**
 * Fleet Admin API layer.
 *
 * Every function maps the raw backend response to the frontend types defined
 * in @/types.  All HTTP work is delegated to apiClient (which automatically
 * attaches the Bearer token from the auth store).
 *
 * Backend base: NEXT_PUBLIC_API_URL  (e.g. https://api.myvego.com/api)
 * Auth prefix:  /fleet-admin/*
 */

import { ApiError, apiClient, DeclinedError, isTimeoutError, PAYMENT_TIMEOUT_MS } from '@/lib/api/client';
import { serverMessage } from '@/lib/api-errors';
import {
  SEEDED_COUNTRIES,
  matchesPhoneRegex,
  phoneLengthFromRegex,
  seededCountries,
  seededCurrencyFor,
  toCurrencyName,
  toDialCode,
  toIsoCountryCode,
  toNationalNumber,
  toTimeZone,
  toVehicleTerm,
} from '@/lib/country';
import { logger } from '@/lib/logger';
import { isValidZoneSpeedLimit, zoneSpeedLimitPayload } from '@/lib/zone-types';
import {
  decimalsForCurrency,
  fractionDigitsOf,
  fromMinorUnits,
  moneyToNumber,
  parseAmount,
  readMoney,
  type ApiMoneyFields,
} from '@/lib/money';
import type {
  BatteryDistribution,
  BatteryHealthPoint,
  Alarm,
  MinTopUpReason,
  Money,
  ServicePrice,
  TopUpOptions,
  AlarmSeverity,
  AlarmStatus,
  BatteryStation,
  BillingAddress,
  CardChoice,
  HyperPayCheckout,
  CancelledSessions,
  CostBreakdown,
  Country,
  DashboardMetrics,
  DeviceStatus,
  DialCode,
  DocumentStatus,
  Driver,
  DriverDocuments,
  DriverSession,
  DriverStatusChangeResult,
  FleetProfile,
  GpsSignal,
  IoTDevice,
  IsoCountryCode,
  SessionKind,
  SessionStatus,
  FastChargingCabinet,
  FastChargingStatus,
  Notification,
  NotificationType,
  RevenuePoint,
  SavedCard,
  SwappingStation,
  TransactionDirection,
  TransactionLabelCode,
  TransactionPaymentMethod,
  TransactionType,
  UsagePoint,
  Vehicle,
  VehicleStatus,
  WalletStats,
  WalletTransaction,
  Zone,
  ZonePoint,
  ZoneType,
} from '@/types';

// ─────────────────────────────────────────────────────────────────────────────
// Raw API response shapes (backend contract)
// ─────────────────────────────────────────────────────────────────────────────


interface ApiDriver {
  id: number | string;
  name: string;
  phone: string;
  /** Not returned by the fleet-admin list today — mapped when it appears. */
  created_at?: string | null;
  /** Dial prefix, e.g. "+966" — despite the name this is NOT a country. */
  country_code?: string | null;
  /** ISO 3166-1 alpha-2, e.g. "SA" | "JO" — this is the country. */
  iso_country_code?: string | null;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  country?: string | null;
  // Status — backend uses "active" | "inactive" | "on_leave"
  status?: string;
  // Account approval status — "approved" | "rejected" | null (null = created directly by fleet admin)
  account_status?: string | null;
  account_type?: string;
  fleet_id?: number;
  // Flat license fields — real API returns these directly in list & show.
  // `driving_license_expiry` and `plate_number` are columns on the user row: the
  // fallback for a driver with no reviewable document yet. The nested blocks
  // below are the truth wherever a document exists.
  driving_license_number?: string | null;
  driving_license_expiry?: string | null;
  driving_license_file?: string | null;
  /**
   * Signed link to the licence image, on the driver detail (backend note
   * 2026-11-05). Like every document `file_url`, it expires 15 minutes after
   * it is issued: never store it, fetch the driver again when it is needed.
   */
  driving_license_file_url?: string | null;
  plate_number?: string | null;
  has_license?: boolean;
  // Document status on list rows (added with the upload feature)
  driving_license_status?: string | null;
  plate_status?: string | null;
  // Motorcycle — list returns assigned_motorcycle, show returns motorcycle
  assigned_motorcycle?: { id?: number; model_name?: string; model?: string; plate_number?: string } | null;
  motorcycle?: { id?: number; model_name?: string; model?: string; plate_number?: string } | null;
  // No per-driver activity or cost: the list and show responses carry none, and
  // the platform has no trips (FA-217). A column that always read 0 is gone.
  // Wallet balance — the show endpoint returns the money object; the list
  // response still carries a flat scalar in the fleet's own currency.
  wallet_balance?: string | number;
  wallet?: ApiMoneyFields;
  // Document objects — real API (show endpoint) returns these with the upload feature.
  driving_license?: {
    status?: string;
    // real: number; legacy: license_number
    number?: string;
    license_number?: string;
    expiry_date?: string;
    has_license?: boolean;
    file_url?: string;
    back_file_url?: string;
    rejection_reason?: string | null;
  };
  plate?: { status?: string; number?: string; plate_number?: string; file_url?: string; rejection_reason?: string | null };
  customs_card?: { status?: string };
}

interface ApiMotorcycle {
  id: number | string;
  plate_number?: string;
  // Real API returns brand + model separately ("VEGO" + "Pro 400")
  brand?: string;
  model_name?: string;
  model?: string;
  status?: string;
  city?: string;
  // Real API: battery_percentage is the SOC; keep soc_pct as legacy fallback
  battery?: { battery_percentage?: number; soc_pct?: number; soh?: number; soh_pct?: number; status?: string };
  // Motorcycle-level telemetry snapshot (strings)
  current_lat?: string | number;
  current_lng?: string | number;
  iot_device?: {
    id?: number | string;
    is_online?: boolean;
    last_seen_at?: string;
    // Legacy flat telemetry
    latitude?: number;
    longitude?: number;
    speed_kmh?: number;
    gps_signal?: string;
    // Real API nests the latest telemetry
    latest_gps?: { latitude?: number | string; longitude?: number | string; speed?: number; gps_signal?: string };
    latest_battery?: { soc?: number; relative_soc?: number; soh?: number; voltage?: number };
    /** Device-twin capability list, when the device advertises one. */
    supported_commands?: unknown;
  };
  // Real API: assigned_user; legacy: driver
  assigned_user?: { id: number | string; name: string } | null;
  driver?: { id: number | string; name: string };
  total_distance_km?: number;
  estimated_range_km?: number;
  speed_limit_kmh?: number;
  is_locked?: boolean;
  is_engine_running?: boolean;
  /** Commands this vehicle's device advertises, if the payload lists them. */
  supported_commands?: unknown;
}

interface ApiCabinet {
  id: number | string;
  // Display ID — backend returns cabinet_id string (e.g. "MXS202409200001")
  cabinet_id?: string;
  name?: string;
  // Location — real API uses address + city + province
  address?: string;
  location?: string;
  district?: string;
  city?: string;
  province?: string;
  // Country — not sent today; read when a row states one. See readSiteCountry.
  iso_country_code?: unknown;
  country_code?: unknown;
  country?: unknown;
  // Coordinates — real API returns lat/lng as strings
  lat?: string | number;
  lng?: string | number;
  latitude?: number;
  longitude?: number;
  // Status — real API uses status ("active"|"inactive"|"maintenance")
  status?: string;
  live_status?: string;
  unavailable_reason?: string;
  // Battery counts — real API uses these field names directly
  ready_batteries?: number;
  charging_batteries?: number;
  empty_slots?: number;
  total_capacity?: number;
  // Legacy field names (older API shape)
  ready_batteries_count?: number;
  charging_batteries_count?: number;
  empty_slots_count?: number;
  total_slots?: number;
  // Stats
  avg_wait_time_minutes?: number;
  avg_wait_minutes?: number;
  today_swaps?: number;
  today_swaps_count?: number;
}

interface ApiPile {
  id: number | string;
  // Identifiers — backend uses pile_id in list; dev_id in older shape
  pile_id?: string;
  dev_id?: string;
  name?: string;
  // Location — backend returns address + city + province; older shape had location/district
  address?: string;
  location?: string;
  district?: string;
  city?: string;
  province?: string;
  // Country — not sent today; read when a row states one. See readSiteCountry.
  iso_country_code?: unknown;
  country_code?: unknown;
  country?: unknown;
  // Coordinates — backend returns lat/lng strings; older shape used latitude/longitude numbers
  lat?: string | number;
  lng?: string | number;
  latitude?: number;
  longitude?: number;
  // Status — backend uses status ("active"|"inactive"|"maintenance"); older shape used live_status
  status?: string;
  live_status?: string;
  // Port counts — returned pre-computed in the list response
  available_ports?: number;
  charging_ports?: number;
  error_ports?: number;
  total_ports?: number;
  // Chargers array — only present in the single-item (show) response
  chargers?: { id: number; port_no?: number; charger_no?: number; status: string; available?: boolean }[];
  charger_count?: number;
  // Stats
  today_sessions?: number;
  today_sessions_count?: number;
  avg_charge_time_minutes?: number;
}

interface ApiTransaction {
  id: number | string;
  /** Canonical reference: "SWP-55", "CHG-12", "TXN-00001234". Absent on an older backend. */
  reference?: string | null;
  created_at?: string;
  /** Backend sends "credit" | "debit" (or legacy "top_up" | "charging" | "swap") */
  type?: string;
  /**
   * Confirmed direction of the movement — "in" (credit, refund) or "out"
   * (debit). Added alongside `signed_amount`; absent on older payloads.
   */
  direction?: string | null;
  /**
   * Money object: amount is a fixed-precision string ("100.000") accompanied by
   * currency / minor_units / decimals.
   *
   * **`amount` is always the magnitude.** A debit arrives positive with
   * `type: "debit"`; the backend normalises a negative to its magnitude on write.
   */
  amount?: number | string;
  /** The same value with the sign applied, e.g. "-3.250". Exact decimal string. */
  signed_amount?: number | string | null;
  currency?: string | null;
  minor_units?: number | null;
  decimals?: number | null;
  status?: string;
  description?: string;
  note?: string;
  /**
   * `{ gateway, brand, last4 }` since backend `7a5dcda` (2026-10-20); `null` on
   * rows no gateway handled. `brand` / `last4` are `null` when the gateway row
   * has no card on record. Was a plain string before. Read by {@link readPaymentMethod}.
   */
  payment_method?: { gateway?: string | null; brand?: string | null; last4?: string | null } | string | null;
  reference_type?: string | null;
  /**
   * The ledger's own classification — `bonus` / `bonus_reversal` — when the row
   * is one. Seen on the mobile transactions endpoint; expected to match here.
   */
  ledger_type?: string | null;
  /**
   * What the row is, as the backend classifies it: "battery_swap_hold",
   * "topup", … Absent on an older backend. Read by {@link toTransactionLabel}.
   */
  label_code?: string | null;
  /** `label_code` in words, in the language of the request. */
  label?: string | null;
  /**
   * Row metadata. A top-up a fleet admin made carries the admin's id here,
   * next to `reference_type: "Topup"` (backend reply 2026-10-20).
   */
  meta?: { initiated_by_fleet_admin_id?: number | string | null } | null;
  /** Driver may be directly on the transaction or nested inside wallet */
  user?: { id: number | string; name: string };
  driver?: { id: number | string; name: string };
  /** The fleet admin who started the row, or `null`. Read by {@link readAdminName}. */
  admin?: { id?: number | string | null; name?: string | null } | string | null;
  wallet?: {
    id?: number | string;
    user?: { id: number | string; name: string; phone?: string };
  };
}

interface ApiNotification {
  id: number | string;
  type?: string;
  title?: string;
  body?: string;
  message?: string;
  created_at?: string;
  read_at?: string | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Mappers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A driver document's review status, as this app shows it.
 *
 * The backend model stores `approved`; its API docs say `verified`. Both mean
 * the same thing and both are read as verified (FA-202). Only `approved` used
 * to be, so a `verified` licence showed "Not uploaded" and its driver "0/3
 * verified".
 *
 * A status the payload leaves out is **never** read as verified (FA-226). A
 * file on record with no status is waiting for review ("Pending review"); no
 * file is nothing to review. An unknown value is logged once and read the same
 * way. ⏳ The exact enum on list, show and upload is being confirmed (D1.4).
 */
const DOC_STATUS_BY_VALUE: Readonly<Record<string, DocumentStatus>> = {
  approved:     'verified',
  verified:     'verified',
  pending:      'pending',
  rejected:     'rejected',
  not_uploaded: 'not_uploaded',
};

const warnedDocStatuses = new Set<string>();

function toDocStatus(raw: string | null | undefined, hasFile = false): DocumentStatus {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value) {
    const known = DOC_STATUS_BY_VALUE[value];
    if (known) return known;
    if (!warnedDocStatuses.has(value)) {
      warnedDocStatuses.add(value);
      logger.warn(
        `[driversApi] Unknown document status "${raw}"; showing it as ` +
        `${hasFile ? 'pending review' : 'not uploaded'}.`,
      );
    }
  }
  return hasFile ? 'pending' : 'not_uploaded';
}

function toDriverStatus(s?: string): Driver['status'] {
  if (s === 'active')   return 'active';
  if (s === 'inactive') return 'inactive';
  if (s === 'pending')  return 'pending';
  if (s === 'blocked')  return 'blocked';
  // Legacy: on_leave → inactive
  return 'inactive';
}

/** Raw block / toggle-status response payload. `cancelled_sessions` is optional. */
interface StatusChangeResponse {
  data?: {
    id: number | string;
    status: string;
    cancelled_sessions?: {
      swap_sessions?: number[];
      charging_sessions?: number[];
    };
  };
}

/**
 * Coerce the raw `cancelled_sessions` field into a well-formed shape, or undefined
 * when absent. Tolerates missing arrays so callers never crash on partial payloads.
 */
function normalizeCancelledSessions(
  raw?: { swap_sessions?: number[]; charging_sessions?: number[] },
): CancelledSessions | undefined {
  if (!raw) return undefined;
  return {
    swap_sessions: raw.swap_sessions ?? [],
    charging_sessions: raw.charging_sessions ?? [],
  };
}

/** A 2xx status-change answer, read without inventing the status it omitted. */
function toStatusChangeResult(res: StatusChangeResponse | undefined): DriverStatusChangeResult {
  return {
    status: res?.data?.status ? toDriverStatus(res.data.status) : null,
    cancelled_sessions: normalizeCancelledSessions(res?.data?.cancelled_sessions),
  };
}

function toVehicleStatus(s?: string): VehicleStatus {
  if (s === 'active')      return 'active';
  if (s === 'charging')    return 'charging';
  if (s === 'maintenance') return 'maintenance';
  return 'idle';
}

function toFcStatus(s?: string): FastChargingStatus {
  // Real backend values: active | inactive | maintenance
  // Legacy values: busy | high_demand | unavailable | error
  if (s === 'maintenance' || s === 'inactive' || s === 'unavailable' || s === 'error') return 'error';
  if (s === 'busy' || s === 'high_demand') return 'high_demand';
  return 'operational'; // active → operational
}

function toNotificationType(s?: string): NotificationType {
  if (s === 'warning') return 'warning';
  if (s === 'success') return 'success';
  if (s === 'error')   return 'error';
  if (s === 'info')    return 'info';
  return 'alert';
}

function mapDriver(d: ApiDriver): Driver {
  // Real API returns flat fields; the show endpoint returns nested document objects.
  const license = d.driving_license;
  const plate   = d.plate;
  const customs = d.customs_card;

  const licenseNum   = license?.number ?? license?.license_number ?? d.driving_license_number ?? undefined;
  // The explicit status (nested block, or the list's flat field) when there is
  // one. Without it, a licence image on record is "Pending review" — never
  // "Verified", which only a reviewer can make it (FA-226). A licence number
  // alone is not a reviewable document.
  const licenseFileUrl = license?.file_url ?? d.driving_license_file_url ?? undefined;
  const hasLicenseFile = !!(licenseFileUrl || license?.back_file_url || d.driving_license_file);
  const licenseStatus  = toDocStatus(license?.status ?? d.driving_license_status, hasLicenseFile);
  // The saved answer when the payload has one (FA-212). Otherwise, whether
  // there is anything licence-shaped on record. Not `!!license`: the detail
  // endpoint sends a `driving_license` block even when it is "not_uploaded",
  // which made every driver read as "Has licence".
  const hasLicense = d.has_license ?? license?.has_license
    ?? (licenseStatus !== 'not_uploaded' || !!licenseNum);

  // The document block is the truth and the flat column is the fallback, in that
  // order: a detail edited on a driver who has a licence or plate on file is
  // written onto that record, and only a driver with no document yet keeps it on
  // the user row. Reading the flat column first would show a stale date for
  // every driver who has ever uploaded a licence.
  const documents: DriverDocuments = {
    license: {
      status:          licenseStatus,
      hasLicense,
      number:          licenseNum,
      expiryDate:      license?.expiry_date ?? d.driving_license_expiry ?? undefined,
      fileUrl:         licenseFileUrl,
      backFileUrl:     license?.back_file_url,
      rejectionReason: license?.rejection_reason ?? undefined,
    },
    customsCard: { status: toDocStatus(customs?.status) },
    plate: {
      status:          toDocStatus(plate?.status ?? d.plate_status, !!plate?.file_url),
      number:          plate?.number ?? plate?.plate_number ?? d.plate_number ?? undefined,
      fileUrl:         plate?.file_url,
      rejectionReason: plate?.rejection_reason ?? undefined,
    },
  };

  // Motorcycle: list returns assigned_motorcycle; show returns motorcycle
  const moto = d.assigned_motorcycle ?? d.motorcycle;

  return {
    id:           String(d.id),
    name:         d.name,
    phone:        d.phone,
    email:        d.email    ?? undefined,
    address:      d.address  ?? undefined,
    city:         d.city     ?? undefined,
    vehicleModel: moto?.model_name ?? moto?.model ?? '',
    assignedMotorcycleId:    moto?.id != null ? String(moto.id) : undefined,
    assignedMotorcyclePlate: moto?.plate_number ?? undefined,
    status:       toDriverStatus(d.status),
    walletBalance: moneyToNumber(readMoney(d.wallet, { amount: d.wallet_balance })),
    dialCode:       toDialCode(d.country_code),
    isoCountryCode: toIsoCountryCode(d.iso_country_code),
    createdAt:     d.created_at ?? undefined,
    documents,
  };
}

/**
 * The device's advertised command list, or **undefined** when it advertises
 * none.
 *
 * The distinction matters: undefined means "this payload says nothing about
 * capabilities", and the controls stay enabled on that basis. An empty array is
 * a device that positively accepts nothing, and greys them out. Collapsing the
 * two would disable every control on every backend that has not shipped the
 * field yet.
 */
function toSupportedCommands(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter((c): c is string => typeof c === 'string')
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * A GPS fix quality as the device reported it, or 'unknown' when it reported
 * none. A missing value used to read 'strong' (FA-218, FA-311).
 */
function toGpsSignal(raw: unknown): GpsSignal {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return value === 'strong' || value === 'weak' || value === 'none' ? value : 'unknown';
}

function mapMotorcycle(m: ApiMotorcycle): Vehicle {
  const iot = m.iot_device;
  const gps = iot?.latest_gps;
  // Real API returns brand + model separately ("VEGO" + "Pro 400"); combine
  // them. Nothing when it sends neither: this used to say "VegoMax Pro", a
  // name no vehicle carries (FA-205).
  const model = [m.brand, m.model_name ?? m.model].filter(Boolean).join(' ').trim() || undefined;
  // Real API driver is `assigned_user`; older shape used `driver`.
  const driver = m.assigned_user ?? m.driver ?? undefined;

  // Position, or nothing. This used to fall back to 24.7136 / 46.6753 — central
  // Riyadh — which silently relocated every vehicle that had never reported GPS.
  // For a Jordanian fleet that put the whole offline half of the fleet in another
  // country. A missing position is now missing: the maps drop the marker and the
  // lists say so. A lone 0 is a legal latitude or longitude; exactly 0 / 0 is
  // an unlocated row, not a place (FA-328, see readPosition).
  const coordinates = readPosition(
    [gps?.latitude, gps?.longitude],
    [m.current_lat, m.current_lng],
    [iot?.latitude, iot?.longitude],
  );

  return {
    id:                 String(m.id),
    // The plate as sent, or nothing — never the invented "VH-{id}".
    plateNumber:        m.plate_number?.trim() || undefined,
    model,
    status:             toVehicleStatus(m.status),
    // Real API: battery.battery_percentage is the SOC. Absent stays absent: a
    // vehicle with no reading is not at 0 % (FA-207).
    batteryLevel:       readNumber(m.battery?.battery_percentage, m.battery?.soc_pct),
    location:           m.city ?? '',
    coordinates,
    assignedDriverId:   driver ? String(driver.id) : undefined,
    assignedDriverName: driver?.name,
    totalDistanceKm:    readNumber(m.total_distance_km),
    // The last reading, or nothing — 0 km/h is a reading, "no telemetry" is not.
    currentSpeedKmh:    readNumber(gps?.speed, iot?.speed_kmh),
    estimatedRangeKm:   readNumber(m.estimated_range_km),
    // No default. This was `?? 80` — a ceiling no fleet had set, shown back to
    // the operator as theirs, on a slider that stopped at 45. Unknown is
    // unknown; the control panel says so rather than picking a number.
    speedLimitKmh:      m.speed_limit_kmh ?? undefined,
    isLocked:           m.is_locked ?? false,
    isEngineRunning:    m.is_engine_running ?? false,
    gpsSignal:          toGpsSignal(gps?.gps_signal ?? iot?.gps_signal),
    // Absent stays absent: a device that reported nothing is not known to be
    // offline, and must not be drawn grey and "Offline" on that guess.
    isOnline:           typeof iot?.is_online === 'boolean' ? iot.is_online : undefined,
    lastSeenAt:         iot?.last_seen_at || undefined,
    supportedCommands:  toSupportedCommands(m.supported_commands ?? iot?.supported_commands),
  };
}

/**
 * A map position from the first `[lat, lng]` source that carries one, or
 * **undefined**.
 *
 * Each pair is read as a pair, never the latitude of one source with the
 * longitude of the next. A pair is a position only when both halves read as
 * numbers within range and it is not exactly 0 / 0 (FA-328). That point is in
 * the Gulf of Guinea, and it is what an unlocated row looks like when the
 * column defaults to `"0.00000000"`: it used to drop a pin at sea and stretch
 * the map fit to the whole world. A 0 / 0 source falls through to the next
 * one. A lone 0 stays: the equator and the prime meridian are real places.
 */
function readPosition(...sources: Array<[unknown, unknown]>): { lat: number; lng: number } | undefined {
  for (const [rawLat, rawLng] of sources) {
    const lat = num(rawLat);
    const lng = num(rawLng);
    if (lat === undefined || lng === undefined) continue;
    if (lat === 0 && lng === 0) continue;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
    return { lat, lng };
  }
  return undefined;
}

/**
 * The position a site record carries, or **undefined**.
 *
 * Cabinets and piles used to fall back to 24.7136 / 46.6753 — central Riyadh —
 * exactly as vehicles did, in three separate copies of the same expression. A
 * site with no coordinate is unlocated; it is dropped from maps and labelled in
 * lists. Both fields must resolve: a lone latitude is not a position.
 *
 * The backend sends these as strings ("24.71360000"), hence `num()`; and
 * "0.00000000" / "0.00000000" is unlocated, not a site at sea (FA-328).
 */
function readSiteCoordinates(
  s: { lat?: string | number; lng?: string | number; latitude?: number; longitude?: number },
): { lat: number; lng: number } | undefined {
  return readPosition([s.lat, s.lng], [s.latitude, s.longitude]);
}

/**
 * The country a cabinet or pile row states for itself, or **undefined**.
 *
 * Neither list sends one today, and the backend's scoping of both to the
 * fleet's country may not add one: the client places a station by its position
 * (@/lib/country-bounds). If a row does name its country, that is better
 * evidence than a position, so it is read: an ISO alpha-2 code under
 * `iso_country_code`, `country_code` or `country`, or a `country` block with a
 * `code`, as on `/fleet-admin/me`. A country *name*, or anything else, is
 * ignored rather than guessed at.
 */
function readSiteCountry(
  s: { iso_country_code?: unknown; country_code?: unknown; country?: unknown },
): IsoCountryCode | undefined {
  const block = asRecord(s.country);
  const candidates = [
    s.iso_country_code,
    s.country_code,
    block ? block.iso_country_code ?? block.code ?? block.iso_code : s.country,
  ];
  for (const raw of candidates) {
    const iso = typeof raw === 'string' ? toIsoCountryCode(raw) : undefined;
    if (iso) return iso;
  }
  return undefined;
}

function mapCabinet(c: ApiCabinet): SwappingStation {
  return {
    id:                 String(c.id),
    cabinetId:          c.cabinet_id ?? `#CF-${String(c.id).padStart(4, '0')}`,
    name:               c.name ?? `Cabinet ${c.id}`,
    district:           c.district ?? c.address ?? c.location ?? '',
    // No 'Riyadh' default. Stamping a city name onto a record is worse than
    // stamping a coordinate: the wrong *name* reads as fact in a list, an export
    // and a search, and nothing about it looks like a placeholder.
    city:               c.city ?? '',
    isoCountryCode:     readSiteCountry(c),
    coordinates:        readSiteCoordinates(c),
    readyBatteries:     c.ready_batteries     ?? c.ready_batteries_count     ?? 0,
    chargingBatteries:  c.charging_batteries  ?? c.charging_batteries_count  ?? 0,
    emptySlots:         c.empty_slots         ?? c.empty_slots_count         ?? 0,
    totalCapacity:      c.total_capacity      ?? c.total_slots               ?? 0,
    avgWaitTimeMinutes: c.avg_wait_time_minutes ?? c.avg_wait_minutes        ?? 0,
    todaySwaps:         c.today_swaps         ?? c.today_swaps_count         ?? 0,
  };
}

/**
 * `BatteryStation` — the shape the live map speaks — as a projection of the
 * swapping station.
 *
 * `stationsApi.list` used to re-map `ApiCabinet` by hand, which is how a third
 * copy of the Riyadh fallback survived the first two being noticed. It is a
 * strict subset: every field here is either a rename of a `SwappingStation`
 * field or a constant, so there is nothing left to drift.
 */
function toBatteryStation(s: SwappingStation): BatteryStation {
  return {
    id:                 s.id,
    name:               s.name,
    district:           s.district,
    city:               s.city,
    isoCountryCode:     s.isoCountryCode,
    coordinates:        s.coordinates,
    available:          s.readyBatteries,
    charging:           s.chargingBatteries,
    // The cabinet endpoint reports no in-use count; ready + charging is the whole
    // picture it gives us.
    inUse:              0,
    totalCapacity:      s.totalCapacity,
    avgWaitTimeMinutes: s.avgWaitTimeMinutes,
    todaySwaps:         s.todaySwaps,
    type:               'swap',
  };
}

function mapPile(p: ApiPile): FastChargingCabinet {
  // The list endpoint returns pre-computed port counts directly.
  // The show endpoint also includes a chargers[] array — use it as fallback.
  const chargers = p.chargers ?? [];

  const available  = p.available_ports
    ?? chargers.filter((c) => c.status === 'free' || c.status === 'available' || c.available === true).length;
  const charging   = p.charging_ports
    ?? chargers.filter((c) => c.status === 'busy' || c.status === 'charging').length;
  const error      = p.error_ports
    ?? chargers.filter((c) => c.status === 'error' || c.status === 'maintenance' || c.status === 'offline').length;
  const totalPorts = p.total_ports
    ?? (chargers.length || (p.charger_count ?? 0));

  return {
    id:                   String(p.id),
    cabinetId:            p.pile_id ?? p.dev_id ?? `FC-${String(p.id).padStart(5, '0')}`,
    name:                 p.name ?? `Pile ${p.id}`,
    district:             p.district ?? p.address ?? p.location ?? '',
    city:                 p.city ?? '',
    isoCountryCode:       readSiteCountry(p),
    coordinates:          readSiteCoordinates(p),
    availablePorts:       available,
    chargingPorts:        charging,
    errorPorts:           error,
    totalPorts,
    avgChargeTimeMinutes: p.avg_charge_time_minutes ?? 0,
    todaySessions:        p.today_sessions ?? p.today_sessions_count ?? 0,
    status:               toFcStatus(p.status ?? p.live_status),
  };
}

/** Transaction `type` values that move money **out** of the wallet. */
const DEBIT_TYPES = new Set([
  'debit', 'fast_charging', 'fast_charge', 'charging', 'swap', 'battery_swap', 'bonus_reversal',
]);

/**
 * Transaction `type` values that move money **into** the wallet: the stored
 * `credit`, the legacy top-up spellings and `refund`. Bonuses are matched
 * through `BONUS_TX_TYPES` / `ledger_type` in {@link toDirection}.
 */
const CREDIT_TYPES = new Set(['credit', 'top_up', 'topup', 'refund']);

/**
 * Which way the money moved.
 *
 * The backend's `direction` is authoritative when present. Otherwise the *type*
 * decides — never the sign of the amount. Confirmed convention (§8 of
 * dashboard-country-currency-answers-updated.md): a debit arrives as a
 * **positive** amount with `type: "debit"`, and a negative passed in is
 * normalised to its magnitude on write. Reading the sign was exactly why debits
 * rendered green as credits.
 *
 * A type no document names, with no `direction`, is `'unknown'` (FA-411): a
 * hold, capture or release row must not read as income. It used to default to
 * `'in'`, a green "+".
 */
function toDirection(tx: ApiTransaction): TransactionDirection {
  const raw = (tx.direction ?? '').toLowerCase();
  if (raw === 'in' || raw === 'out') return raw;
  const type   = tx.type ?? '';
  const ledger = tx.ledger_type ?? '';
  if (DEBIT_TYPES.has(type) || ledger === 'bonus_reversal') return 'out';
  if (CREDIT_TYPES.has(type) || BONUS_TX_TYPES.includes(type) || ledger === 'bonus') return 'in';
  return 'unknown';
}

/**
 * Every status the backend stores (fleet-admin-pending-confirmations-answers §4).
 * The column is free text as far as this client can tell, so the cast it used to
 * get was a promise nobody made.
 */
const KNOWN_TX_STATUSES: ReadonlySet<string> = new Set(['pending', 'completed', 'failed', 'cancelled', 'expired']);

/**
 * A status we know, or `'unknown'` plus the value as sent.
 *
 * An unvalidated status reached the page's lookup tables as `undefined`, and the
 * label lookup threw — one new backend status white-screened the whole Wallet
 * page. Absent stays `'completed'`, as it always has.
 */
function toTransactionStatus(raw: string | undefined): Pick<WalletTransaction, 'status' | 'rawStatus'> {
  if (raw == null) return { status: 'completed' };
  return KNOWN_TX_STATUSES.has(raw)
    ? { status: raw as WalletTransaction['status'] }
    : { status: 'unknown', rawStatus: raw };
}

/**
 * Every transaction `type` a backend document names, and what it means here.
 *
 * - `credit` / `debit` are the stored values (fleet-admin-pending-confirmations-
 *   answers §4; dashboard-country-currency-answers-updated §8).
 * - `top_up`, `charging`, `swap` are legacy row values (API_CONTRACT §11).
 * - The rest are the sub-kind names of the endpoint's own `type` filter
 *   (pending-confirmations §4).
 *
 * `debit` is not here: what it paid for comes from {@link debitKind}.
 * Anything not listed is `other` — guessing "Top-Up" is how a bonus credit would
 * have been shown, and exported, as fleet-funded money.
 */
const DOCUMENTED_TX_KINDS: ReadonlyMap<string, TransactionType> = new Map([
  ['credit',        'top_up'],
  ['top_up',        'top_up'],
  ['topup',         'top_up'],
  ['refund',        'refund'],
  ['swap',          'battery_swap'],
  ['battery_swap',  'battery_swap'],
  ['charging',      'fast_charge'],
  ['fast_charge',   'fast_charge'],
  ['fast_charging', 'fast_charge'],
]);

/**
 * What a debit paid for, by its `reference_type`, or undefined when it can't be
 * told.
 *
 * No document names the value for a swap or charging debit. The type filter's
 * vocabulary is `swap` / `fast_charging`, but the backend's status report shows
 * `reference_type` holding model class names (`TopupBonusGrant`), so a swap
 * debit may just as well be `SwapSession` or `App\Models\SwapSession`. Matching
 * the normalised name — namespace dropped, lower-cased, `_` and `-` removed —
 * on "swap" or "charg" covers every one of those spellings. Anything else is
 * `other`, not "Battery Swap" by default.
 */
function debitKind(referenceType: string): TransactionType | undefined {
  const name = referenceType
    .slice(referenceType.lastIndexOf('\\') + 1)
    .toLowerCase()
    .replace(/[_-]/g, '');
  if (name.includes('swap'))  return 'battery_swap';
  if (name.includes('charg')) return 'fast_charge';
  return undefined;
}

/**
 * Backend `type` values that mark a bonus credit. The backend's status report
 * names `bonus` (with `reference_type: TopupBonusGrant`); `ledger_type: "bonus"`
 * marks one too, see {@link toTransactionType}.
 *
 * Also matched against `reference_type` on a `credit` row. There is deliberately
 * no filter option for bonuses: the server-side filter value isn't confirmed,
 * and the endpoint answers an unknown one with a 422.
 */
export const BONUS_TX_TYPES: string[] = ['bonus'];

function toTransactionType(tx: ApiTransaction): Pick<WalletTransaction, 'type' | 'rawType'> {
  const rawType = tx.type ?? '';
  const ref     = tx.reference_type ?? '';
  const ledger  = tx.ledger_type ?? '';

  // `ledger_type` is where the backend puts bonuses, so it wins over `type`.
  if (ledger === 'bonus')          return { type: 'bonus', rawType: ledger };
  if (ledger === 'bonus_reversal') return { type: 'bonus_reversal', rawType: ledger };
  if (BONUS_TX_TYPES.includes(rawType)) return { type: 'bonus', rawType };
  if (rawType === 'bonus_reversal')     return { type: 'bonus_reversal', rawType };
  if (rawType === 'credit' && ref && BONUS_TX_TYPES.includes(ref)) return { type: 'bonus', rawType: ref };

  if (rawType === 'debit') {
    // Spending — reference_type says on what. An unknown one stays a debit (the
    // direction is unaffected) but is labelled with the value we were given.
    const kind = debitKind(ref);
    return kind ? { type: kind } : { type: 'other', rawType: ref || rawType };
  }

  const kind = DOCUMENTED_TX_KINDS.get(rawType);
  return kind ? { type: kind } : { type: 'other', rawType };
}

/** Every `label_code` the backend documents (reply of 2026-12-06, §5). */
const KNOWN_LABEL_CODES: ReadonlySet<string> = new Set<TransactionLabelCode>([
  'battery_swap_hold', 'battery_swap_charge', 'battery_swap_hold_released',
  'fast_charging_hold', 'fast_charging_charge', 'fast_charging_hold_released',
  'topup', 'bonus', 'bonus_reversal', 'refund',
  'staff_credit', 'signup_credit', 'credit', 'debit',
]);

/**
 * The backend's own classification of the row: its `label_code` when it is one
 * we have words for, else the `label` it came with. A row with no code, or an
 * unknown code and no label, gets neither, and {@link toTransactionType} names it.
 */
function toTransactionLabel(tx: ApiTransaction): Pick<WalletTransaction, 'labelCode' | 'serverLabel'> {
  const code = tx.label_code?.trim();
  if (!code) return {};
  if (KNOWN_LABEL_CODES.has(code)) return { labelCode: code as TransactionLabelCode };
  const label = tx.label?.trim();
  return label ? { serverLabel: label } : {};
}

/**
 * A top-up made by a fleet admin: `reference_type` "Topup" (namespace and case
 * ignored, as in {@link debitKind}) **and** `meta.initiated_by_fleet_admin_id`.
 * Its `note` is the backend's English audit text ("Wallet top-up by fleet admin
 * #111"), so the UI shows its own label instead. Either half missing → the note.
 */
function isFleetAdminTopUp(tx: ApiTransaction): boolean {
  const ref = tx.reference_type ?? '';
  const adminId = tx.meta?.initiated_by_fleet_admin_id;
  return ref.slice(ref.lastIndexOf('\\') + 1).toLowerCase() === 'topup'
    && adminId != null && adminId !== '';
}

/** Fields already warned about, so a page of bad rows logs once per field. */
const warnedTxFields = new Set<string>();

/**
 * `value` as text the UI can print, or undefined.
 *
 * Strings pass, numbers and booleans become strings, and `null` is absent.
 * Anything else — an object or an array — is absent too, with a dev warning:
 * rendered as a React child it throws, and takes the whole Wallet page down.
 */
function txText(value: unknown, field: string): string | undefined {
  if (value == null) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (!warnedTxFields.has(field)) {
    warnedTxFields.add(field);
    logger.warn(`[Wallet] Unexpected ${Array.isArray(value) ? 'array' : typeof value} in transaction "${field}"; showing "—".`, value);
  }
  return undefined;
}

/** An amount: a decimal string or a number, or absent. */
function txAmount(value: unknown, field: string): string | number | undefined {
  return typeof value === 'number' ? value : txText(value, field);
}

/** A finite number, or absent. */
function txNumber(value: unknown, field: string): number | undefined {
  if (value == null) return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  txText(value, field);
  return undefined;
}

/** A nested `{ id, name }` person with both fields as text. */
function txPerson(value: unknown, field: string): { id: string; name: string } | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    txText(value, field);
    return undefined;
  }
  const p = value as Record<string, unknown>;
  return { id: txText(p.id, `${field}.id`) ?? '', name: txText(p.name, `${field}.name`) ?? '' };
}

/**
 * The row with every field this mapper reads in the type it declares.
 *
 * Backend `7a5dcda` turned `payment_method` from a string into an object; the
 * table rendered it as a React child, which threw (React #31) and took the
 * Wallet page down in production. `payment_method` and `admin` have their own
 * readers now, and every other field is checked here, so the next shape change
 * renders "—" and logs a warning instead of crashing.
 */
function sanitizeTransaction(tx: ApiTransaction): ApiTransaction {
  const raw  = tx as unknown as Record<string, unknown>;
  const meta = raw.meta && typeof raw.meta === 'object' ? raw.meta as Record<string, unknown> : undefined;
  const wallet = raw.wallet && typeof raw.wallet === 'object' ? raw.wallet as Record<string, unknown> : undefined;
  return {
    id:             txText(raw.id, 'id') ?? '',
    reference:      txText(raw.reference, 'reference'),
    created_at:     txText(raw.created_at, 'created_at'),
    type:           txText(raw.type, 'type'),
    direction:      txText(raw.direction, 'direction'),
    amount:         txAmount(raw.amount, 'amount'),
    signed_amount:  txAmount(raw.signed_amount, 'signed_amount'),
    currency:       txText(raw.currency, 'currency'),
    minor_units:    txNumber(raw.minor_units, 'minor_units'),
    decimals:       txNumber(raw.decimals, 'decimals'),
    status:         txText(raw.status, 'status'),
    description:    txText(raw.description, 'description'),
    note:           txText(raw.note, 'note'),
    reference_type: txText(raw.reference_type, 'reference_type'),
    ledger_type:    txText(raw.ledger_type, 'ledger_type'),
    label_code:     txText(raw.label_code, 'label_code'),
    label:          txText(raw.label, 'label'),
    meta:           meta && {
      initiated_by_fleet_admin_id: txText(meta.initiated_by_fleet_admin_id, 'meta.initiated_by_fleet_admin_id'),
    },
    user:           txPerson(raw.user, 'user'),
    driver:         txPerson(raw.driver, 'driver'),
    wallet:         wallet && { user: txPerson(wallet.user, 'wallet.user') },
    payment_method: tx.payment_method,
    admin:          tx.admin,
  };
}

/**
 * The row's `payment_method`: an object since `7a5dcda`, a string before it,
 * `null` on rows no gateway handled. A `brand` **and** a `last4` make a card;
 * an object with either missing is a gateway row with no card on record.
 */
function readPaymentMethod(value: unknown): TransactionPaymentMethod | undefined {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) {
    const text = txText(value, 'payment_method');
    return text ? { kind: 'text', value: text } : undefined;
  }
  const pm = value as Record<string, unknown>;
  const gateway = txText(pm.gateway, 'payment_method.gateway') || undefined;
  const brand   = txText(pm.brand, 'payment_method.brand')?.trim();
  const last4   = txText(pm.last4, 'payment_method.last4')?.trim();
  return brand && last4 ? { kind: 'card', gateway, brand, last4 } : { kind: 'gateway', gateway };
}

/** The row's `admin.name` (or a plain-string admin), or undefined. */
function readAdminName(value: unknown): string | undefined {
  const name = value != null && typeof value === 'object' && !Array.isArray(value)
    ? txText((value as Record<string, unknown>).name, 'admin.name')
    : txText(value, 'admin');
  return name?.trim() || undefined;
}

/**
 * Who started the row, for {@link WalletTransaction.adminId}: `admin.id`, else
 * `meta.initiated_by_fleet_admin_id`. An explicit `admin: null` with no id in
 * `meta` is the row saying no admin did (**null**); a row with neither field
 * says nothing (undefined).
 */
function readAdminId(row: ApiTransaction, tx: ApiTransaction): string | null | undefined {
  const admin = row.admin;
  const fromAdmin = admin != null && typeof admin === 'object' && !Array.isArray(admin)
    ? txText((admin as Record<string, unknown>).id, 'admin.id')
    : undefined;
  const id = (fromAdmin ?? tx.meta?.initiated_by_fleet_admin_id ?? '').toString().trim();
  if (id) return id;
  return admin === null ? null : undefined;
}

function mapTransaction(row: ApiTransaction): WalletTransaction {
  const tx = sanitizeTransaction(row);
  // Driver may be nested under wallet.user, or directly on tx.user / tx.driver
  const driver = tx.wallet?.user ?? tx.user ?? tx.driver;

  // Fixed-precision money object — resolved through integer minor units.
  // `amount` is the magnitude by contract, but a legacy row that still carries a
  // negative must not become a negative magnitude, so take the absolute value.
  const raw   = readMoney(tx);
  const money = raw.minorUnits < 0
    ? { ...raw, minorUnits: -raw.minorUnits, amount: fromMinorUnits(-raw.minorUnits, raw.decimals) }
    : raw;

  const direction = toDirection(tx);
  // Prefer the backend's own signed string; otherwise apply the sign ourselves so
  // the field is always present and always consistent with `direction`.
  const signedAmount = tx.signed_amount != null && tx.signed_amount !== ''
    ? String(tx.signed_amount)
    : (direction === 'out' && money.minorUnits !== 0 ? `-${money.amount}` : money.amount);

  return {
    id:            String(tx.id),
    reference:     tx.reference?.trim() || undefined,
    createdAt:     tx.created_at ?? new Date().toISOString(),
    driverId:      String(driver?.id ?? ''),
    driverName:    driver?.name ?? '',
    amount:        moneyToNumber(money),
    money,
    direction,
    signedAmount,
    ...toTransactionType(tx),
    ...toTransactionLabel(tx),
    paymentMethod: readPaymentMethod(tx.payment_method),
    note:          tx.note ?? tx.description,
    byFleetAdmin:  isFleetAdminTopUp(tx),
    ...toTransactionStatus(tx.status),
    adminName:     readAdminName(tx.admin),
    adminId:       readAdminId(row, tx),
  };
}

function mapNotification(n: ApiNotification): Notification {
  return {
    id:          String(n.id),
    type:        toNotificationType(n.type),
    title:       n.title ?? 'Notification',
    description: n.body ?? n.message ?? '',
    createdAt:   n.created_at ?? new Date().toISOString(),
    read:        !!n.read_at,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Countries — GET /countries
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One country as the roster endpoint returns it.
 *
 * Field names are given generously because this payload is consumed by three
 * clients and has already been renamed once: `phone_example` used to hold the
 * mask that is now `phone_placeholder`, and an environment that has not picked
 * up the repair migration still sends the old meaning.
 *
 * The two are not interchangeable and are read for different jobs:
 *
 *   phone_placeholder  "5X XXX XXXX"     the input mask — the field's placeholder
 *   phone_example      "+966512345678"   a real E.164 number — the "e.g." in an error
 */
interface ApiCountry {
  code?: string | null;
  iso_code?: string | null;
  iso_country_code?: string | null;
  name?: string | null;
  name_en?: string | null;
  name_ar?: string | null;
  /** Dial prefix, e.g. "+962". On this payload `country_code` is an alias for it. */
  dial_code?: string | null;
  country_code?: string | null;
  currency?: string | null;
  currency_code?: string | null;
  currency_decimals?: number | null;
  decimals?: number | null;
  /** The currency in words, e.g. "دينار" / "Jordanian Dinar". Null for a market without one. */
  currency_name_ar?: string | null;
  currency_name_en?: string | null;
  phone_regex?: string | null;
  phone_placeholder?: string | null;
  /** Real E.164 number since the reseed; a format mask on older environments. */
  phone_example?: string | null;
  phone_example_national?: string | null;
  national_number_length?: number | null;
  is_active?: boolean | null;
  /** What this market calls the vehicle — `{ ar, en }`. Seeded per country. */
  vehicle_term?: { ar?: string | null; en?: string | null } | null;
  /** IANA timezone of the market, e.g. "Asia/Amman". */
  timezone?: string | null;
}

/** Does this look like a format mask ("5X XXX XXXX") rather than a number? */
function looksLikeMask(value: string): boolean {
  return /[Xx#]/.test(value);
}

function mapCountry(c: ApiCountry): Country | null {
  const isoCountryCode = toIsoCountryCode(c.code ?? c.iso_code ?? c.iso_country_code);
  if (!isoCountryCode) return null;

  // The seed is the backstop for any fact this environment omits — never a
  // hardcoded assumption at the point of use.
  const seed = SEEDED_COUNTRIES[isoCountryCode];

  const dialCode = toDialCode(c.dial_code ?? c.country_code) ?? seed?.dialCode;
  if (!dialCode) return null;

  const rawExample = c.phone_example ?? '';
  const currency   = c.currency ?? c.currency_code ?? seed?.currency ?? undefined;
  const phoneRegex = c.phone_regex ?? seed?.phoneRegex ?? '';

  // The length is read off `phone_regex` first — the rule the number is actually
  // validated against, and so the one value that cannot disagree with it. The
  // backend now derives its own the same way and reports 9; the fallback stays
  // because it is the right order independent of that fix.
  //
  // `national_number_length` is **null** where nothing can be derived, which
  // means "unknown, use your own" — not zero. Only a positive integer is taken;
  // anything else falls through to the seed rather than capping the field short.
  const reportedLength =
    typeof c.national_number_length === 'number' && c.national_number_length > 0
      ? Math.floor(c.national_number_length)
      : undefined;

  // The "e.g." in a validation message has to be a number the operator could
  // actually type — the national form of the real example, never the mask. The
  // national field leads; `phone_example` is now a real E.164 number, so it is
  // reduced to its national digits when the national field is missing.
  const exampleFromE164 = rawExample && !looksLikeMask(rawExample)
    ? toNationalNumber(rawExample, dialCode)
    : '';
  const exampleNational = [c.phone_example_national ?? '', exampleFromE164]
    .find((candidate) => candidate && matchesPhoneRegex(candidate, phoneRegex));

  return {
    isoCountryCode,
    dialCode,
    nameEn: c.name_en ?? c.name ?? seed?.nameEn ?? isoCountryCode,
    nameAr: c.name_ar ?? seed?.nameAr ?? c.name_en ?? isoCountryCode,
    currency,
    currencyDecimals:
      c.currency_decimals ?? c.decimals ?? seed?.currencyDecimals ?? decimalsForCurrency(currency),
    currencyNameAr: toCurrencyName(c.currency_name_ar),
    currencyNameEn: toCurrencyName(c.currency_name_en),
    phoneRegex,
    // `phone_placeholder` is the mask, and it is what the input's placeholder
    // shows. `phone_example` is only a fallback while an environment still holds
    // a mask there — never once it holds a real number.
    phonePlaceholder:
      c.phone_placeholder ||
      (rawExample && looksLikeMask(rawExample) ? rawExample : '') ||
      seed?.phonePlaceholder ||
      '',
    phoneExampleNational: exampleNational ?? seed?.phoneExampleNational ?? '',
    nationalNumberLength:
      phoneLengthFromRegex(phoneRegex) ??
      reportedLength ??
      seed?.nationalNumberLength ??
      15,
    // The vehicle noun is this market's, never the app's. Left undefined when
    // neither the payload nor the seed has one, so callers fall through to the
    // neutral term instead of inheriting another country's word.
    vehicleTerm: toVehicleTerm(c.vehicle_term) ?? seed?.vehicleTerm,
    // The market's own clock, for every time of day on screen (FAQ-6).
    timeZone: toTimeZone(c.timezone) ?? seed?.timeZone,
  };
}

export const countriesApi = {
  /**
   * The country roster: `GET /countries`, at the **API root** and with no token —
   * it has to render on the login screen, before there is a session.
   *
   * Never throws. An unreachable backend and a successful-but-empty response are
   * the same outcome for the caller — no roster — and both fall back to the
   * offline seed. The shared environment currently returns zero countries, which
   * is why the empty case is a warning and not an error: a login screen with no
   * country to pick would be worse than one seeded with the two live markets.
   */
  async list(): Promise<Country[]> {
    let mapped: Country[] = [];

    try {
      const raw = await apiClient.get<unknown>('/countries');
      mapped = extractList<ApiCountry>(raw)
        .filter((c) => c.is_active !== false)
        .map(mapCountry)
        .filter((c): c is Country => c !== null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(
        `[countriesApi] GET /countries failed (${message}) — falling back to the ` +
        'seeded SA/JO roster.',
      );
      return seededCountries();
    }

    if (mapped.length === 0) {
      logger.warn(
        '[countriesApi] GET /countries returned no usable countries — falling back ' +
        'to the seeded SA/JO roster.',
      );
      return seededCountries();
    }

    return mapped;
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Fleet self-profile — GET /fleet-admin/me
// ─────────────────────────────────────────────────────────────────────────────

/**
 * `GET /fleet-admin/me`, across the shapes it is documented and observed in.
 *
 * The currency and the country sit at **two levels**: some payloads carry them
 * on `fleet`, the documented one carries `currency` / `currency_decimals` at the
 * top and the country as a sibling `country` block. Both are read, fleet-first,
 * because a field that moved must not silently become "unresolved".
 *
 * `country.vehicle_term` is the only place this app can learn what this market
 * calls the vehicle, which is why the `country` block is read at all.
 *
 * Note `fleet.country_code`: on a **user** that name means the dial prefix, but
 * on the fleet block the backend puts an ISO code ("JO") in it. `toIsoCountryCode`
 * rejects "+962" outright, so reading both here cannot mistake one for the other.
 */
interface ApiFleetMe {
  fleet?: {
    id?: number | string;
    name?: string;
    company_name?: string | null;
    iso_country_code?: string | null;
    /** ISO code on this block, despite the name. Dial prefixes are rejected. */
    country_code?: string | null;
    currency?: string | null;
    currency_decimals?: number | null;
    max_drivers?: number | null;
    status?: string | null;
  };
  /** The fleet's country — the source of `vehicle_term`. */
  country?: {
    code?: string | null;
    iso_code?: string | null;
    name_en?: string | null;
    dial_code?: string | null;
    vehicle_term?: { ar?: string | null; en?: string | null } | null;
    /** As on `GET /countries`, when the profile repeats it. */
    timezone?: string | null;
  } | null;
  currency?: string | null;
  currency_decimals?: number | null;
  /** A zero in the fleet's currency, e.g. `{ amount: "0.000", decimals: 3 }`. */
  money_format?: { currency?: string | null; decimals?: number | null } | null;
  user?: {
    id?: number | string;
    name?: string;
    email?: string | null;
  };
}

export const fleetAdminApi = {
  /**
   * The fleet's own profile: which country it belongs to and which currency its
   * money is denominated in.
   *
   * This is the single source of truth for both. A fleet's country lives on its
   * fleet record and is not client-selectable — the Fleet Admin realm rejects a
   * `?country=` parameter with a 422, so never send one.
   */
  async getMe(): Promise<FleetProfile> {
    const raw = await apiClient.get<{ data?: ApiFleetMe } & ApiFleetMe>('/fleet-admin/me');
    const body = (raw.data && typeof raw.data === 'object') ? raw.data : raw;
    const fleet   = body.fleet ?? {};
    const country = body.country ?? {};

    const isoCountryCode =
      toIsoCountryCode(fleet.iso_country_code)
      ?? toIsoCountryCode(fleet.country_code)
      ?? toIsoCountryCode(country.code ?? country.iso_code)
      ?? null;

    // Prefer the fleet's declared currency, then the top-level block the
    // documented payload uses, then `money_format`'s own example, and only then
    // the country seed.
    const seeded   = seededCurrencyFor(isoCountryCode);
    const currency =
      fleet.currency ?? body.currency ?? body.money_format?.currency ?? seeded?.currency;
    const decimals =
      fleet.currency_decimals
      ?? body.currency_decimals
      ?? body.money_format?.decimals
      ?? seeded?.currencyDecimals
      ?? decimalsForCurrency(currency);

    // A profile without a currency is not a profile we can format money against.
    // Fail loudly rather than substituting a default — callers treat the throw as
    // "unresolved" and render amounts unlabelled, which is the honest outcome.
    if (!currency || decimals == null) {
      throw new Error(
        'GET /fleet-admin/me returned no currency for this fleet ' +
        `(currency=${String(fleet.currency)}, iso_country_code=${String(fleet.iso_country_code)}).`,
      );
    }

    return {
      id:               String(fleet.id ?? ''),
      name:             fleet.name ?? fleet.company_name ?? '',
      isoCountryCode,
      currency,
      currencyDecimals: decimals,
      maxDrivers:       fleet.max_drivers ?? undefined,
      status:           fleet.status ?? undefined,
      // Unlike the currency, a missing vehicle term is not fatal: the UI falls
      // back to the country seed and then to a neutral noun. See
      // `resolveVehicleTerm()` in @/hooks/useVehicleTerm.
      vehicleTerm:      toVehicleTerm(country.vehicle_term),
      // Optional too: the roster and the seed supply the market's timezone
      // when the profile does not. See `useMarketTime()`.
      timeZone:         toTimeZone(country.timezone),
    };
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Fleet API
// ─────────────────────────────────────────────────────────────────────────────

/** Safely extract a list from any of: T[], { data: T[] }, { data: { data: T[] } } */
function extractList<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj['data'])) return obj['data'] as T[];
    if (obj['data'] && typeof obj['data'] === 'object') {
      const inner = obj['data'] as Record<string, unknown>;
      if (Array.isArray(inner['data'])) return inner['data'] as T[];
    }
  }
  return [];
}

/**
 * One page of a paginated list, with the server's counts **when it sent them**
 * (FA-302, FA-306, FA-224).
 *
 * `lastPage` and `total` are absent when the response carried no paginator
 * counts. Callers must then say the list may be incomplete whenever a full page
 * came back, never present it as everything there is.
 */
export interface ListPage<T> {
  rows: T[];
  /** The page these rows are, 1-based. */
  page: number;
  perPage: number;
  lastPage?: number;
  /** Rows matching the filters across all pages. */
  total?: number;
}

const warnedListEnvelopes = new Set<string>();

/**
 * Read one page of rows and its paginator counts, whichever Laravel shape the
 * endpoint uses. ⏳ D1.3: the envelope of sessions, alarms, IoT devices and
 * notifications is not confirmed, so all three shapes are accepted:
 *
 *     { data: [...], meta: { current_page, last_page, per_page, total } }   resource collection
 *     { data: { data: [...], current_page, last_page, per_page, total } }   wrapped paginator
 *     { data: [...], current_page, last_page, per_page, total }             bare paginator
 *
 * Anything else (a bare array, a `data` array with no counts) keeps its rows,
 * comes back without `lastPage`/`total`, and is logged once per endpoint.
 */
function readListPage<T>(
  raw: unknown,
  requested: { page: number; perPage: number },
  endpoint: string,
  { warnWithoutCounts = true }: { warnWithoutCounts?: boolean } = {},
): ListPage<T> {
  const rows = extractList<T>(raw);
  const asRecord = (v: unknown): Record<string, unknown> | undefined =>
    v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
  const top = asRecord(raw);
  const counts = [asRecord(top?.['meta']), asRecord(top?.['data']), top]
    .find((c) => c !== undefined && 'current_page' in c && ('last_page' in c || 'total' in c));

  if (!counts) {
    if (warnWithoutCounts && !warnedListEnvelopes.has(endpoint)) {
      warnedListEnvelopes.add(endpoint);
      logger.warn(
        `[API] ${endpoint} sent no paginator counts (current_page/last_page/total); ` +
        'the list is shown as "may be incomplete" whenever a full page comes back.',
      );
    }
    return { rows, page: requested.page, perPage: requested.perPage };
  }

  const int = (v: unknown): number | undefined => {
    const n = typeof v === 'string' ? Number(v) : v;
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined;
  };
  const perPage  = int(counts['per_page']) || requested.perPage;
  const total    = int(counts['total']);
  const lastPage = int(counts['last_page'])
    ?? (total !== undefined ? Math.max(1, Math.ceil(total / perPage)) : undefined);
  return {
    rows,
    page: int(counts['current_page']) || requested.page,
    perPage,
    lastPage: lastPage !== undefined ? Math.max(1, lastPage) : undefined,
    total,
  };
}

/** Rows per request, and the page cap, when a whole list is walked (FA-224). */
const WHOLE_LIST_PER_PAGE = 100;
const WHOLE_LIST_MAX_PAGES = 50;

/**
 * Every row of a list the UI needs whole: pickers, KPIs, maps and the
 * client-side tabs and search of drivers, vehicles, cabinets, piles and zones
 * (FA-224).
 *
 * These were fetched with no paging params and only `data` was read, so a
 * paginated answer (Laravel's default is 15 rows) would have shown page 1
 * everywhere without a word. Now each page asks for 100 rows and `last_page` is
 * followed. A response without paginator counts is taken as the whole list, as
 * before. ⏳ D1.3: if an endpoint refuses `per_page`/`page` (422), the plain
 * request is sent instead, so this can never break a list that works today.
 */
async function fetchAllRows<T>(path: string): Promise<T[]> {
  const sep = path.includes('?') ? '&' : '?';
  const rows: T[] = [];
  for (let page = 1; page <= WHOLE_LIST_MAX_PAGES; page++) {
    let raw: unknown;
    try {
      raw = await apiClient.get<unknown>(`${path}${sep}per_page=${WHOLE_LIST_PER_PAGE}&page=${page}`);
    } catch (err) {
      if (page === 1 && err instanceof ApiError && err.status === 422) {
        logger.warn(`[API] ${path} refused per_page/page (422); fetching it without them.`);
        return extractList<T>(await apiClient.get<unknown>(path));
      }
      throw err;
    }
    const result = readListPage<T>(raw, { page, perPage: WHOLE_LIST_PER_PAGE }, path, { warnWithoutCounts: false });
    rows.push(...result.rows);
    if (result.lastPage === undefined || page >= result.lastPage || result.rows.length === 0) return rows;
  }
  logger.warn(
    `[API] ${path}: stopped after ${WHOLE_LIST_MAX_PAGES} pages (${rows.length} rows); ` +
    'the rest of the list is not shown.',
  );
  return rows;
}

/**
 * What `GET …/motorcycles/{id}/battery` reported. **Every field is absent when
 * the payload does not carry it**: these used to default to 0, and the details
 * card then preferred that 0 over the list's real SOC and showed 0 % / 0 km
 * (FA-207).
 */
export interface MotorcycleBattery {
  level?: number;         // state of charge, 0–100
  sohPct?: number;        // state of health, %
  rangeKm?: number;
  voltage?: number;
  temperature?: number;
}

/**
 * What `GET …/motorcycles/{id}/statistics` reported, every field absent when
 * missing. No trips: the platform has none — activity is swap and charging
 * sessions (FA-206).
 */
export interface MotorcycleStatistics {
  swaps?: number;
  charges?: number;
  alarms?: number;
  totalDistanceKm?: number;
}

/**
 * A finite number from a payload field, or **undefined**. Takes the first
 * candidate that is a number, a numeric string ("24.5"), or an object with a
 * numeric `total` — the statistics endpoint is recorded as nesting its counts
 * (`swap_sessions.total`, `alarms.total`). `Number()` on such an object is
 * NaN, and "NaN" was what the Alarms card showed (FA-206).
 */
function readNumber(...candidates: unknown[]): number | undefined {
  for (const raw of candidates) {
    const value = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as { total?: unknown }).total
      : raw;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
      const n = Number(value);
      if (Number.isFinite(n)) return n;
    }
  }
  return undefined;
}

/** A plain object, or undefined. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

/** A single-resource answer's payload: `{ data: {...} }` or the object itself. */
function payloadRecord(res: unknown): Record<string, unknown> {
  const obj = asRecord(res) ?? {};
  return asRecord(obj.data) ?? obj;
}

const warnedShapes = new Set<string>();

/** Log, once per endpoint, a 2xx whose fields we could not find. */
function warnUnreadShape(endpoint: string, payload: Record<string, unknown>): void {
  if (warnedShapes.has(endpoint)) return;
  warnedShapes.add(endpoint);
  logger.warn(
    `[fleetApi] ${endpoint} answered without any field this page reads; showing "—". ` +
    `Keys: ${Object.keys(payload).join(', ') || '(none)'}`,
  );
}

// ── Vehicle control commands ─────────────────────────────────────────────────
//
// POST /fleet-admin/motorcycles/{id}/command — the fleet-admin realm's own route
// for the IoT command layer. SuperAdmin drives the same hardware through
// POST /iot-devices/{imei}/{action}; that route is keyed by IMEI, which a
// fleet motorcycle payload does not carry, and is scoped to a realm this app's
// token does not hold. Fleet Admin commands go through here.

export type VehicleCommand = 'lock' | 'unlock' | 'start' | 'stop' | 'emergency_stop' | 'set_speed_limit';

/**
 * Control state as the backend reports it — **every field optional**.
 *
 * Each field used to be defaulted (`is_locked ?? false`) and then adopted as
 * authoritative. A 2xx that named only the field it changed therefore made the
 * panel announce that the engine was stopped and the speed limit was 0, neither
 * of which the backend had said. An absent field now stays absent, and the
 * caller keeps the value it already had.
 */
export interface VehicleControlState {
  isLocked?: boolean;
  isEngineRunning?: boolean;
  speedLimitKmh?: number;
}

/**
 * What a control command did.
 *
 * `unsupported` is kept distinct from `failed` because they need different
 * words and different consequences: a device that cannot lock will never lock,
 * so that control is disabled from then on, while a failure is worth retrying.
 * Collapsing both into `null` — which is what this returned before — meant an
 * operator retried a command the hardware does not implement, indefinitely.
 */
export type VehicleCommandOutcome =
  | { ok: true;  state: VehicleControlState }
  | { ok: false; reason: 'unsupported' | 'failed' | 'unconfirmed'; message: string | null };

/**
 * Does this failure mean the device cannot do this, rather than that the attempt
 * went wrong?
 *
 * `422 command_not_supported` is the backend's explicit signal. A 404/405/501 on
 * the command route is the same thing said structurally — the action is not a
 * thing this deployment can do — and must not be dressed up as a transient
 * error the operator should retry.
 */
function isUnsupportedCommand(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  if (err.code === 'command_not_supported') return true;
  return err.status === 404 || err.status === 405 || err.status === 501;
}

/**
 * The state a successful command implies about the field it acted on.
 *
 * A 2xx for `lock` means the vehicle is locked — that is what the response
 * *means*, so it is not an assumption. It says nothing about the engine, which
 * is why nothing else is filled in here.
 */
function intendedState(action: VehicleCommand, speedLimit?: number): VehicleControlState {
  switch (action) {
    case 'lock':            return { isLocked: true };
    case 'unlock':          return { isLocked: false };
    case 'start':           return { isEngineRunning: true };
    case 'stop':            return { isEngineRunning: false };
    // Only the engine. Whether an emergency stop also engages the lock is
    // backend behaviour we have not confirmed, and "locked" is a security claim
    // — if it locks, the response says so and that wins.
    case 'emergency_stop':  return { isEngineRunning: false };
    case 'set_speed_limit': return speedLimit != null ? { speedLimitKmh: speedLimit } : {};
  }
}

export const fleetApi = {
  async list(): Promise<Vehicle[]> {
    return (await fetchAllRows<ApiMotorcycle>('/fleet-admin/motorcycles')).map(mapMotorcycle);
  },

  async getById(id: string): Promise<Vehicle | null> {
    try {
      const res = await apiClient.get<{ data?: ApiMotorcycle } | ApiMotorcycle>(
        `/fleet-admin/motorcycles/${id}`,
      );
      const raw = (res as { data?: ApiMotorcycle }).data ?? (res as ApiMotorcycle);
      return mapMotorcycle(raw);
    } catch {
      return null;
    }
  },

  /**
   * Battery state + latest log. The shape is unconfirmed (⏳ D1.1), so both
   * the flat form and the nested ones (`battery`, `latest_log`,
   * `latest_battery`) are read, flat first. A field none of them carries is
   * left out, never 0.
   */
  async getBattery(id: string): Promise<MotorcycleBattery | null> {
    try {
      const res = await apiClient.get<unknown>(`/fleet-admin/motorcycles/${id}/battery`);
      const d = payloadRecord(res);
      const sources = [d, asRecord(d.battery), asRecord(d.latest_log), asRecord(d.latest_battery)]
        .filter((s): s is Record<string, unknown> => !!s);
      const pick = (...keys: string[]) => readNumber(...sources.flatMap((s) => keys.map((k) => s[k])));
      const battery: MotorcycleBattery = {
        level:       pick('battery_percentage', 'soc_pct', 'soc', 'battery_level'),
        // `soh` is the one source (batteries.soh), at one decimal, and `null`
        // means "no reading" (FAQ-11): once a payload carries the key, nothing
        // else is read in its place. `soh_pct`, the older name, only counts on
        // a payload with no `soh` at all.
        sohPct:      sources.some((s) => 'soh' in s) ? pick('soh') : pick('soh_pct'),
        rangeKm:     pick('estimated_range_km', 'range_km'),
        voltage:     pick('voltage'),
        temperature: pick('temperature'),
      };
      if (Object.values(battery).every((v) => v === undefined)) warnUnreadShape('GET …/battery', d);
      return battery;
    } catch {
      return null;
    }
  },

  /**
   * Swap / charging / alarm counts for a motorcycle. Reads the nested
   * `{ swap_sessions: { total } }` shape recorded from the backend and the flat
   * `*_count` one until the shape is confirmed (⏳ D1.1). No trips (FA-206).
   */
  async getStatistics(id: string): Promise<MotorcycleStatistics | null> {
    try {
      const res = await apiClient.get<unknown>(`/fleet-admin/motorcycles/${id}/statistics`);
      const top = payloadRecord(res);
      const d = asRecord(top.statistics) ?? top;
      const stats: MotorcycleStatistics = {
        swaps:           readNumber(d.swap_sessions, d.swap_sessions_count, d.total_swaps, d.swaps),
        charges:         readNumber(d.charging_sessions, d.charging_sessions_count, d.total_charges, d.charges),
        alarms:          readNumber(d.alarms, d.alarms_count, d.total_alarms),
        totalDistanceKm: readNumber(d.total_distance_km, d.distance_km),
      };
      if (Object.values(stats).every((v) => v === undefined)) warnUnreadShape('GET …/statistics', d);
      return stats;
    } catch {
      return null;
    }
  },

  /**
   * Assign a driver — body: { user_id }. A refusal **throws** the ApiError, so
   * the picker can show the backend's reason (driver already riding, vehicle
   * not in this fleet…) instead of a generic "failed" (FA-201, FA-243).
   */
  async assignDriver(motorcycleId: string, driverId: string): Promise<void> {
    await apiClient.post(
      `/fleet-admin/motorcycles/${motorcycleId}/assign-driver`,
      { user_id: Number(driverId) },
    );
  },

  /** Unassign the current driver. Throws the ApiError on a refusal. */
  async unassignDriver(motorcycleId: string): Promise<void> {
    await apiClient.delete(`/fleet-admin/motorcycles/${motorcycleId}/assign-driver`);
  },

  /**
   * Send a control command to a motorcycle.
   * Endpoint: POST /fleet-admin/motorcycles/{id}/command
   *
   * These buttons cut a moving vehicle's engine, so the one thing this must
   * never do is report a success it did not get. Every failure is classified and
   * returned — see {@link VehicleCommandOutcome} — instead of being flattened
   * into a single `null` the UI could only describe as "command failed".
   */
  async sendCommand(
    motorcycleId: string,
    action: VehicleCommand,
    speedLimit?: number,
  ): Promise<VehicleCommandOutcome> {
    try {
      const res = await apiClient.post<{
        data?: { is_locked?: boolean; is_engine_running?: boolean; speed_limit_kmh?: number };
      }>(`/fleet-admin/motorcycles/${motorcycleId}/command`, {
        action,
        ...(action === 'set_speed_limit' && speedLimit != null ? { speed_limit: speedLimit } : {}),
      });

      const d = res?.data ?? {};
      // What the backend reported wins; what the command *means* fills only the
      // gaps it left. A field neither of them mentions stays undefined, and the
      // caller keeps whatever it already knew.
      return {
        ok: true,
        state: {
          ...intendedState(action, speedLimit),
          ...(d.is_locked         !== undefined ? { isLocked:        d.is_locked }         : {}),
          ...(d.is_engine_running !== undefined ? { isEngineRunning: d.is_engine_running } : {}),
          ...(d.speed_limit_kmh   !== undefined ? { speedLimitKmh:   d.speed_limit_kmh }   : {}),
        },
      };
    } catch (err) {
      const unsupported = isUnsupportedCommand(err);
      const timedOut    = isTimeoutError(err);
      logger.warn(
        `[fleetApi] Command "${action}" on motorcycle ${motorcycleId} ` +
        `${unsupported ? 'is not supported by this device' : 'failed'}:`,
        err,
      );
      return {
        ok: false,
        // No answer in time: the command may have reached the vehicle, so the
        // panel must not say "nothing has changed".
        reason: unsupported ? 'unsupported' : timedOut ? 'unconfirmed' : 'failed',
        // The backend's own sentence when it wrote one ("must be between 10 and
        // 80") — it knows more about why than any message this layer could
        // compose. Null for no answer and for a bare "HTTP 500", which the
        // panel words itself, in the UI language.
        message: serverMessage(err),
      };
    }
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Stations API (legacy BatteryStation used by the live map)
// ─────────────────────────────────────────────────────────────────────────────

export const stationsApi = {
  async list(): Promise<BatteryStation[]> {
    // One cabinet mapper, then a projection — see toBatteryStation.
    return (await fetchAllRows<ApiCabinet>('/fleet-admin/cabinets')).map(mapCabinet).map(toBatteryStation);
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Drivers API
// ─────────────────────────────────────────────────────────────────────────────

export interface DriverCreateInput {
  name: string;
  /** Full E.164, e.g. '+962791234567'. Build it with `toE164()`. */
  phone: string;
  /**
   * Dial prefix for `phone`, sent as the API's `country_code`.
   *
   * On a **user** `country_code` is the dial prefix, not an ISO code — the ISO
   * code lives in `iso_country_code`. A fleet's drivers are always in the fleet's
   * country, so this is the fleet's dial code, never a per-driver choice.
   */
  dialCode?: DialCode;
  email?: string;
  address?: string;
  city?: string;
  documents?: DriverDocuments;
}

/**
 * Deliberately absent from both inputs:
 *
 * - **`status`** — `POST`/`PUT /fleet-admin/drivers` do not accept it. Status is
 *   owned by `/toggle-status`, `/block` and `/unblock`, which also return the
 *   sessions they cancelled. A `status` on this body was collected by the form
 *   and dropped on the floor.
 * - **`vehicleModel`** — a motorcycle is assigned with
 *   `POST /fleet-admin/motorcycles/{id}/assign-driver`, by id. A model *name* is
 *   not an assignment and was never sent.
 */
export type DriverUpdateInput = Partial<DriverCreateInput>;

/** Files + fields for POST /fleet-admin/drivers/{id}/documents (any subset). */
export interface DriverDocumentUploadInput {
  licenseFront?: File | null;
  licenseBack?: File | null;
  licenseNumber?: string;
  licenseExpiry?: string;
  plateImage?: File | null;
  plateNumber?: string;
}

export const driversApi = {
  async list(): Promise<Driver[]> {
    return (await fetchAllRows<ApiDriver>('/fleet-admin/drivers')).map(mapDriver);
  },

  /** Full driver detail — includes document file_url / rejection_reason the list omits. */
  async get(id: string): Promise<Driver | null> {
    try {
      const res = await apiClient.get<{ data?: ApiDriver } | ApiDriver>(`/fleet-admin/drivers/${id}`);
      const raw = (res as { data?: ApiDriver }).data ?? (res as ApiDriver);
      return mapDriver(raw);
    } catch {
      return null;
    }
  },

  async create(input: DriverCreateInput): Promise<Driver> {
    // POST /fleet-admin/drivers — only send fields the backend accepts
    const body: Record<string, string | boolean | undefined> = {
      name:  input.name,
      phone: input.phone,
    };
    // "Has licence / No licence" was collected and never sent (FA-212).
    // ⏳ The backend is confirming it accepts `has_license` on POST and PUT.
    if (input.documents?.license)                body['has_license']            = input.documents.license.hasLicense;
    if (input.dialCode)                          body['country_code']           = input.dialCode;
    if (input.email)                             body['email']                  = input.email;
    if (input.address)                           body['address']                = input.address;
    if (input.city)                              body['city']                   = input.city;
    if (input.documents?.license?.number)        body['driving_license_number'] = input.documents.license.number;
    if (input.documents?.license?.expiryDate)    body['driving_license_expiry'] = input.documents.license.expiryDate;
    if (input.documents?.plate?.number)          body['plate_number']           = input.documents.plate.number;

    const res = await apiClient.post<{ data: ApiDriver } | ApiDriver>('/fleet-admin/drivers', body);
    // Handle both { data: ApiDriver } and flat ApiDriver responses
    const raw = (res as { data?: ApiDriver }).data ?? (res as ApiDriver);
    return mapDriver(raw);
  },

  /**
   * Save a driver's details. Every failure **throws** the ApiError (FA-201):
   * this used to return null on anything but a field error, and the form then
   * closed as if it had saved, discarding the operator's edits. The form now
   * stays open with the backend's reason.
   */
  async update(id: string, updates: DriverUpdateInput): Promise<Driver> {
    // PUT /fleet-admin/drivers/:id — send every field the caller supplied.
    //
    // The guards are `!== undefined`, not truthiness. Truthiness meant `''` was
    // indistinguishable from "not supplied", so an operator could never clear
    // an email, address or city: the field was dropped and the old value
    // survived, with the form showing the clear as if it had saved. `undefined`
    // is "leave alone"; `''` is "clear this", and it is sent as `''`.
    //
    // Confirmed: `''` and `null` both clear, for every nullable field here, so
    // the `''` we already send is right. The two exceptions are `name` and
    // `phone` — a blank one is a 422 naming the field rather than a silent wipe
    // (a driver with no phone cannot log in). The form blocks both before they
    // get here; if one slips through, the form shows the 422 on its field.
    const body: Record<string, string | boolean | undefined> = {};
    if (updates.name     !== undefined) body['name']         = updates.name;
    if (updates.phone    !== undefined) body['phone']        = updates.phone;
    if (updates.dialCode !== undefined) body['country_code'] = updates.dialCode;
    if (updates.email    !== undefined) body['email']        = updates.email;
    if (updates.address  !== undefined) body['address']      = updates.address;
    if (updates.city     !== undefined) body['city']         = updates.city;

    // Licence expiry and plate number were accepted by `create` and silently
    // dropped by `update`. Editing either one alone was a no-op unless the
    // operator also happened to attach a file, because only the multipart
    // documents endpoint carried them.
    const license = updates.documents?.license;
    const plate   = updates.documents?.plate;
    // Persist the operator's "Has licence / No licence" answer (FA-212).
    if (license?.hasLicense !== undefined) body['has_license']            = license.hasLicense;
    if (license?.number     !== undefined) body['driving_license_number'] = license.number;
    if (license?.expiryDate !== undefined) body['driving_license_expiry'] = license.expiryDate;
    if (plate?.number       !== undefined) body['plate_number']           = plate.number;

    const res = await apiClient.put<{ data: ApiDriver } | ApiDriver>(`/fleet-admin/drivers/${id}`, body);
    const raw = (res as { data?: ApiDriver }).data ?? (res as ApiDriver);
    return mapDriver(raw);
  },

  /**
   * Upload a driver's licence / plate documents (multipart).
   * Endpoint: POST /fleet-admin/drivers/{id}/documents
   * Returns the updated license + plate document state, or null when there is
   * nothing to send. A failed upload **throws** the {@link ApiError}: the
   * operator has to see why the files were refused (too large, wrong type),
   * rather than a "driver saved" dialog over documents that never arrived.
   */
  async uploadDocuments(
    id: string,
    input: DriverDocumentUploadInput,
  ): Promise<Pick<DriverDocuments, 'license' | 'plate'> | null> {
    const fd = new FormData();
    if (input.licenseFront)  fd.append('driving_license_front', input.licenseFront);
    if (input.licenseBack)   fd.append('driving_license_back', input.licenseBack);
    if (input.licenseNumber) fd.append('driving_license_number', input.licenseNumber);
    if (input.licenseExpiry) fd.append('driving_license_expiry', input.licenseExpiry);
    if (input.plateImage)    fd.append('plate_image', input.plateImage);
    if (input.plateNumber)   fd.append('plate_number', input.plateNumber);

    let hasAny = false;
    fd.forEach(() => { hasAny = true; });
    if (!hasAny) return null;

    const res = await apiClient.postForm<{
      data?: {
        driving_license?: { status?: string; number?: string; expiry_date?: string; file_url?: string; back_file_url?: string; rejection_reason?: string | null };
        plate?: { status?: string; number?: string; file_url?: string; rejection_reason?: string | null };
      };
    }>(`/fleet-admin/drivers/${id}/documents`, fd);

    const lic = res.data?.driving_license;
    const pl  = res.data?.plate;
    const licStatus = toDocStatus(lic?.status, !!(lic?.file_url || lic?.back_file_url));
    return {
      license: {
        status:          licStatus,
        hasLicense:      licStatus !== 'not_uploaded',
        number:          lic?.number,
        expiryDate:      lic?.expiry_date,
        fileUrl:         lic?.file_url,
        backFileUrl:     lic?.back_file_url,
        rejectionReason: lic?.rejection_reason ?? undefined,
      },
      plate: {
        status:          toDocStatus(pl?.status, !!pl?.file_url),
        number:          pl?.number,
        fileUrl:         pl?.file_url,
        rejectionReason: pl?.rejection_reason ?? undefined,
      },
    };
  },

  /**
   * Toggle active ↔ inactive. Returns the new status plus any sessions the
   * backend cancelled (present only when the result is `inactive`).
   *
   * A refusal **throws** the ApiError (FA-210): it used to return null, and
   * the confirmation closed as if the driver had been deactivated. `status`
   * is null when the server accepted the change without saying the result;
   * the caller re-reads the driver rather than guess.
   */
  async toggleStatus(id: string): Promise<DriverStatusChangeResult> {
    const res = await apiClient.patch<StatusChangeResponse>(
      `/fleet-admin/drivers/${id}/toggle-status`,
    );
    return toStatusChangeResult(res);
  },

  /** Block a driver. Same contract as {@link toggleStatus}. */
  async block(id: string): Promise<DriverStatusChangeResult> {
    const res = await apiClient.patch<StatusChangeResponse>(
      `/fleet-admin/drivers/${id}/block`,
    );
    return toStatusChangeResult(res);
  },

  /** Unblock a driver. Same contract as {@link toggleStatus}. */
  async unblock(id: string): Promise<DriverStatusChangeResult> {
    const res = await apiClient.patch<StatusChangeResponse>(
      `/fleet-admin/drivers/${id}/unblock`,
    );
    return toStatusChangeResult(res);
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Zones API  (/fleet-admin/zones)
// ─────────────────────────────────────────────────────────────────────────────

interface ApiZone {
  id: number | string;
  name_en: string;
  name_ar: string;
  type: string;
  /** km/h, 1–200, meaningful only on `slow` zones; `null` = no limit. */
  speed_limit: number | null;
  coordinates: string; // WKT POLYGON
  is_active: boolean;
  /**
   * Whether the backend binds riders to this zone. Distinct from `is_active`:
   * a fleet zone binds that fleet's drivers and not the individual owners
   * riding the same roads. See {@link import('@/types').Zone.enforced}.
   */
  enforced?: boolean | null;
  created_at?: string;
}

interface ApiZoneSingleResponse {
  success: boolean;
  data: ApiZone;
}

function wktToPoints(wkt: string): ZonePoint[] {
  const match = wkt.match(/POLYGON\s*\(\((.+)\)\)/i);
  if (!match) return [];
  const pairs = match[1].split(',').map((s) => s.trim().split(/\s+/));
  // WKT uses (lng lat) order; drop the closing duplicate point
  return pairs
    .slice(0, -1)
    .map(([lngStr, latStr]) => ({ lat: parseFloat(latStr), lng: parseFloat(lngStr) }));
}

function pointsToWkt(points: ZonePoint[]): string {
  if (points.length === 0) return '';
  const closed = [...points, points[0]];
  return `POLYGON((${closed.map((p) => `${p.lng} ${p.lat}`).join(', ')}))`;
}

/**
 * Every zone type the app can render. `ZONE_TYPES` in @/lib/zone-types is keyed
 * by exactly these, and the zone cards index it unguarded — anything outside the
 * union reaches `cfg.labelKey` as `undefined.labelKey` and throws.
 */
const ZONE_TYPE_VALUES: readonly ZoneType[] = ['normal', 'slow', 'restricted'];

/**
 * Names the backend has used for a zone type that are not the union's own.
 * `operational` was the old default written here — it is the permissive zone,
 * i.e. `normal`.
 */
const ZONE_TYPE_ALIASES: Record<string, ZoneType> = {
  operational: 'normal',
  standard:    'normal',
  low_speed:   'slow',
  slow_zone:   'slow',
  no_ride:     'restricted',
  noride:      'restricted',
  forbidden:   'restricted',
  prohibited:  'restricted',
};

/**
 * Total over the real {@link ZoneType} union — there is no input that can make
 * this return something the zone cards cannot render.
 *
 * An unrecognised type falls back to `normal` rather than `restricted`: a zone
 * we cannot classify must not be presented as a no-riding zone the fleet's
 * drivers are barred from, and the warning below is how the mismatch surfaces.
 */
function toZoneType(raw: unknown): ZoneType {
  const key = String(raw ?? '').trim().toLowerCase();
  if ((ZONE_TYPE_VALUES as readonly string[]).includes(key)) return key as ZoneType;
  const alias = ZONE_TYPE_ALIASES[key];
  if (alias) return alias;
  if (key) logger.warn(`[Zones] Unknown zone type "${key}" — rendering as "normal".`);
  return 'normal';
}

/**
 * The zone's effective speed limit, by the backend's rules (reply 2026-10-20):
 * `null` is "no limit", a limit only applies to `slow` zones — the 25–60 some
 * `normal` zones still carry is ignored — and `0` is never valid. A slow zone
 * without a valid limit shouldn't exist; it reads as "no limit" with a warning.
 */
function zoneSpeedLimit(api: ApiZone, type: ZoneType): number | null {
  if (type !== 'slow') return null;
  const kmh = typeof api.speed_limit === 'string' ? Number(api.speed_limit) : api.speed_limit;
  if (isValidZoneSpeedLimit(kmh)) return kmh;
  logger.warn(`[Zones] Slow zone ${api.id} has no valid speed_limit (${JSON.stringify(api.speed_limit)}); showing "no limit".`);
  return null;
}

function mapApiZone(api: ApiZone): Zone {
  const nameEn = api.name_en ?? '';
  const type   = toZoneType(api.type);
  return {
    id:           String(api.id),
    name:         nameEn || api.name_ar || 'Unnamed',
    name_en:      nameEn,
    name_ar:      api.name_ar ?? '',
    type,
    speedLimitKmh: zoneSpeedLimit(api, type),
    active:       api.is_active,
    // `?? undefined` on purpose: a payload without the flag says nothing about
    // enforcement, and the card must not claim it either way.
    enforced:     api.enforced ?? undefined,
    visible:      true,
    polygon:      wktToPoints(api.coordinates ?? ''),
    createdAt:    api.created_at ?? new Date().toISOString(),
  };
}

export interface ZoneCreateInput {
  name_en: string;
  name_ar: string;
  type: ZoneType;
  /** Sent only for a `slow` zone; every other type sends `null`. */
  speedLimitKmh: number | null;
  active: boolean;
  polygon: ZonePoint[];
}

export type ZoneUpdateInput = Partial<Omit<ZoneCreateInput, 'polygon'>> & {
  polygon?: ZonePoint[];
  visible?: boolean;
};

export const zonesApi = {
  async list(): Promise<Zone[]> {
    // Every zone: the map, the list and the overlap check all need the whole
    // set. `?limit=100` was not a Laravel paging param (FA-327).
    return (await fetchAllRows<ApiZone>('/fleet-admin/zones')).map(mapApiZone);
  },

  async create(input: ZoneCreateInput): Promise<Zone> {
    const res = await apiClient.post<ApiZoneSingleResponse>('/fleet-admin/zones', {
      name_en:     input.name_en,
      name_ar:     input.name_ar,
      type:        input.type,
      speed_limit: zoneSpeedLimitPayload(input.type, input.speedLimitKmh),
      coordinates: pointsToWkt(input.polygon),
      is_active:   input.active,
    });
    return mapApiZone(res.data);
  },

  async update(id: string, updates: ZoneUpdateInput): Promise<Zone | null> {
    const { visible: _visible, ...rest } = updates;
    if (Object.keys(rest).length === 0) return null; // visible-only — no backend call

    const body: Record<string, unknown> = {};
    if (rest.name_en      !== undefined) body.name_en     = rest.name_en;
    if (rest.name_ar      !== undefined) body.name_ar     = rest.name_ar;
    if (rest.type         !== undefined) body.type        = rest.type;
    if (rest.speedLimitKmh !== undefined || rest.type !== undefined) {
      body.speed_limit = zoneSpeedLimitPayload(rest.type, rest.speedLimitKmh);
    }
    if (rest.active       !== undefined) body.is_active   = rest.active;
    if (rest.polygon      !== undefined) body.coordinates = pointsToWkt(rest.polygon);

    const res = await apiClient.put<ApiZoneSingleResponse>(`/fleet-admin/zones/${id}`, body);
    return mapApiZone(res.data);
  },

  async remove(id: string): Promise<void> {
    await apiClient.delete(`/fleet-admin/zones/${id}`);
  },

  async restore(zone: Zone): Promise<Zone> {
    return zonesApi.create({
      name_en:      zone.name_en,
      name_ar:      zone.name_ar,
      type:         zone.type,
      speedLimitKmh: zone.speedLimitKmh,
      active:       zone.active,
      polygon:      zone.polygon,
    });
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Dashboard API
// ─────────────────────────────────────────────────────────────────────────────

interface ApiDashboard {
  total_motorcycles?: number;
  available_batteries?: number;
  charging_batteries?: number;
  low_battery_count?: number;
  /** Backend returns null when the fleet has no data yet */
  average_soc?: number | null;
  average_soh?: number | null;
  // No trip counters: the platform has no trips (FA-217).
  success_rate?: number | null;
  /** Money: a scalar on older responses, a currency-aware object on current ones. */
  average_cost_per_motorcycle?: number | string | ApiMoneyFields | null;
  // Confirmed new counters
  total_drivers?: number;
  unresolved_alarms?: number;
  online_devices?: number;
  // Real trend field names returned by the backend
  fleet_trend?: number | string | null;
  drivers_trend?: number | string | null;
  batteries_trend?: number | string | null;
  // Legacy names (kept as fallback in case API version changes)
  total_motorcycles_trend?: number | string | null;
  available_batteries_trend?: number | string | null;
}

interface ApiUsageBucket {
  hour?: number | string;
  label?: string;
  count?: number;
  value?: number;
}

interface ApiHealthPoint {
  month?: string;
  label?: string;
  /** Null for a month with no battery readings. */
  avg_soh?: number | string | null;
  health?: number | string | null;
  value?: number | string | null;
}

export const dashboardApi = {
  async getMetrics(): Promise<DashboardMetrics> {
    const raw = await apiClient.get<{ data?: ApiDashboard } & ApiDashboard>('/fleet-admin/dashboard');
    // Backend may wrap in { data: {...} } or return the flat object directly
    const res: ApiDashboard = (raw.data && typeof raw.data === 'object') ? raw.data : raw;

    // Average cost per vehicle is money. It arrives either as a bare scalar or as
    // the currency-aware object, and rendering the object would print
    // "[object Object]" — resolve both through integer minor units. Null, absent
    // or an object with no amount is *unknown*, not 0 (FA-319): the backend has
    // no trips, and this trip-era figure may simply not be sent.
    const rawAvgCost = res.average_cost_per_motorcycle;
    const avgCostObject = rawAvgCost !== null && typeof rawAvgCost === 'object' ? rawAvgCost : null;
    const avgCostKnown = avgCostObject
      ? (avgCostObject.amount ?? avgCostObject.balance ?? null) !== null || typeof avgCostObject.minor_units === 'number'
      : rawAvgCost !== null && rawAvgCost !== undefined && rawAvgCost !== '';
    const avgCost = avgCostKnown
      ? readMoney(avgCostObject ?? { amount: rawAvgCost as string | number })
      : undefined;

    return {
      activeFleet:             res.total_motorcycles ?? 0,
      availableBatteries:      res.available_batteries ?? 0,
      chargingBatteries:       res.charging_batteries ?? 0,
      lowBatteryCount:         res.low_battery_count ?? 0,
      // Null or absent stays absent: "—", never "0%" (FA-319).
      averageSoc:              readNumber(res.average_soc),
      successRate:             readNumber(res.success_rate),
      averageCostPerVehicle:   avgCost?.amount,
      // Trend fields — backend uses short names (fleet_trend, batteries_trend…)
      // Fall back to legacy long names in case the API version changes. None
      // sent (or not a number): no trend, not a 0 % one (FA-320).
      fleetTrend:              readNumber(res.fleet_trend, res.total_motorcycles_trend),
      driversTrend:            readNumber(res.drivers_trend),
      batteriesTrend:          readNumber(res.batteries_trend, res.available_batteries_trend),
      // New counters from the dashboard endpoint
      totalDrivers:            res.total_drivers ?? 0,
      unresolvedAlarms:        res.unresolved_alarms ?? 0,
      onlineDevices:           res.online_devices ?? 0,
    };
  },

  async getUsage(): Promise<UsagePoint[]> {
    const raw = await apiClient.get<{ data?: ApiUsageBucket[] } | ApiUsageBucket[]>('/fleet-admin/dashboard/usage');
    const list = Array.isArray(raw) ? raw : ((raw as { data?: ApiUsageBucket[] }).data ?? []);
    return list.map((b) => ({
      hour:  String(b.label ?? b.hour ?? ''),
      value: b.value ?? b.count ?? 0,
    }));
  },

  async getBatteryHealth(): Promise<BatteryHealthPoint[]> {
    const raw = await apiClient.get<{ data?: ApiHealthPoint[] } | ApiHealthPoint[]>(
      '/fleet-admin/dashboard/battery-health?months=6',
    );
    const list = Array.isArray(raw) ? raw : ((raw as { data?: ApiHealthPoint[] }).data ?? []);
    return list.map((p) => ({
      month:  p.label ?? p.month ?? '',
      // No reading stays no reading — null, a gap in the line — never 0 % (FA-329).
      health: readNumber(p.avg_soh, p.health, p.value) ?? null,
    }));
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Reports API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One day of `GET /fleet-admin/reports/weekly-trips`. The route and the count
 * field keep their old "trips" names, but the count is **sessions** (swaps +
 * charges): the platform has no trips (FA-333).
 */
interface ApiWeeklySessions {
  day?: string;
  label?: string;
  trips_count?: number;
  trips?: number;
  /**
   * Fixed-precision string in the fleet's currency, with `currency`/`decimals`
   * beside it — or the money object itself (FA-318).
   */
  revenue?: string | number | ApiMoneyFields | null;
  currency?: string | null;
  decimals?: number | null;
}

interface ApiMonthlyRevenue {
  month?: string;
  date?: string;
  label?: string;
  /** Fixed-precision string in the fleet's currency, or a money object (FA-318). */
  revenue?: string | number | ApiMoneyFields | null;
  currency?: string | null;
  decimals?: number | null;
  trips_count?: number;
  trips?: number;
}

interface ApiBatteryBucket {
  range?: string;
  label?: string;
  percentage?: number;
  count?: number;
  color?: string;
}

interface ApiCostItem {
  category?: string;
  label?: string;
  /** Fixed-precision string in the fleet's currency, or a money object (FA-318). */
  amount?: string | number | ApiMoneyFields | null;
  value?: string | number | ApiMoneyFields | null;
  currency?: string | null;
  decimals?: number | null;
  color?: string;
}

interface ApiTopDriver {
  driver_id?: number | string;
  user_id?: number | string;
  name?: string;
  swaps_count?: number;
  swaps?: number;
  charges_count?: number;
  charges?: number;
  activity?: number;        // real field: swaps + charges, used for ranking
}

const COST_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444'];

/**
 * A Reports amount in either shape (FA-318): a bare fixed-precision scalar with
 * the row's `currency`/`decimals` beside it, or the money object
 * `{ amount, currency, minor_units, decimals }`, as the dashboard's average
 * cost already accepts. Read as an object it used to come out as 0. The row's
 * fields only fill what the object leaves out.
 */
function readReportMoney(
  value: string | number | ApiMoneyFields | null | undefined,
  row: { currency?: string | null; decimals?: number | null },
): Money {
  return readEnvelopeMoney(value, row.currency ?? null, row.decimals ?? null);
}

/**
 * One day of weekly sessions. `revenue` is for the chart's geometry only; sum
 * and format `revenueMoney`, which is exact (FA-317).
 */
export interface WeeklySessionsDay {
  day: string;
  sessions: number;
  revenue: number;
  revenueMoney: Money;
}

export const reportsApi = {
  async getWeeklySessions(): Promise<WeeklySessionsDay[]> {
    const raw = await apiClient.get<unknown>('/fleet-admin/reports/weekly-trips');
    return extractList<ApiWeeklySessions>(raw).map((r) => {
      const revenueMoney = readReportMoney(r.revenue, r);
      return {
        day:      r.label ?? r.day ?? '',
        sessions: r.trips_count ?? r.trips ?? 0,
        revenue:  moneyToNumber(revenueMoney),
        revenueMoney,
      };
    });
  },

  async getMonthlyRevenue(): Promise<RevenuePoint[]> {
    const now      = new Date();
    const to       = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const fromDate = new Date(now.getFullYear(), now.getMonth() - 5, 1);
    const from     = `${fromDate.getFullYear()}-${String(fromDate.getMonth() + 1).padStart(2, '0')}`;
    const raw = await apiClient.get<unknown>(`/fleet-admin/reports/monthly-revenue?from=${from}&to=${to}`);
    return extractList<ApiMonthlyRevenue>(raw).map((r) => ({
      date:    r.label ?? r.month ?? r.date ?? '',
      revenue: moneyToNumber(readReportMoney(r.revenue, r)),
      // Sessions, under the backend's old "trips" name (FA-333).
      sessions: r.trips_count ?? r.trips ?? 0,
    }));
  },

  async getBatteryDistribution(): Promise<BatteryDistribution[]> {
    const raw = await apiClient.get<unknown>('/fleet-admin/reports/battery-distribution');
    return extractList<ApiBatteryBucket>(raw).map((b, i) => ({
      range:      b.label ?? b.range ?? `Range ${i + 1}`,
      percentage: b.percentage ?? b.count ?? 0,
      color:      b.color ?? COST_COLORS[i % COST_COLORS.length],
    }));
  },

  async getCostAnalysis(): Promise<CostBreakdown[]> {
    const raw = await apiClient.get<unknown>('/fleet-admin/reports/cost-analysis');
    return extractList<ApiCostItem>(raw).map((c, i) => {
      const money = readReportMoney(c.amount ?? c.value, c);
      return {
        category: c.label ?? c.category ?? `Category ${i + 1}`,
        value:    moneyToNumber(money),
        money,
        color:    c.color ?? COST_COLORS[i % COST_COLORS.length],
      };
    });
  },

  // Backend ranks by `activity` (swaps + charges); there is no per-driver revenue.
  async getTopDrivers(): Promise<
    { name: string; swaps: number; charges: number; activity: number }[]
  > {
    const raw = await apiClient.get<unknown>('/fleet-admin/reports/top-drivers?limit=10');
    return extractList<ApiTopDriver>(raw).map((d) => {
      const swaps   = d.swaps   ?? d.swaps_count   ?? 0;
      const charges = d.charges ?? d.charges_count ?? 0;
      return {
        name:     d.name ?? 'Unknown',
        swaps,
        charges,
        activity: d.activity ?? swaps + charges,
      };
    });
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Battery Swapping API
// ─────────────────────────────────────────────────────────────────────────────

interface ApiSwapActivity {
  id?: string | number;
  type?: string;           // "swap" | "alert"
  driver_name?: string | null;
  cabinet_name?: string;
  battery_change_pct?: number;
  alert_type?: string;    // "offline" | "low_battery" | "error"
  occurred_at?: string;
}

export interface SwapActivity {
  id: string;
  type: 'swap' | 'alert';
  driverName: string | null;
  cabinetName: string;
  batteryChangePct?: number;
  alertType?: string;
  occurredAt: string;
}

export const swappingApi = {
  async list(): Promise<SwappingStation[]> {
    return (await fetchAllRows<ApiCabinet>('/fleet-admin/cabinets')).map(mapCabinet);
  },

  async recentActivity(limit = 10): Promise<SwapActivity[]> {
    const raw = await apiClient.get<unknown>(
      `/fleet-admin/cabinets/recent-activity?limit=${limit}`,
    );
    return extractList<ApiSwapActivity>(raw).map((e) => ({
      id:              String(e.id ?? Math.random()),
      type:            e.type === 'alert' ? 'alert' : 'swap',
      driverName:      e.driver_name ?? null,
      cabinetName:     e.cabinet_name ?? '',
      batteryChangePct: e.battery_change_pct,
      alertType:       e.alert_type,
      occurredAt:      e.occurred_at ?? new Date().toISOString(),
    }));
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Fast Charging API
// ─────────────────────────────────────────────────────────────────────────────

export const fastChargingApi = {
  async list(): Promise<FastChargingCabinet[]> {
    return (await fetchAllRows<ApiPile>('/fleet-admin/piles')).map(mapPile);
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Wallet API
// ─────────────────────────────────────────────────────────────────────────────

/** Rows per request when the caller doesn't say. Matches the table's page size. */
const DEFAULT_PER_PAGE = 15;
/** Rows per request when walking the paginator — fewer round trips. */
const MAX_PER_PAGE = 100;
/**
 * Hard stop when walking the paginator: 50 × 100 = 5 000 rows.
 *
 * A backstop, not a business rule. Hitting it is reported to the caller and
 * logged, never swallowed — an export that quietly stops at the cap reads as
 * "this is the whole ledger" when it isn't.
 */
const MAX_TRANSACTION_PAGES = 50;

/** Pagination state of one response. */
export interface PageMeta {
  currentPage: number;
  lastPage: number;
  perPage: number;
  /** Rows matching the filters across all pages. */
  total: number;
}

/**
 * Every `type` the transactions endpoint honours — its whole table, nothing else.
 *
 * The sub-kinds are resolved server-side: `battery_swap` and `fast_charge` are
 * complete filters over the debits that reference a swap or a charging session,
 * and `top_up` over the credits. `credit` / `debit` are the raw column values.
 *
 * A value outside this table is a **422 naming the parameter** — it used to be
 * ignored, which returned the entire unfiltered ledger under a filter label. So
 * nothing else may ever be sent: {@link walletQueryString} refuses it before it
 * reaches the wire.
 */
export const WALLET_TRANSACTION_TYPES = [
  'top_up', 'battery_swap', 'fast_charge', 'refund', 'credit', 'debit',
] as const;

export type WalletTransactionTypeParam = typeof WALLET_TRANSACTION_TYPES[number];

/**
 * Filters `GET /fleet-admin/wallet/transactions` accepts.
 *
 * `from`, `to`, `driver_id`, `type`, `status` and `per_page` are the documented
 * set; `page` is the Laravel paginator's own cursor. `type` takes the backend's
 * vocabulary — see {@link WALLET_TRANSACTION_TYPES}.
 */
export interface WalletTransactionQuery {
  from?: string;
  to?: string;
  driverId?: string;
  type?: WalletTransactionTypeParam;
  status?: string;
  perPage?: number;
  page?: number;
}

function walletQueryString(params: WalletTransactionQuery): string {
  const qs = new URLSearchParams();
  if (params.from)     qs.set('from',      params.from);
  if (params.to)       qs.set('to',        params.to);
  if (params.driverId) qs.set('driver_id', params.driverId);
  if (params.type) {
    // The compiler already narrows `type` to the table; this catches a value
    // arriving from untyped code. Dropping it instead would ask for a filtered
    // ledger and silently render the whole one.
    if (!(WALLET_TRANSACTION_TYPES as readonly string[]).includes(params.type)) {
      throw new Error(
        `[Wallet] Refusing to send type=${params.type}: the endpoint honours only ` +
        `${WALLET_TRANSACTION_TYPES.join(', ')} and rejects anything else with a 422.`,
      );
    }
    qs.set('type', params.type);
  }
  if (params.status && params.status !== 'all') qs.set('status', params.status);
  // `per_page` is hard-capped at 100 server-side. Asking for more would be
  // silently reduced, and every page-count derived from it would be wrong.
  qs.set('per_page', String(Math.min(params.perPage ?? DEFAULT_PER_PAGE, MAX_PER_PAGE)));
  if (params.page && params.page > 1) qs.set('page', String(params.page));
  return qs.toString();
}

/** Query parameters this endpoint validates, in the order we report them. */
const WALLET_QUERY_PARAMS = ['type', 'status', 'from', 'to', 'driver_id', 'per_page', 'page'] as const;

/**
 * The `422` a rejected filter comes back as, or **null** for any other failure.
 *
 * A filter the endpoint cannot honour is refused by name rather than ignored, so
 * this is an operator-visible fact — the table is empty *because the filter was
 * rejected*, not because the fleet has no such activity. Silence here would put
 * those two states on screen identically.
 */
export function walletFilterErrorFrom(
  err: unknown,
): { param: string | null; message: string } | null {
  if (!(err instanceof ApiError) || err.status !== 422) return null;

  for (const param of WALLET_QUERY_PARAMS) {
    const messages = err.errors?.[param];
    if (messages?.length) return { param, message: messages[0] };
  }
  // A 422 on a read-only listing is a rejected parameter even when the body does
  // not break it out per field.
  return { param: null, message: err.message };
}

/**
 * Pagination state, from the one place this endpoint puts it.
 *
 * Confirmed contract: the response is **always** a wrapped Laravel paginator —
 * `{ success, data: { data: [rows], current_page, last_page, per_page, total } }`.
 * The counts sit alongside the rows inside `data`; there is no `meta` envelope
 * and it is never a bare array, so nothing else is looked at. `data.total` and
 * `data.last_page` are what the table pages against.
 */
function extractPageMeta(raw: unknown, rowCount: number, perPage: number): PageMeta {
  const envelope = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const page = (envelope['data'] && typeof envelope['data'] === 'object' && !Array.isArray(envelope['data']))
    ? envelope['data'] as Record<string, unknown>
    : undefined;

  if (!page || !('current_page' in page)) {
    logger.warn(
      '[Wallet] The transactions response is not the documented paginator ' +
      '({ data: { data: [...], current_page, last_page, per_page, total } }); ' +
      'treating what arrived as a single complete page.',
    );
    return { currentPage: 1, lastPage: 1, perPage, total: rowCount };
  }

  const readInt = (v: unknown, fallback: number): number => {
    const n = num(v);
    return n !== undefined && n > 0 ? Math.floor(n) : fallback;
  };
  return {
    currentPage: readInt(page['current_page'], 1),
    lastPage:    readInt(page['last_page'], 1),
    perPage:     readInt(page['per_page'], perPage),
    total:       readInt(page['total'], rowCount),
  };
}

/**
 * Our UI category in the backend's own `type` vocabulary.
 *
 * Every category is an exact server-side filter: the sub-kinds are resolved
 * where the `reference_type` lives, so `battery_swap` matches every swap debit
 * across the whole set rather than the ones that happened to land on the page
 * we fetched. There is no local refinement pass any more.
 */
export function apiTransactionType(
  uiType: TransactionType | 'all',
): WalletTransactionTypeParam | undefined {
  switch (uiType) {
    case 'top_up':       return 'top_up';
    case 'refund':       return 'refund';
    case 'fast_charge':  return 'fast_charge';
    case 'battery_swap': return 'battery_swap';
    case 'all':
    default:             return undefined;
  }
}

/**
 * A stats amount in any shape the backend has used: a bare number, a decimal
 * string ("120.500"), or the currency-aware block that "every money field ships
 * as" (dashboard-country-currency-answers-updated §12). `null` is how a total
 * that can't be summed comes back.
 */
type ApiStatsAmount = number | string | ApiMoneyFields | null;

/**
 * A stats amount as a number, or **null** when it is absent or in a shape we
 * can't read.
 *
 * These used to go to the page untouched. A money object then reached
 * `formatMoney` as "[object Object]" and rendered as 0 with no error, which
 * reads as "this fleet spent nothing". An unreadable amount now renders "—".
 */
function statsAmount(value: ApiStatsAmount | undefined): number | null {
  if (value == null || value === '') return null;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? moneyToNumber(readMoney({ amount: value })) : null;
  }
  if (typeof value === 'string') {
    return /^[+-]?\d+(?:\.\d+)?$/.test(value.trim()) ? moneyToNumber(readMoney({ amount: value.trim() })) : null;
  }
  if (typeof value === 'object' && !Array.isArray(value)
      && (value.amount != null || value.balance != null || value.minor_units != null)) {
    return moneyToNumber(readMoney(value));
  }
  logger.warn('[Wallet] Unreadable stats amount — showing "—":', value);
  return null;
}

interface ApiWalletStats {
  current_month_top_ups?: ApiStatsAmount;
  total_top_ups?: ApiStatsAmount;
  current_month_spent?: ApiStatsAmount;
  total_spent?: ApiStatsAmount;
  avg_per_driver?: ApiStatsAmount;
  top_up_trend_pct?: number | string | null;
  top_up_trend?: number | string | null;
  budget_used_pct?: number | string | null;
  budget_used_percent?: number | string | null;
  /** Sent, but not read: it disagreed with the drivers list (FAQ-9). */
  active_drivers_count?: number;
}

/** A percentage as a finite number, from a number or a numeric string; else null. */
function optionalPercent(value: unknown): number | null {
  const n = typeof value === 'string' && /^\s*[+-]?\d+(?:\.\d+)?\s*$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

// ── Top-up options (minimum + suggested chips) ───────────────────────────────

/** `GET /fleet-admin/wallet/topup-options` as the backend serialises it. */
interface ApiTopUpOptions {
  currency?:         string | null;
  decimals?:         number | null;
  balance?:          ApiMoneyFields | string | number | null;
  min_topup?:        ApiMoneyFields | string | number | null;
  min_topup_reason?: string | null;
  /** A fixed-precision string, or `null` for no maximum. Absent on an older backend. */
  max_topup?:        ApiMoneyFields | string | number | null;
  suggested_amounts?: Array<ApiMoneyFields | string | number> | null;
  service_prices?:   unknown;
}

/**
 * Read one amount out of the options envelope.
 *
 * Each field may arrive either as a full money object or as a bare
 * fixed-precision string alongside the envelope's own `currency`/`decimals`.
 * The envelope only ever fills gaps — a nested object that states its own
 * currency wins, exactly as {@link readMoney} treats `decimals`.
 */
function readEnvelopeMoney(
  value: ApiMoneyFields | string | number | null | undefined,
  currency: string | null,
  decimals: number | null,
): Money {
  if (value !== null && typeof value === 'object') {
    return readMoney({
      ...value,
      currency: value.currency ?? currency,
      decimals: value.decimals ?? decimals,
    });
  }
  return readMoney({ amount: value ?? null, currency, decimals });
}

function readMinTopUpReason(raw: unknown): MinTopUpReason | null {
  return raw === 'below_service_price' || raw === 'absolute_floor' ? raw : null;
}

/**
 * A top-up maximum (`max_topup`, or `meta.max` on a refusal), or **null** for
 * "no maximum": `null`, absent (an older backend) or empty. A maximum that is
 * not above zero is read the same way, with a warning: it would refuse every
 * amount, which no configuration can mean, and the backend still applies
 * whatever limit it really has.
 */
function readMaxTopUp(
  value: ApiMoneyFields | string | number | null | undefined,
  currency: string | null,
  decimals: number | null,
): Money | null {
  if (value === null || value === undefined || value === '') return null;
  const money = readEnvelopeMoney(value, currency, decimals);
  if (money.minorUnits > 0) return money;
  logger.warn('[Wallet] Ignoring a top-up maximum that is not above zero:', value);
  return null;
}

/**
 * `service_prices` in either shape the backend might send: a keyed map
 * (`{ battery_swap: "1.500" }`) or a list of records. Unknown keys survive —
 * the modal falls back to the backend's own label for anything it cannot name.
 */
function mapServicePrices(raw: unknown, currency: string | null, decimals: number | null): ServicePrice[] {
  if (!raw || typeof raw !== 'object') return [];

  const entries: Array<[string, unknown]> = Array.isArray(raw)
    ? raw.map((item, i) => {
        const rec = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
        const key = rec.key ?? rec.service ?? rec.type ?? rec.name ?? i;
        return [String(key), item];
      })
    : Object.entries(raw as Record<string, unknown>);

  return entries.map(([key, value]) => {
    const rec = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const label = typeof rec.label === 'string' ? rec.label : undefined;
    // A list entry holds its amount under `price`/`amount`; a map entry *is* the amount.
    const amount = (rec.price ?? value) as ApiMoneyFields | string | number | null;
    return { key, label, price: readEnvelopeMoney(amount, currency, decimals) };
  });
}

/**
 * The `422 topup_below_minimum` a top-up is rejected with, or **null** for any
 * other failure.
 *
 * The backend states the current minimum in `meta.min_topup`, so this belongs on
 * the amount field with that number — never on a generic error banner, and never
 * with the stale minimum the form happened to be holding.
 */
export function topUpBelowMinimumFrom(
  err: unknown,
): { minTopUp: Money | null; reason: MinTopUpReason | null; message: string } | null {
  if (!(err instanceof ApiError) || err.status !== 422) return null;
  if (err.code !== 'topup_below_minimum') return null;

  const meta     = err.meta ?? {};
  const currency = typeof meta.currency === 'string' ? meta.currency : null;
  const decimals = typeof meta.decimals === 'number' ? meta.decimals : null;
  const raw      = meta.min_topup as ApiMoneyFields | string | number | null | undefined;

  return {
    minTopUp: raw != null ? readEnvelopeMoney(raw, currency, decimals) : null,
    reason:   readMinTopUpReason(meta.min_topup_reason),
    message:  err.message,
  };
}

/**
 * The `422 amount_above_max` a top-up is refused with — from `initiate` and
 * from `charge-saved` alike — or **null** for any other failure.
 *
 * `meta` is `{ limit: "topup_max", max, currency, decimals }`. Like the
 * minimum, the limit the backend just quoted belongs on the amount field;
 * `maxTopUp` is null when it quoted none.
 */
export function topUpAboveMaximumFrom(err: unknown): { maxTopUp: Money | null } | null {
  if (!(err instanceof ApiError) || err.status !== 422) return null;
  if (err.code !== 'amount_above_max') return null;

  const meta     = err.meta ?? {};
  const currency = typeof meta.currency === 'string' ? meta.currency : null;
  const decimals = typeof meta.decimals === 'number' ? meta.decimals : null;
  const raw      = meta.max as ApiMoneyFields | string | number | null | undefined;

  return { maxTopUp: readMaxTopUp(raw, currency, decimals) };
}

// ── Cancelling a pending top-up ──────────────────────────────────────────────

/**
 * Why `POST /fleet-admin/wallet/top-up/{transaction}/cancel` did not cancel:
 *
 * - `not_pending` (`409 topup_not_pending`): it has already ended. `status` is
 *   what it is now (`meta.status`), or null when the backend did not say. The
 *   row on screen is out of date: fetch it again.
 * - `not_found` (`404 topup_not_found`): it is not this admin's to cancel.
 * - `unavailable`: the route itself is missing (a 404 with no such code, or a
 *   405) — a backend that does not have the endpoint yet.
 *
 * **Null** for anything else, which the caller shows like any failed request.
 */
export type CancelTopUpRefusal =
  | { kind: 'not_pending'; status: Pick<WalletTransaction, 'status' | 'rawStatus'> | null }
  | { kind: 'not_found' }
  | { kind: 'unavailable' };

export function cancelTopUpRefusalFrom(err: unknown): CancelTopUpRefusal | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 409 && err.code === 'topup_not_pending') {
    const now = err.meta?.status;
    return { kind: 'not_pending', status: typeof now === 'string' && now ? toTransactionStatus(now) : null };
  }
  if (err.status === 404 && err.code === 'topup_not_found') return { kind: 'not_found' };
  if (err.status === 404 || err.status === 405) return { kind: 'unavailable' };
  return null;
}

// ── HyperPay (Jordan) ────────────────────────────────────────────────────────

// ── Top-up amounts on the wire (FA-404) ──────────────────────────────────────

/**
 * How `initiate` and `charge-saved` receive the amount. This is the one switch.
 *
 * - `'number'` (today): a JSON number, e.g. `7.5` — what the backend is known
 *   to accept. It is computed from integer minor units, so it is the exact
 *   decimal the admin typed, but a float-parsing backend could still mis-read
 *   a third JOD decimal.
 * - `'string'`: a fixed-precision decimal string at the form's precision
 *   (`"10.00"` SAR, `"7.500"` JOD), built digit by digit from minor units.
 *
 * Switch to `'string'` only once the backend confirms both endpoints accept it
 * (question C3), and Ahmed says so. For Jordan, also confirm that `"7.500"`
 * (three digits, but a two-decimal value) is not refused as `amount_precision`.
 */
export const TOP_UP_AMOUNT_WIRE_FORMAT: 'number' | 'string' = 'number';

/** A top-up amount, exactly: integer minor units at `decimals`. */
export interface TopUpAmount {
  minorUnits: number;
  decimals:   number;
}

/** The `amount` field as sent, per {@link TOP_UP_AMOUNT_WIRE_FORMAT}. */
export function topUpAmountForWire(
  amount: TopUpAmount,
  format: 'number' | 'string' = TOP_UP_AMOUNT_WIRE_FORMAT,
): number | string {
  return format === 'string'
    ? fromMinorUnits(amount.minorUnits, amount.decimals)
    : amount.minorUnits / 10 ** amount.decimals;
}

/**
 * `initiate` answered, but not with a payment this dashboard can start: a field
 * the gateway form needs is missing or unusable (FA-112). Thrown before any
 * gateway form opens, so **nothing has been charged**. `detail` names the
 * fields, for the log; the UI says it in its own words.
 */
export class PaymentSetupError extends Error {
  constructor(public readonly detail: string) {
    super(detail);
    this.name = 'PaymentSetupError';
  }
}

/** A positive whole number of minor units, as a number or a digit string, else null. */
function positiveMinorUnits(raw: unknown): number | null {
  const value = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : raw;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Non-empty text from a string or a number, else ''. */
function requiredText(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return typeof raw === 'string' ? raw.trim() : '';
}

/** What `initiateTopUp` hands the Moyasar form (Saudi Arabia). */
export interface MoyasarPaymentData {
  amount:         number;              // already in halalas
  currency:       string;
  description:    string;
  publishableKey: string;
  callbackUrl:    string;
  metadata:       Record<string, string>;
}

/**
 * The two answers `initiate` can give. The backend picks the gateway from the
 * driver's wallet country; the client never chooses it.
 */
export type InitiatedTopUp =
  | { gateway: 'moyasar'; walletTransactionUuid: string; paymentData: MoyasarPaymentData }
  | HyperPayCheckout;

/** `initiate` for a Jordanian driver, as the backend serialises it. */
interface ApiHyperPayCheckout {
  gateway?:                 string | null;
  transaction_id?:          number | string | null;
  wallet_transaction_uuid?: string | null;
  checkout_id?:             string | number | null;
  integrity?:               string | null;
  widget_script_url?:       string | null;
  brands?:                  unknown;
  mode?:                    string | null;
  tokenization_enabled?:    boolean | null;
  card_choice?:             string | null;
  shopper_result_url?:      string | null;
  amount?:                  ApiMoneyFields | string | number | null;
  currency?:                string | null;
  decimals?:                number | null;
  expires_at?:              string | null;
}

/**
 * The URL exactly as sent (trimmed) if it is an absolute https URL, else ''.
 * It is only checked, never rebuilt: the backend picks the HyperPay host (test
 * or live), so the widget script must load from the very string it returned.
 * `allowLocalHttp` also lets `http://localhost` through — for the return URL of
 * a local backend, never for the widget script.
 */
function httpsUrl(raw: unknown, allowLocalHttp = false): string {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const text = raw.trim();
  try {
    const url = new URL(text);
    if (url.protocol === 'https:') return text;
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    return allowLocalHttp && local && url.protocol === 'http:' ? text : '';
  } catch {
    return '';
  }
}

/** Brand codes for `data-brands`. Anything that isn't a bare code is dropped. */
function readBrands(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  const brands = list
    .filter((b): b is string => typeof b === 'string')
    .map((b) => b.trim().toUpperCase())
    .filter((b) => /^[A-Z0-9_]+$/.test(b));
  // The two brands HyperPay enabled on our entity.
  return brands.length > 0 ? brands : ['VISA', 'MASTER'];
}

/** `card_choice` as sent, or null for anything that is not one of the two values. */
function readCardChoice(raw: unknown): CardChoice | null {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return value === 'new' || value === 'saved' ? value : null;
}

/**
 * `requestedChoice` is what the modal asked for. The response's own
 * `card_choice` is the authority; the request only stands in if it is absent.
 */
function mapHyperPayCheckout(raw: ApiHyperPayCheckout, requestedChoice: CardChoice = 'new'): HyperPayCheckout {
  const checkoutId      = raw.checkout_id != null ? String(raw.checkout_id).trim() : '';
  const integrity       = typeof raw.integrity === 'string' ? raw.integrity.trim() : '';
  const widgetScriptUrl = httpsUrl(raw.widget_script_url);

  const amountObject = raw.amount !== null && typeof raw.amount === 'object' ? raw.amount : null;
  const currency     = raw.currency ?? amountObject?.currency ?? null;
  const decimals     = typeof raw.decimals === 'number' ? raw.decimals : amountObject?.decimals ?? null;
  const money        = raw.amount != null ? readEnvelopeMoney(raw.amount, currency, decimals) : null;

  // Without any one of these the widget either cannot load or would charge an
  // amount we cannot state, so no payment starts.
  const missing = [
    !checkoutId      && 'checkout_id',
    !integrity       && 'integrity',
    !widgetScriptUrl && 'widget_script_url (https)',
    !money           && 'amount',
    !currency        && 'currency',
  ].filter(Boolean);
  if (missing.length > 0 || !money || !currency) {
    throw new PaymentSetupError(
      `The HyperPay checkout is missing ${missing.join(', ')}. Refusing to start a payment without it.`,
    );
  }

  let shopperResultUrl = httpsUrl(raw.shopper_result_url, true);
  if (!shopperResultUrl && typeof window !== 'undefined') {
    // The same fallback the Moyasar form uses for an empty `callback_url`.
    shopperResultUrl = `${window.location.origin}/payment-callback?gateway=hyperpay`;
    logger.warn('[walletApi] initiate sent no usable shopper_result_url; returning to this origin instead.');
  }

  return {
    gateway: 'hyperpay',
    checkoutId,
    integrity,
    widgetScriptUrl,
    brands:              readBrands(raw.brands),
    mode:                typeof raw.mode === 'string' ? raw.mode.toLowerCase() : null,
    tokenizationEnabled: raw.tokenization_enabled === true,
    cardChoice:          readCardChoice(raw.card_choice) ?? requestedChoice,
    shopperResultUrl,
    amount:              money.amount,
    currency,
    decimals:            decimals ?? money.decimals,
    expiresAt:           typeof raw.expires_at === 'string' && raw.expires_at ? raw.expires_at : null,
    transactionId:       raw.transaction_id != null ? String(raw.transaction_id) : null,
    walletTransactionUuid: raw.wallet_transaction_uuid ?? null,
  };
}

/**
 * The refusals HyperPay top-ups can come back with, beyond the minimum.
 *
 * `no_saved_cards` (422): `card_choice: "saved"` with no stored card for this
 * admin — or with tokenization switched off on the backend.
 */
export type HyperPayRefusalCode =
  | 'billing_address_required'
  | 'amount_precision'
  | 'amount_whole_only_in_test'
  | 'use_widget_for_saved_cards'
  | 'no_saved_cards';

const HYPERPAY_REFUSAL_CODES: ReadonlySet<string> = new Set<HyperPayRefusalCode>([
  'billing_address_required',
  'amount_precision',
  'amount_whole_only_in_test',
  'use_widget_for_saved_cards',
  'no_saved_cards',
]);

/**
 * A HyperPay refusal (`422`/`409` with `error_code`), or **null** for anything
 * else — including every Saudi error, which keeps the old
 * `400 { success: false, message }` shape and is handled as before.
 *
 * `message` is the backend's own sentence, or null when it sent none (the
 * client's placeholder "HTTP 422" is not worth showing).
 */
export function hyperPayRefusalFrom(
  err: unknown,
): { code: HyperPayRefusalCode; message: string | null } | null {
  if (!(err instanceof ApiError) || !err.code || !HYPERPAY_REFUSAL_CODES.has(err.code)) return null;
  const message = err.message && !/^HTTP \d{3}$/.test(err.message) ? err.message : null;
  return { code: err.code as HyperPayRefusalCode, message };
}

/**
 * `409 idempotency_key_conflict`: the Idempotency-Key sent with a charge was
 * already used for another admin or another driver. The backend did not run
 * this charge, but one under that key may be in progress, so the caller says
 * "already being processed, check the ledger" — never "failed".
 */
export function isIdempotencyConflict(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409 && err.code === 'idempotency_key_conflict';
}

/** `verify` for a HyperPay checkout. Every field past `status` is optional. */
export interface HyperPayVerifyResult {
  /** Lower-cased: 'completed' | 'pending' | 'failed', or whatever else the backend sends. */
  status:            string;
  /** Fixed-precision strings, as sent. */
  amount:            string | null;
  balance:           string | null;
  currency:          string | null;
  decimals:          number | null;
  gatewayStatus:     string | null;
  resultCode:        string | null;
  resultDescription: string | null;
  cardBrand:         string | null;
  cardLast4:         string | null;
}

function optionalString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** An amount that may be a bare string/number or a money object, as a fixed-precision string. */
function amountString(
  value: ApiMoneyFields | string | number | null | undefined,
  currency: string | null,
  decimals: number | null,
): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'object') return readEnvelopeMoney(value, currency, decimals).amount;
  return String(value).trim() || null;
}

// ── Billing address (one per fleet, HyperPay only) ───────────────────────────

/** The request fields the billing form has, as the backend may name them in `errors`. */
export type BillingAddressField = 'street' | 'city' | 'state' | 'postcode';

const BILLING_FIELD_BY_KEY: Record<string, BillingAddressField> = {
  street: 'street', street1: 'street', 'billing.street1': 'street',
  city: 'city', 'billing.city': 'city',
  state: 'state', governorate: 'state', 'billing.state': 'state',
  postcode: 'postcode', 'billing.postcode': 'postcode',
};

/** Laravel's per-field messages for a rejected billing address, or null. */
export function billingAddressErrorsFrom(err: unknown): Partial<Record<BillingAddressField, string>> | null {
  if (!(err instanceof ApiError) || err.status !== 422 || !err.errors) return null;
  const out: Partial<Record<BillingAddressField, string>> = {};
  for (const [key, messages] of Object.entries(err.errors)) {
    const field = BILLING_FIELD_BY_KEY[key];
    if (field && messages?.length) out[field] = messages[0];
  }
  return Object.keys(out).length > 0 ? out : null;
}

function mapBillingAddress(raw: unknown): BillingAddress | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const address: BillingAddress = {
    street:   text(r.street ?? r.street1),
    city:     text(r.city),
    state:    text(r.state ?? r.governorate),
    postcode: text(r.postcode),
    country:  text(r.country) || undefined,
  };
  // An all-empty record is "no address yet", not an address.
  return address.street || address.city || address.state || address.postcode ? address : null;
}

/** The address out of `{ data: {...} }`, `{ data: { billing_address } }`, `{ data: null }` or a bare object. */
function unwrapBillingAddress(raw: unknown): BillingAddress | null {
  if (!raw || typeof raw !== 'object') return null;
  const body  = raw as Record<string, unknown>;
  const inner = 'data' in body ? body.data : body;
  if (!inner || typeof inner !== 'object') return null;
  const nested = (inner as Record<string, unknown>).billing_address;
  return mapBillingAddress(nested !== undefined ? nested : inner);
}

export const walletApi = {
  async getStats(): Promise<WalletStats> {
    const raw = await apiClient.get<{ data?: ApiWalletStats } & ApiWalletStats>('/fleet-admin/wallet/stats');
    // Backend wraps stats in { data: { ... } } — unwrap if present
    const s: ApiWalletStats = (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data))
      ? raw.data
      : raw;
    return {
      totalTopUps:        statsAmount(s.current_month_top_ups ?? s.total_top_ups),
      totalSpent:         statsAmount(s.current_month_spent   ?? s.total_spent),
      avgPerDriver:       statsAmount(s.avg_per_driver),
      // Absent is absent, not 0 (FA-417): "+0%" and "0% of budget" were both
      // claims the backend never made.
      topUpTrend:         optionalPercent(s.top_up_trend_pct ?? s.top_up_trend),
      budgetUsedPercent:  optionalPercent(s.budget_used_pct ?? s.budget_used_percent),
    };
  },

  /**
   * One page of transactions, with the paginator's own totals.
   *
   * Rows come from `data.data` — the confirmed contract, and the only place they
   * are. Every filter this takes is honoured server-side, so the page on screen
   * is a true window onto the filtered set rather than a filtered window onto
   * one page.
   */
  async getTransactions(
    params: WalletTransactionQuery = {},
  ): Promise<{ rows: WalletTransaction[]; page: PageMeta }> {
    const raw = await apiClient.get<unknown>(
      `/fleet-admin/wallet/transactions?${walletQueryString(params)}`,
    );
    const envelope = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const inner = (envelope['data'] ?? {}) as Record<string, unknown>;
    const rows = (Array.isArray(inner['data']) ? inner['data'] as ApiTransaction[] : [])
      .map(mapTransaction);
    return { rows, page: extractPageMeta(raw, rows.length, params.perPage ?? DEFAULT_PER_PAGE) };
  },

  /**
   * Every transaction matching `params`, by walking the paginator.
   *
   * For the CSV export, which is the ledger rather than the page on screen.
   * `truncated` is true when the page cap was reached — the caller must surface
   * that rather than present a short export as the whole ledger.
   */
  async getAllTransactions(
    params: WalletTransactionQuery = {},
    maxPages = MAX_TRANSACTION_PAGES,
  ): Promise<{ rows: WalletTransaction[]; truncated: boolean }> {
    const perPage = params.perPage ?? MAX_PER_PAGE;
    const rows: WalletTransaction[] = [];

    let page = 1;
    let lastPage = 1;
    do {
      const res = await walletApi.getTransactions({ ...params, perPage, page });
      rows.push(...res.rows);
      lastPage = res.page.lastPage;
      // A backend that ignores `page` would hand back page 1 forever; stopping on
      // an empty response keeps that from spinning.
      if (res.rows.length === 0) break;
      page += 1;
    } while (page <= lastPage && page <= maxPages);

    const truncated = lastPage > maxPages;
    if (truncated) {
      logger.warn(
        `[Wallet] Stopped after ${maxPages} pages of ${lastPage}; ` +
        'the result is incomplete. Narrow the date range.',
      );
    }
    return { rows, truncated };
  },

  async getBalance(driverId: string): Promise<number> {
    const res = await apiClient.get<{ data?: ApiMoneyFields } & ApiMoneyFields>(
      `/fleet-admin/wallet/balance/${driverId}`,
    );
    // Backend wraps response:
    // { success, data: { driver_id, name, balance, currency, minor_units, decimals } }
    const inner = (res.data && typeof res.data === 'object') ? res.data : res;
    return moneyToNumber(readMoney(inner));
  },

  /**
   * Everything the top-up form needs for one driver: the minimum, why it is what
   * it is, and the quick-amount chips.
   *
   * `suggested_amounts` is passed through untouched. The backend has already
   * removed the chips below the minimum and prepended the minimum itself, so
   * filtering or re-sorting here would only produce a set the server disagrees
   * with — and in a three-decimal currency that disagreement is invisible until
   * a payment is rejected.
   */
  async getTopUpOptions(driverId: string): Promise<TopUpOptions> {
    const res = await apiClient.get<{ data?: ApiTopUpOptions } & ApiTopUpOptions>(
      `/fleet-admin/wallet/topup-options?driver_id=${encodeURIComponent(driverId)}`,
    );
    const d: ApiTopUpOptions = (res.data && typeof res.data === 'object') ? res.data : res;

    const currency = d.currency ?? null;
    const decimals = typeof d.decimals === 'number' ? d.decimals : null;

    return {
      currency,
      decimals,
      balance:        readEnvelopeMoney(d.balance,   currency, decimals),
      minTopUp:       readEnvelopeMoney(d.min_topup, currency, decimals),
      minTopUpReason: readMinTopUpReason(d.min_topup_reason),
      maxTopUp:       readMaxTopUp(d.max_topup, currency, decimals),
      suggestedAmounts: (Array.isArray(d.suggested_amounts) ? d.suggested_amounts : [])
        .map((a) => readEnvelopeMoney(a, currency, decimals)),
      servicePrices:  mapServicePrices(d.service_prices, currency, decimals),
    };
  },

  /**
   * Step 1 — Call BEFORE showing any payment form.
   *
   * Saudi drivers (Moyasar): the backend provisions the pending wallet
   * transaction and returns everything Moyasar.init() needs, including the
   * metadata object that links the payment back to the wallet transaction.
   * Do NOT build your own metadata.
   *
   * Jordanian drivers (HyperPay): the backend answers with a COPYandPAY
   * checkout instead — see {@link HyperPayCheckout}. Refusals come back as
   * `422`/`409` with an `error_code`; read them with {@link hyperPayRefusalFrom}.
   *
   * `cardChoice` is sent for Jordanian top-ups only; without it the request is
   * the Saudi one, unchanged. `save_card` goes with every request except a
   * `"saved"` one, where the backend ignores it.
   */
  async initiateTopUp(params: {
    driverId:  string;
    amount:    TopUpAmount;
    saveCard?: boolean;   // ask the backend/gateway to tokenize this card for reuse
    cardChoice?: CardChoice;
  }): Promise<InitiatedTopUp> {
    const body: Record<string, unknown> = {
      driver_id: Number(params.driverId),
      amount:    topUpAmountForWire(params.amount),
    };
    if (params.cardChoice) body.card_choice = params.cardChoice;
    if (params.cardChoice !== 'saved') body.save_card = params.saveCard ?? false;

    const res = await apiClient.post<{
      success?: boolean;
      message?: string;
      data?: {
        wallet_transaction_uuid?: string;
        payment_data?: {
          amount?:          number | string;
          currency?:        string;
          description?:     string;
          publishable_key?: string;
          callback_url?:    string | null;
          metadata?:        Record<string, string>;
        };
      } & ApiHyperPayCheckout;
    } & ApiHyperPayCheckout>('/fleet-admin/wallet/top-up/initiate', body, { timeoutMs: PAYMENT_TIMEOUT_MS });

    if (res.success === false) throw new DeclinedError(res.message, 'Top-up initiation failed');

    // The gateway may sit inside `data` or beside it. A response without one is
    // the Saudi response as it always was.
    const rawGateway = res.data?.gateway ?? res.gateway;
    const gateway    = typeof rawGateway === 'string' ? rawGateway.trim().toLowerCase() : '';
    if (gateway === 'hyperpay') {
      return mapHyperPayCheckout(res.data?.checkout_id != null ? res.data : res, params.cardChoice);
    }
    if (gateway && gateway !== 'moyasar') {
      throw new PaymentSetupError(
        `Top-up initiation returned a gateway this dashboard cannot pay with ("${gateway}"). ` +
        'Refusing to start a payment.',
      );
    }

    const d  = res.data ?? {};
    const pd = d.payment_data ?? {};

    // A payment must never proceed on a guessed currency. Defaulting to SAR here
    // would hand the gateway "SAR" for a JOD charge — an actual mischarge, not a
    // rendering bug — so fail before any payment is attempted.
    //
    // Likewise the amount, the publishable key and the wallet transaction the
    // payment settles (FA-112): a missing amount used to become 0, the others
    // '', and the Moyasar form was opened on them anyway.
    const amount     = positiveMinorUnits(pd.amount);
    const currency   = requiredText(pd.currency);
    const key        = requiredText(pd.publishable_key);
    const walletUuid = requiredText(d.wallet_transaction_uuid);
    const missing = [
      !currency   && 'data.payment_data.currency',
      amount == null && 'data.payment_data.amount (positive minor units)',
      !key        && 'data.payment_data.publishable_key',
      !walletUuid && 'data.wallet_transaction_uuid',
    ].filter(Boolean);
    if (missing.length > 0 || amount == null) {
      throw new PaymentSetupError(
        `Top-up initiation returned no usable ${missing.join(', ')}. ` +
        'Refusing to start a payment without it.',
      );
    }

    return {
      gateway: 'moyasar',
      walletTransactionUuid: walletUuid,
      paymentData: {
        amount,
        currency,
        description:    pd.description    ?? 'Driver wallet top-up',
        publishableKey: key,
        callbackUrl:    pd.callback_url   ?? '',
        metadata:       (pd.metadata as Record<string, string>) ?? {},
      },
    };
  },

  /**
   * Step 2 — Verify payment after Moyasar 3DS redirect.
   *
   * `status` is lower-cased, or **null** when the answer carries none — which
   * is not a failure (FA-402): the caller shows "pending, check the ledger".
   * `success: false` throws, like the HyperPay verify.
   */
  async verifyTopUp(paymentId: string): Promise<{
    status:   string | null;
    amount?:  number;
    balance?: number;
  }> {
    const res = await apiClient.post<{
      success?: boolean;
      message?: string;
      data?: { status?: string; amount?: number; balance?: number };
    }>('/fleet-admin/wallet/top-up/verify', { payment_id: paymentId }, { timeoutMs: PAYMENT_TIMEOUT_MS });

    if (res.success === false) throw new DeclinedError(res.message, 'Payment verification failed');

    return {
      status:  optionalString(res.data?.status)?.toLowerCase() ?? null,
      amount:  res.data?.amount,
      balance: res.data?.balance,
    };
  },

  /**
   * Step 2 for HyperPay — on the callback page, once per checkout.
   *
   * Sends only the checkout id; the backend builds HyperPay's status URL itself
   * and calls it at most once, so a repeat call returns the stored result.
   */
  async verifyHyperPayTopUp(checkoutId: string): Promise<HyperPayVerifyResult> {
    const res = await apiClient.post<{
      success?: boolean;
      message?: string;
      data?: Record<string, unknown>;
    } & Record<string, unknown>>('/fleet-admin/wallet/top-up/verify', {
      gateway:     'hyperpay',
      checkout_id: checkoutId,
    }, { timeoutMs: PAYMENT_TIMEOUT_MS });

    if (res.success === false) throw new DeclinedError(res.message, 'Payment verification failed');

    const d = (res.data && typeof res.data === 'object' && !Array.isArray(res.data))
      ? res.data
      : res as Record<string, unknown>;
    const currency = optionalString(d.currency);
    const decimals = typeof d.decimals === 'number' ? d.decimals : null;

    return {
      status:            (optionalString(d.status) ?? 'pending').toLowerCase(),
      amount:            amountString(d.amount as ApiMoneyFields | string | number | null, currency, decimals),
      balance:           amountString(d.balance as ApiMoneyFields | string | number | null, currency, decimals),
      currency,
      decimals,
      gatewayStatus:     optionalString(d.gateway_status),
      resultCode:        optionalString(d.result_code),
      resultDescription: optionalString(d.result_description),
      cardBrand:         optionalString(d.card_brand),
      cardLast4:         optionalString(d.card_last4),
    };
  },

  // ── Saved cards ────────────────────────────────────────────────────────────
  //
  // Saudi cards are Moyasar tokens, charged server-side through `charge-saved`.
  // Jordanian cards are HyperPay registrations, owned by the admin who saved
  // them; they are only ever used inside the HyperPay widget (CVV re-entered),
  // never through `charge-saved`. The raw card number never reaches us.

  /**
   * Cards this admin can see, both gateways. Throws on failure — the payment
   * settings list needs to tell "no cards" from "could not load".
   * Endpoint: GET /fleet-admin/wallet/saved-cards
   */
  async listSavedCards(): Promise<SavedCard[]> {
    const raw = await apiClient.get<unknown>('/fleet-admin/wallet/saved-cards');
    return extractList<{
      id?:           number | string;
      brand?:        string;
      company?:      string;
      last_four?:    string;
      last4?:        string;
      name?:         string;
      exp_month?:    number | string;
      exp_year?:     number | string;
      expiry_month?: number | string;
      expiry_year?:  number | string;
      gateway?:      string;
    }>(raw).map((c) => {
      // Moyasar sends `last_four`/`exp_*`, HyperPay `last4`/`expiry_*`.
      const month = c.exp_month ?? c.expiry_month;
      const year  = c.exp_year  ?? c.expiry_year;
      return {
        id:       String(c.id ?? ''),
        brand:    (c.brand ?? c.company ?? 'card').toLowerCase(),
        last4:    String(c.last_four ?? c.last4 ?? '••••'),
        name:     c.name,
        expMonth: month != null && month !== '' ? Number(month) : undefined,
        expYear:  year  != null && year  !== '' ? Number(year)  : undefined,
        gateway:  typeof c.gateway === 'string' ? c.gateway.toLowerCase() : undefined,
      };
    }).filter((c) => c.id);
  },

  /** {@link listSavedCards}, degrading to "no saved cards" on any failure (the top-up form). */
  async getSavedCards(): Promise<SavedCard[]> {
    try {
      return await walletApi.listSavedCards();
    } catch {
      return [];
    }
  },

  /**
   * Forget a saved card. For a HyperPay card the backend also revokes the
   * registration at HyperPay. Endpoint: DELETE /fleet-admin/wallet/saved-cards/{id}
   */
  async deleteSavedCard(cardId: string): Promise<void> {
    await apiClient.delete(`/fleet-admin/wallet/saved-cards/${cardId}`);
  },

  /**
   * The fleet's billing address, or **null** when none is saved yet.
   * Jordanian fleets only. Endpoint: GET /fleet-admin/billing-address
   */
  async getBillingAddress(): Promise<BillingAddress | null> {
    try {
      return unwrapBillingAddress(await apiClient.get<unknown>('/fleet-admin/billing-address'));
    } catch (err) {
      // "Nothing saved yet" may be answered as a 404 rather than an empty body.
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },

  /**
   * Save the fleet's billing address. The country is set by the server.
   * Endpoint: PUT /fleet-admin/billing-address
   */
  async saveBillingAddress(address: Omit<BillingAddress, 'country'>): Promise<BillingAddress> {
    const body = {
      street:   address.street,
      city:     address.city,
      state:    address.state,
      postcode: address.postcode,
    };
    const res = await apiClient.put<unknown>('/fleet-admin/billing-address', body);
    if (res && typeof res === 'object' && (res as { success?: unknown }).success === false) {
      throw new DeclinedError((res as { message?: unknown }).message, 'Could not save the billing address.');
    }
    // Some endpoints answer a write with `{ success: true }` only — the address
    // we sent is then the address on file.
    return unwrapBillingAddress(res) ?? body;
  },

  /**
   * Charge a previously-saved card. Charging a token MUST happen server-side
   * (it needs the Moyasar secret key), so this hits a backend endpoint that
   * performs the charge and may return a 3DS `transactionUrl` to redirect to.
   * Endpoint: POST /fleet-admin/wallet/top-up/charge-saved
   *
   * `idempotencyKey` goes out as the `Idempotency-Key` header (FA-403): one
   * UUID per attempt, the same one again when the caller retries an attempt
   * that got no answer. `status` is lower-cased, or null when none was sent.
   */
  async chargeSavedCard(params: {
    driverId: string;
    amount:   TopUpAmount;
    cardId:   string;
    idempotencyKey: string;
  }): Promise<{
    status:          string | null;
    transactionUrl?: string;   // present when 3DS authentication is required
    paymentId?:      string;
    amount?:         number;
    balance?:        number;
  }> {
    const res = await apiClient.post<{
      success?: boolean;
      message?: string;
      data?: {
        status?:          string;
        transaction_url?: string;
        payment_id?:      string;
        amount?:          number;
        balance?:         number;
      };
    }>('/fleet-admin/wallet/top-up/charge-saved', {
      driver_id: Number(params.driverId),
      amount:    topUpAmountForWire(params.amount),
      card_id:   params.cardId,
    }, { timeoutMs: PAYMENT_TIMEOUT_MS, headers: { 'Idempotency-Key': params.idempotencyKey } });

    if (res.success === false) throw new DeclinedError(res.message, 'Could not charge the saved card.');

    const d = res.data ?? {};
    return {
      status:         optionalString(d.status)?.toLowerCase() ?? null,
      transactionUrl: d.transaction_url || undefined,
      paymentId:      d.payment_id,
      amount:         d.amount,
      balance:        d.balance,
    };
  },

  /**
   * Cancel a pending top-up this admin started.
   * Endpoint: POST /fleet-admin/wallet/top-up/{transaction}/cancel
   *
   * Resolves once the backend has cancelled it. The answer carries the top-up
   * with `status: "cancelled"`, but nothing here keeps it: a cancelled top-up
   * whose payment still confirms is credited and becomes `completed`, so the
   * caller reads the ledger again instead. Every refusal **throws** the
   * ApiError; read it with {@link cancelTopUpRefusalFrom}.
   */
  async cancelTopUp(transactionId: string): Promise<void> {
    const res = await apiClient.post<{ success?: boolean; message?: string } | undefined>(
      `/fleet-admin/wallet/top-up/${encodeURIComponent(transactionId)}/cancel`,
    );
    if (res?.success === false) throw new DeclinedError(res.message, 'Could not cancel the top-up.');
  },

  // There is deliberately no direct credit. Every top-up is paid through a
  // gateway (initiate → card → verify, or charge-saved); the old unpaid
  // `POST /fleet-admin/wallet/top-up` is gone from the backend too (FA-408).
};

// ─────────────────────────────────────────────────────────────────────────────
// Notifications API
// ─────────────────────────────────────────────────────────────────────────────

export const notificationsApi = {
  /**
   * The most recent notifications: one page, with the server's counts, so the
   * page can say when there are more than it shows (FA-306).
   */
  async list(perPage = 50): Promise<ListPage<Notification>> {
    const path = '/fleet-admin/notifications';
    const raw = await apiClient.get<unknown>(`${path}?status=all&per_page=${perPage}`);
    const page = readListPage<ApiNotification>(raw, { page: 1, perPage }, path);
    return { ...page, rows: page.rows.map(mapNotification) };
  },

  async getUnreadCount(): Promise<number> {
    const res = await apiClient.get<{
      unread_count?: number;
      count?: number;
      data?: { unread_count?: number; count?: number };
    }>('/fleet-admin/notifications/unread-count');
    const inner = res.data && typeof res.data === 'object' ? res.data : res;
    return inner.unread_count ?? inner.count ?? 0;
  },

  async markRead(id: string): Promise<void> {
    await apiClient.patch(`/fleet-admin/notifications/${id}/read`);
  },

  async markAllRead(): Promise<void> {
    await apiClient.post('/fleet-admin/notifications/read-all');
  },

  async remove(id: string): Promise<void> {
    await apiClient.delete(`/fleet-admin/notifications/${id}`);
  },

  async clearAll(): Promise<void> {
    await apiClient.delete('/fleet-admin/notifications');
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// IoT Devices API
//
// NOTE: field names below are mapped DEFENSIVELY (multiple fallbacks) because the
// exact backend response shape has not been confirmed yet. Once a real sample is
// available, tighten these mappers. See docs/BACKEND_GAPS.md (A2).
// ─────────────────────────────────────────────────────────────────────────────

/** Coerce a possibly-string number into a real number, or undefined. */
function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'string' ? parseFloat(v) : (v as number);
  return Number.isFinite(n) ? n : undefined;
}

/** An id or number as the backend may send it: a JSON number or a string. */
type RawScalar = string | number;

/** A nested motorcycle reference, in any of the shapes seen on device and alarm rows. */
interface RawMotorcycleRef {
  id?: RawScalar | null;
  plate_number?: string | null;
  plate?: string | null;
  battery_level?: RawScalar | null;
}

/**
 * An IoT device row. Every field is optional: the shape is not confirmed, so
 * each alias the mapper reads is listed with the type it is read as (FA-007:
 * this was `Record<string, any>`, which let any typo through).
 */
interface RawDevice {
  id?: RawScalar | null;
  device_id?: RawScalar | null;
  imei?: RawScalar | null;
  serial?: RawScalar | null;
  assigned_motorcycle?: RawMotorcycleRef | null;
  motorcycle?: RawMotorcycleRef | null;
  motorcycle_id?: RawScalar | null;
  plate_number?: string | null;
  latest_gps?: { gps_signal?: unknown; latitude?: unknown; longitude?: unknown; speed?: unknown } | null;
  latest_battery?: { soc?: unknown; relative_soc?: unknown } | null;
  is_online?: boolean | null;
  status?: string | null;
  connection_status?: string | null;
  battery_level?: unknown;
  battery?: unknown;
  soc?: unknown;
  gps_signal?: unknown;
  signal?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  lat?: unknown;
  lng?: unknown;
  lon?: unknown;
  speed_kmh?: unknown;
  speed?: unknown;
  last_seen_at?: string | null;
  last_seen?: string | null;
  updated_at?: string | null;
}

function mapDevice(d: RawDevice): IoTDevice {
  // Real API nests: assigned_motorcycle, latest_gps, latest_battery.
  const moto: RawMotorcycleRef = d.assigned_motorcycle ?? d.motorcycle ?? {};
  const gps: NonNullable<RawDevice['latest_gps']> = d.latest_gps ?? {};
  const battery: NonNullable<RawDevice['latest_battery']> = d.latest_battery ?? {};
  const isOnline =
    typeof d.is_online === 'boolean' ? d.is_online
    : (d.status ?? d.connection_status) === 'online';
  // Read as a pair; exactly 0 / 0 is unlocated, not a fix (FA-328).
  const position = readPosition(
    [gps.latitude, gps.longitude],
    [d.latitude ?? d.lat, d.longitude ?? d.lng ?? d.lon],
  );
  return {
    id:              String(d.id ?? d.device_id ?? d.imei ?? ''),
    deviceId:        String(d.device_id ?? d.imei ?? d.serial ?? d.id ?? ''),
    motorcycleId:    moto.id != null ? String(moto.id) : (d.motorcycle_id != null ? String(d.motorcycle_id) : undefined),
    motorcyclePlate: moto.plate_number ?? moto.plate ?? d.plate_number ?? undefined,
    status:          (isOnline ? 'online' : 'offline') as DeviceStatus,
    batteryLevel:    num(battery.soc ?? battery.relative_soc ?? d.battery_level ?? d.battery ?? d.soc ?? moto.battery_level),
    gpsSignal:       toGpsSignal(gps.gps_signal ?? d.gps_signal ?? d.signal),
    latitude:        position?.lat,
    longitude:       position?.lng,
    speedKmh:        num(gps.speed ?? d.speed_kmh ?? d.speed),
    lastSeenAt:      d.last_seen_at ?? d.last_seen ?? d.updated_at ?? undefined,
  };
}

export const iotDevicesApi = {
  /**
   * Every device of the fleet (optionally only 'online' | 'offline'). There is
   * one per vehicle, so the whole list is fetched, page by page, and the page's
   * counts and search cover all of it. It used to be the first 50 (FA-306).
   */
  async list(status?: DeviceStatus): Promise<IoTDevice[]> {
    const path = status ? `/fleet-admin/iot-devices?status=${status}` : '/fleet-admin/iot-devices';
    return (await fetchAllRows<RawDevice>(path)).map(mapDevice);
  },

  async get(id: string): Promise<IoTDevice | null> {
    try {
      const res = await apiClient.get<{ data?: RawDevice } | RawDevice>(`/fleet-admin/iot-devices/${id}`);
      const raw = (res as { data?: RawDevice }).data ?? (res as RawDevice);
      return mapDevice(raw);
    } catch {
      return null;
    }
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Alarms API  (defensive mapping — see docs/BACKEND_GAPS.md A3)
// ─────────────────────────────────────────────────────────────────────────────

/** An alarm row; every alias the mapper reads, with the type it is read as (FA-007). */
interface RawAlarm {
  id?: RawScalar | null;
  type?: string | null;
  alarm_type?: string | null;
  code?: RawScalar | null;
  title?: string | null;
  name?: string | null;
  message?: string | null;
  description?: string | null;
  details?: string | null;
  severity?: string | null;
  level?: string | null;
  priority?: string | null;
  status?: string | null;
  is_resolved?: boolean | null;
  resolved?: boolean | null;
  resolved_at?: string | null;
  iot_device?: { id?: RawScalar | null; assigned_motorcycle?: RawMotorcycleRef | null } | null;
  motorcycle?: RawMotorcycleRef | null;
  motorcycle_id?: RawScalar | null;
  device_id?: RawScalar | null;
  recorded_at?: string | null;
  created_at?: string | null;
  triggered_at?: string | null;
  timestamp?: string | null;
}

function toAlarmSeverity(s?: string | null): AlarmSeverity {
  const v = String(s ?? '').toLowerCase();
  if (v === 'critical' || v === 'high' || v === 'error' || v === 'danger') return 'critical';
  if (v === 'warning' || v === 'medium' || v === 'warn') return 'warning';
  return 'info';
}

function mapAlarm(a: RawAlarm): Alarm {
  const resolved =
    a.status === 'resolved' || a.is_resolved === true || a.resolved === true || a.resolved_at != null;
  // Real API nests the bike under iot_device.assigned_motorcycle.
  const moto: RawMotorcycleRef = a.iot_device?.assigned_motorcycle ?? a.motorcycle ?? {};
  return {
    id:           String(a.id ?? ''),
    type:         String(a.type ?? a.alarm_type ?? a.code ?? 'unknown'),
    title:        a.title ?? a.name ?? a.message ?? a.type ?? 'Alarm',
    description:  a.description ?? a.details ?? a.message ?? undefined,
    severity:     toAlarmSeverity(a.severity ?? a.level ?? a.priority),
    status:       (resolved ? 'resolved' : 'unresolved') as AlarmStatus,
    motorcycleId: moto.id != null ? String(moto.id) : (a.motorcycle_id != null ? String(a.motorcycle_id) : undefined),
    deviceId:     a.iot_device?.id != null ? String(a.iot_device.id) : (a.device_id != null ? String(a.device_id) : undefined),
    // Real API timestamp is `recorded_at`.
    createdAt:    a.recorded_at ?? a.created_at ?? a.triggered_at ?? a.timestamp ?? new Date().toISOString(),
    resolvedAt:   a.resolved_at ?? undefined,
  };
}

export const alarmsApi = {
  /**
   * One page of alarms, filtered by `status` on the server ('unresolved' |
   * 'resolved'), with the server's counts (FA-306). Alarms accumulate without
   * bound, so the page steps through them instead of fetching the first 50.
   */
  async list(
    { status, page = 1, perPage = 20 }: { status?: AlarmStatus; page?: number; perPage?: number } = {},
  ): Promise<ListPage<Alarm>> {
    const path = '/fleet-admin/alarms';
    const qs = new URLSearchParams({ per_page: String(perPage), page: String(page) });
    if (status) qs.set('status', status);
    const raw = await apiClient.get<unknown>(`${path}?${qs.toString()}`);
    const result = readListPage<RawAlarm>(raw, { page, perPage }, path);
    return { ...result, rows: result.rows.map(mapAlarm) };
  },

  /**
   * Mark an alarm resolved. Throws on failure (FA-307): the caller shows the
   * backend's reason, so the operator is not left with a button that simply
   * re-enables.
   */
  async resolve(id: string): Promise<void> {
    await apiClient.post(`/fleet-admin/alarms/${id}/resolve`);
  },
};

// ─────────────────────────────────────────────────────────────────────────────
// Sessions API — driver swap / charging activity (defensive; see BACKEND_GAPS A4)
// ─────────────────────────────────────────────────────────────────────────────

/** A swap or charging session row; every alias the mapper reads, typed (FA-007). */
interface RawSession {
  id?: RawScalar | null;
  /** The canonical reference, if the row carries one. See {@link sessionReference}. */
  reference?: unknown;
  user?: { id?: RawScalar | null; name?: string | null } | null;
  driver?: { id?: RawScalar | null; name?: string | null } | null;
  station?: { name?: string | null } | null;
  pile?: { name?: string | null } | null;
  cabinet?: { name?: string | null } | null;
  driver_id?: RawScalar | null;
  driver_name?: string | null;
  station_name?: string | null;
  cabinet_name?: string | null;
  status?: string | null;
  started_at?: string | null;
  created_at?: string | null;
  start_time?: string | null;
  completed_at?: string | null;
  ended_at?: string | null;
  end_time?: string | null;
  pricing?: { final_price?: unknown; discount_amount?: unknown } | null;
  swap_fee?: unknown;
  final_amount?: unknown;
  amount?: unknown;
  cost?: unknown;
  total?: unknown;
  price?: unknown;
}

function toSessionStatus(s?: string | null): SessionStatus {
  const v = String(s ?? '').toLowerCase();
  if (v === 'completed' || v === 'success' || v === 'done' || v === 'finished') return 'completed';
  if (v === 'cancelled' || v === 'canceled') return 'cancelled';
  if (v === 'failed' || v === 'error') return 'failed';
  return 'in_progress';
}

/**
 * `pricing.final_price` — what the session actually charged, net of any coupon —
 * as the backend's exact decimal string, or undefined when it isn't there.
 *
 * Deliberately not parsed here: the page formats it through `formatMoney`, which
 * parses digit-wise with the fleet's own decimals, so a JOD "1.250" never passes
 * through `parseFloat`. A money object is read through `readMoney` for the same
 * reason.
 */
function netSessionAmount(pricing: unknown): string | undefined {
  if (!pricing || typeof pricing !== 'object') return undefined;
  const value: unknown = (pricing as NonNullable<RawSession['pricing']>).final_price;
  if (value == null || value === '') return undefined;

  if (typeof value === 'object') {
    const money = value as ApiMoneyFields;
    return money.amount != null || money.minor_units != null ? readMoney(money).amount : undefined;
  }
  // Anything that isn't a plain decimal falls back to the legacy fields rather
  // than rendering as 0.
  const text = String(value).trim();
  return /^[+-]?\d+(?:\.\d+)?$/.test(text) ? text : undefined;
}

/** True when `pricing.discount_amount` is a positive amount — a coupon was applied. */
function hasCouponDiscount(pricing: unknown): boolean {
  if (!pricing || typeof pricing !== 'object') return false;
  const value: unknown = (pricing as NonNullable<RawSession['pricing']>).discount_amount;
  if (value == null || value === '') return false;
  if (typeof value === 'object') return readMoney(value as ApiMoneyFields).minorUnits > 0;
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  // Only the sign matters here, so the value's own precision is enough.
  return parseAmount(value, fractionDigitsOf(value)) > 0;
}

/**
 * A session's canonical reference (FAQ-8): `SWP-<swap id>` for a battery swap,
 * `CHG-<session id>` for a fast charge — the scheme of the wallet rows'
 * `reference`, and what the driver's app shows.
 *
 * The row's own `reference` wins when it has one. The backend reply that
 * defined the scheme only promises the field on wallet rows, so otherwise the
 * reference is put together here from the row's kind and id, which is all the
 * scheme is made of for a session. ⏳ If session rows gain a `reference` with
 * any other shape, it shows as sent.
 */
function sessionReference(kind: SessionKind, s: RawSession): string | undefined {
  const sent = typeof s.reference === 'string' ? s.reference.trim() : '';
  if (sent) return sent;
  const id = s.id != null ? String(s.id).trim() : '';
  return id ? `${kind === 'swap' ? 'SWP' : 'CHG'}-${id}` : undefined;
}

function mapSession(kind: SessionKind, s: RawSession): DriverSession {
  // Real API: driver is `user`; station is `station` (swaps) or `pile` (charging).
  const driver: NonNullable<RawSession['user']> = s.user ?? s.driver ?? {};
  const station: NonNullable<RawSession['station']> = s.station ?? s.pile ?? s.cabinet ?? {};
  return {
    id:          String(s.id ?? ''),
    reference:   sessionReference(kind, s),
    kind,
    driverId:    driver.id != null ? String(driver.id) : (s.driver_id != null ? String(s.driver_id) : undefined),
    driverName:  driver.name ?? s.driver_name ?? undefined,
    stationName: station.name ?? s.station_name ?? s.cabinet_name ?? undefined,
    status:      toSessionStatus(s.status),
    startedAt:   s.started_at ?? s.created_at ?? s.start_time ?? undefined,
    // Real API: `completed_at`.
    endedAt:     s.completed_at ?? s.ended_at ?? s.end_time ?? undefined,
    // Net first: managers see what was actually charged (FD-2). Without
    // `pricing`, the real API puts it in `swap_fee` (swaps) / `final_amount`
    // (charging).
    amount:      netSessionAmount(s.pricing)
      ?? num(s.swap_fee ?? s.final_amount ?? s.amount ?? s.cost ?? s.total ?? s.price),
    couponApplied: hasCouponDiscount(s.pricing),
  };
}

/**
 * The documented session filters, all applied server-side (FA-302). `from` and
 * `to` are calendar dates, `YYYY-MM-DD`. ⏳ D1.3: whether `to` is inclusive,
 * and the sort order (shown as newest first), are not confirmed.
 */
export interface SessionFilters {
  status?: SessionStatus;
  driverId?: string;
  from?: string;
  to?: string;
  page?: number;
  perPage?: number;
}

const SESSIONS_PER_PAGE = 20;

function sessionQuery(f: SessionFilters = {}): { qs: string; page: number; perPage: number } {
  const page    = Math.max(1, Math.floor(f.page ?? 1));
  const perPage = Math.min(100, Math.max(1, f.perPage ?? SESSIONS_PER_PAGE));
  const qs = new URLSearchParams({ per_page: String(perPage), page: String(page) });
  if (f.status)   qs.set('status', f.status);
  if (f.driverId) qs.set('driver_id', f.driverId);
  if (f.from)     qs.set('from', f.from);
  if (f.to)       qs.set('to', f.to);
  return { qs: qs.toString(), page, perPage };
}

async function listSessions(kind: SessionKind, filters?: SessionFilters): Promise<ListPage<DriverSession>> {
  const path = kind === 'swap' ? '/fleet-admin/sessions/swaps' : '/fleet-admin/sessions/charging';
  const { qs, page, perPage } = sessionQuery(filters);
  const raw = await apiClient.get<unknown>(`${path}?${qs}`);
  const result = readListPage<RawSession>(raw, { page, perPage }, path);
  return { ...result, rows: result.rows.map((s) => mapSession(kind, s)) };
}

export const sessionsApi = {
  /** One page of swap sessions, filtered and paged by the server (FA-302). */
  swaps: (filters?: SessionFilters) => listSessions('swap', filters),
  /** One page of charging sessions, filtered and paged by the server (FA-302). */
  charging: (filters?: SessionFilters) => listSessions('charging', filters),
};
