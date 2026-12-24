// ============================================================================
// Domain Types — central contract for the entire application
// ============================================================================

// ----- Country & money primitives ---------------------------------------------

/**
 * Phone dial prefix, e.g. '+966'. The API calls this `country_code`, which is a
 * misnomer — it identifies a numbering plan, not a country. Display use only.
 *
 * Branded so it can never be passed where an {@link IsoCountryCode} is expected.
 * Mint one with `toDialCode()` from @/lib/country.
 */
export type DialCode = string & { readonly __brand: 'DialCode' };

/**
 * ISO 3166-1 alpha-2 country code, e.g. 'SA' | 'JO'. The API calls this
 * `iso_country_code`. This is the field that resolves a country — currency,
 * phone rules, vehicle terminology.
 *
 * Branded so it can never be passed where a {@link DialCode} is expected.
 * Mint one with `toIsoCountryCode()` from @/lib/country.
 */
export type IsoCountryCode = string & { readonly __brand: 'IsoCountryCode' };

/** ISO 4217 currency code, e.g. 'SAR' | 'JOD'. */
export type CurrencyCode = string;

/**
 * What this market calls the machine a driver rides.
 *
 * It is **server-driven per country** — `vehicle_term` on `GET /countries` and on
 * `country` in `GET /fleet-admin/me`. Saudi Arabia seeds `دباب`, Jordan seeds
 * `دراجة نارية`, and a third market will seed something else again.
 *
 * Nothing in this app may hardcode one of those words. Every user-facing string
 * that names the vehicle is a parameterised key interpolated with this term —
 * `"ال{{vehicle}}"` — resolved through `useVehicleTerm()`.
 */
export interface VehicleTerm {
  /** Arabic singular, e.g. 'دباب' | 'دراجة نارية'. */
  ar: string;
  /** English singular, e.g. 'motorcycle'. */
  en: string;
}

/**
 * A country as `GET /countries` describes it (API root, no token).
 *
 * The phone facts are the point of this record: the app must not carry its own
 * idea of what a valid mobile number looks like. `phoneRegex` is the backend's
 * rule for the **national** number — the digits after the dial code, with no
 * trunk `0` — and it is the only validation the phone fields run.
 *
 * `currency` is optional here because a country is not a fleet: the fleet's own
 * currency comes from `GET /fleet-admin/me` via `useFleetContext()`, and nothing
 * may fall back to a country's currency to render a fleet's money.
 */
export interface Country {
  isoCountryCode: IsoCountryCode;
  dialCode: DialCode;
  nameEn: string;
  nameAr: string;
  currency?: CurrencyCode;
  currencyDecimals?: number;
  /**
   * What the currency is called, e.g. 'دينار' | 'Jordanian Dinar', for where it
   * is written as a word — see `currencyName()`. Each is absent when the
   * payload has no name in that language, and the code is shown instead.
   */
  currencyNameAr?: string;
  currencyNameEn?: string;
  /** Backend rule for the national number, e.g. '^5[0-9]{8}$'. */
  phoneRegex: string;
  /** Input mask for the national number, e.g. '5X XXX XXXX'. */
  phonePlaceholder: string;
  /** A national number that satisfies `phoneRegex`, e.g. '512345678'. */
  phoneExampleNational: string;
  /** Digit count of a national number — sizes and caps the input. */
  nationalNumberLength: number;
  /** What this market calls the vehicle. Absent when the payload omitted it. */
  vehicleTerm?: VehicleTerm;
  /**
   * The market's IANA timezone (`timezone` on `GET /countries`), e.g.
   * 'Asia/Amman'. Times of day are shown in it, not in the browser's zone —
   * see `useMarketTime()`. Absent when the payload omitted it.
   */
  timeZone?: string;
}

/**
 * A fixed-precision monetary value.
 *
 * Mirrors the backend's money object
 * `{ amount|balance: "120.500", currency, minor_units, decimals }`.
 * Build one with `readMoney()` from @/lib/money — never with parseFloat.
 */
export interface Money {
  /** Exact fixed-precision decimal string, e.g. '120.500'. */
  amount: string;
  /** Integer minor units — the only representation safe for arithmetic. */
  minorUnits: number;
  /** ISO 4217 code as sent by the backend; null when the payload omitted it. */
  currency: CurrencyCode | null;
  /** Minor-unit exponent. SAR = 2, JOD = 3. */
  decimals: number;
}

/**
 * The fleet's own profile, from `GET /fleet-admin/me`.
 *
 * This is the single source for the fleet's country and currency. A fleet's
 * country is fixed on its fleet record and is never client-selectable.
 */
export interface FleetProfile {
  id: string;
  name: string;
  isoCountryCode: IsoCountryCode | null;
  currency: CurrencyCode;
  currencyDecimals: number;
  maxDrivers?: number;
  status?: string;
  /**
   * The vehicle noun for this fleet's country, from `country.vehicle_term`.
   * Absent when the profile omitted it — {@link VehicleTerm} explains why the
   * app must never substitute a word of its own.
   */
  vehicleTerm?: VehicleTerm;
  /**
   * The fleet's market timezone, when the profile's `country` block carries
   * one. Usually absent: the country roster and the seed supply it then.
   */
  timeZone?: string;
}

export type VehicleStatus = 'active' | 'charging' | 'idle' | 'maintenance';
export type StationStatus = 'available' | 'charging' | 'in_use';
export type DriverStatus = 'active' | 'inactive' | 'pending' | 'blocked';

/**
 * Sessions cancelled as a side effect of blocking / deactivating a driver.
 * Present on block and toggle-status→inactive responses; absent on unblock,
 * reactivation, and older responses — always treat as optional.
 */
export interface CancelledSessions {
  swap_sessions: number[];
  charging_sessions: number[];
}

/**
 * Result of a toggle-status / block / unblock call. `status` is **null** when
 * the server accepted the change without saying what the status became.
 */
export interface DriverStatusChangeResult {
  status: DriverStatus | null;
  cancelled_sessions?: CancelledSessions;
}
export type Theme = 'light' | 'dark' | 'system';
export type Locale = 'en' | 'ar';
export type Direction = 'ltr' | 'rtl';
export type UserRole = 'admin' | 'operator';

/**
 * GPS fix quality as a device reported it. 'unknown' = no telemetry: a missing
 * value used to read 'strong', a green "Strong" for a vehicle or device that
 * had sent nothing (FA-218, FA-311).
 */
export type GpsSignal = 'strong' | 'weak' | 'none' | 'unknown';

export interface Vehicle {
  id: string;
  /** As the API sends it; absent when it has none. Show `vehicleDisplayName()`. */
  plateNumber?: string;
  /** Brand + model as the API sends them ("VEGO Pro 400"); absent when it has none. */
  model?: string;
  status: VehicleStatus;
  /** State of charge, 0–100. Absent when not reported — "—", never "0%" (FA-207). */
  batteryLevel?: number;
  location: string;
  /**
   * Last known position, **absent when nothing has ever reported one**.
   *
   * There is deliberately no fallback coordinate: a vehicle that has never sent
   * GPS is not "in Riyadh", it is unlocated. Consumers must exclude it from maps
   * and say so in lists rather than draw it somewhere plausible.
   */
  coordinates?: { lat: number; lng: number };
  assignedDriverId?: string;
  assignedDriverName?: string;
  /** Absent when not reported — rendered "—", never 0 (FA-206). */
  totalDistanceKm?: number;
  /** Speed in the last telemetry; absent when there is none — "—", never 0. */
  currentSpeedKmh?: number;
  /** Absent when not reported (FA-207). */
  estimatedRangeKm?: number;
  /**
   * Speed ceiling the fleet has set on this vehicle, in km/h — **absent when the
   * backend did not report one**.
   *
   * There is deliberately no default. This used to read `speed_limit_kmh ?? 80`,
   * which invented a ceiling the fleet never set and then showed it back to the
   * operator as fact, on a slider that only went to 45. What a fleet can set
   * is 10–80 km/h — see @/lib/vehicle-speed.
   */
  speedLimitKmh?: number;
  isLocked: boolean;
  isEngineRunning: boolean;
  /** As the device reported it; 'unknown' when it reported nothing (never 'strong'). */
  gpsSignal: GpsSignal;
  /** As the device reported it; **undefined when it reported nothing**, never a guessed `false`. */
  isOnline?: boolean;
  /** When the vehicle's device last reported (`iot_device.last_seen_at`). */
  lastSeenAt?: string;
  /**
   * The commands this vehicle's device advertises, when the payload lists them.
   *
   * **Undefined means "not advertised", never "none supported"** — the controls
   * stay enabled and a `422 command_not_supported` is what teaches us otherwise.
   * An empty array is a device that genuinely accepts nothing.
   */
  supportedCommands?: string[];
}

export interface BatteryStation {
  id: string;
  name: string;
  district: string;
  /** As recorded, `''` when unknown. Never defaulted to a city we guessed. */
  city: string;
  /** @see SwappingStation.isoCountryCode */
  isoCountryCode?: IsoCountryCode;
  /** @see Vehicle.coordinates — absent means unlocated, not "somewhere central". */
  coordinates?: { lat: number; lng: number };
  available: number;
  charging: number;
  inUse: number;
  totalCapacity: number;
  avgWaitTimeMinutes: number;
  todaySwaps: number;
  type: 'swap' | 'fast_charge';
}

export type DocumentStatus = 'not_uploaded' | 'pending' | 'verified' | 'rejected';

/**
 * A driver's documents. `fileUrl` / `backFileUrl` are **signed links that
 * expire 15 minutes after they are issued** (backend, 2026-11-05): only the
 * driver detail carries them, and nothing may keep one — the edit form fetches
 * the driver again each time it opens, and while it stays open.
 */
export interface DriverDocuments {
  license: {
    status: DocumentStatus;
    hasLicense: boolean;
    number?: string;
    expiryDate?: string;
    fileUrl?: string;
    backFileUrl?: string;
    rejectionReason?: string;
  };
  customsCard: {
    status: DocumentStatus;
  };
  plate: {
    status: DocumentStatus;
    number?: string;
    fileUrl?: string;
    rejectionReason?: string;
  };
}

export interface Driver {
  id: string;
  name: string;
  phone: string;
  /** Dial prefix from the API's `country_code`, e.g. '+966'. Display only. */
  dialCode?: DialCode;
  /** ISO 3166-1 alpha-2 from the API's `iso_country_code`. Resolves the country. */
  isoCountryCode?: IsoCountryCode;
  email?: string;
  address?: string;
  city?: string;
  vehicleModel: string;
  /** Id of the motorcycle currently assigned to this driver, if any. */
  assignedMotorcycleId?: string;
  /** Plate number of the assigned motorcycle, for display. */
  assignedMotorcyclePlate?: string;
  status: DriverStatus;
  walletBalance: number;
  avatarUrl?: string;
  /**
   * When the driver record was created, if the endpoint returns it.
   * `GET /fleet-admin/drivers` does not today, so newest/oldest ordering falls
   * back to the autoincrement id, which is creation order by construction.
   */
  createdAt?: string;
  documents: DriverDocuments;
}

// ----- Notifications ----------------------------------------------------------

export type NotificationType = 'alert' | 'warning' | 'success' | 'info' | 'error';

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  description: string;
  createdAt: string;
  read: boolean;
}

// ----- Zone Control -----------------------------------------------------------

export type ZoneType = 'normal' | 'slow' | 'restricted';

export interface ZonePoint {
  lat: number;
  lng: number;
}

export interface Zone {
  id: string;
  /** Display name — equals name_en for convenience. */
  name: string;
  name_en: string;
  name_ar: string;
  type: ZoneType;
  /**
   * Maximum allowed speed inside a `slow` zone, in km/h (1–200), or **`null`
   * for "no limit"**. Always `null` on `normal` and `restricted` zones: a speed
   * limit only applies to slow zones, and the backend ignores any number left on
   * another type. Never 0. See {@link import('@/lib/zone-types').zoneSpeedLimitText}.
   */
  speedLimitKmh: number | null;
  /** Whether the zone rules are currently being enforced. */
  active: boolean;
  /**
   * Whether the backend binds riders to this zone's rules.
   *
   * A fleet's zones bind that fleet's **drivers** — they do not bind individual
   * owners riding their own vehicles on the same roads, who answer only to the
   * platform-wide zones. Operators read an unlabelled map as covering everyone,
   * so this drives an explicit label rather than being inferred from `active`:
   * `active` is "are the rules switched on", `enforced` is "are they binding".
   *
   * Undefined when the payload omits the flag — the label then says nothing
   * rather than claiming enforcement either way.
   */
  enforced?: boolean;
  /** Frontend-only — whether the zone polygon is visible on the map. */
  visible: boolean;
  /** Closed polygon. Minimum 3 points to be a valid zone. */
  polygon: ZonePoint[];
  createdAt: string;
}

export interface DashboardMetrics {
  activeFleet: number;
  availableBatteries: number;
  chargingBatteries: number;
  /** Absent when the backend sends null or nothing (no data yet): shown "—", never "0%" (FA-319). */
  averageSoc?: number;
  lowBatteryCount: number;
  /**
   * Fixed-precision decimal string in the fleet's currency, or absent when the
   * backend omits or nulls it: shown "—", never a fabricated "0.00" (FA-319).
   */
  averageCostPerVehicle?: string;
  /** Absent when the backend omits or nulls it (trip-era field): shown "—" (FA-319). */
  successRate?: number;
  /**
   * Day-on-day changes, absent when the backend sends none: the card then shows
   * no trend at all, not "↑ 0%" (FA-320). ⏳ Whether they are percentages or
   * absolute counts is unconfirmed (the backend calls them "deltas"); the card
   * keeps showing them with "%".
   */
  fleetTrend?: number;
  driversTrend?: number;
  batteriesTrend?: number;
  // Additional counters from GET /fleet-admin/dashboard
  totalDrivers: number;
  unresolvedAlarms: number;
  onlineDevices: number;
}

export interface UsagePoint {
  hour: string;
  value: number;
}

export interface BatteryHealthPoint {
  month: string;
  /**
   * Average SOH for the month, or **null** for a month with no reading: the
   * chart leaves a gap there instead of plunging to 0 % (FA-329).
   */
  health: number | null;
}

export interface RevenuePoint {
  date: string;
  revenue: number;
  /** Sessions (swaps + charges) that month; the backend calls it `trips_count`. */
  sessions: number;
}

export interface CostBreakdown {
  category: string;
  /** For the chart's geometry only — sum and format {@link CostBreakdown.money}. */
  value: number;
  /** The exact amount (FA-317). */
  money: Money;
  color: string;
}

export interface BatteryDistribution {
  range: string;
  percentage: number;
  color: string;
}

export interface AlertItem {
  id: string;
  type: 'low_battery' | 'maintenance' | 'inactive' | 'info';
  title: string;
  description: string;
  vehicleId?: string;
  createdAt: string;
  read: boolean;
}

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  avatarUrl?: string;
}

// ----- IoT Devices ------------------------------------------------------------

export type DeviceStatus = 'online' | 'offline';

export interface IoTDevice {
  id: string;
  /** Hardware identifier (IMEI / serial), as reported by the backend. */
  deviceId: string;
  motorcycleId?: string;
  motorcyclePlate?: string;
  status: DeviceStatus;
  /** Battery level of the paired motorcycle, 0–100. */
  batteryLevel?: number;
  /** 'unknown' when the device reported no fix quality (FA-311). */
  gpsSignal: GpsSignal;
  latitude?: number;
  longitude?: number;
  speedKmh?: number;
  lastSeenAt?: string;
}

// ----- Alarms -----------------------------------------------------------------

export type AlarmStatus = 'unresolved' | 'resolved';
export type AlarmSeverity = 'critical' | 'warning' | 'info';

export interface Alarm {
  id: string;
  /** Raw backend type code, e.g. 'low_battery', 'geofence_breach'. */
  type: string;
  title: string;
  description?: string;
  severity: AlarmSeverity;
  status: AlarmStatus;
  motorcycleId?: string;
  deviceId?: string;
  createdAt: string;
  resolvedAt?: string;
}

// ----- Driver Sessions (swap / charging activity) -----------------------------

export type SessionKind = 'swap' | 'charging';
export type SessionStatus = 'in_progress' | 'completed' | 'cancelled' | 'failed';

export interface DriverSession {
  id: string;
  /**
   * The reference the driver's app and support use for this session:
   * `SWP-<swap id>` or `CHG-<session id>`. The row's own `reference` when it
   * carries one, otherwise built from the kind and the id. Absent only for a
   * row with no id.
   */
  reference?: string;
  kind: SessionKind;
  driverId?: string;
  driverName?: string;
  stationName?: string;
  status: SessionStatus;
  startedAt?: string;
  endedAt?: string;
  /**
   * Cost of the session, when applicable — the net amount actually charged.
   * From `pricing.final_price` it is the backend's exact decimal string, to be
   * parsed with the fleet's decimals; from the legacy fields, a number.
   */
  amount?: string | number;
  /**
   * A coupon discounted this session (`pricing.discount_amount > 0`). `amount`
   * is already net of it; there is no discount column (FD-2).
   */
  couponApplied?: boolean;
}

// ----- Wallet ----------------------------------------------------------------

/**
 * - `bonus` — a credit the backend marks as a bonus (`ledger_type` or `type`).
 * - `bonus_reversal` — a bonus taken back; a debit.
 * - `other` — a backend `type`, or a debit's `reference_type`, that no backend
 *   document names. Never relabelled as a kind it might not be; the value as
 *   sent is kept in {@link WalletTransaction.rawType}.
 */
export type TransactionType   =
  'top_up' | 'fast_charge' | 'battery_swap' | 'refund' | 'bonus' | 'bonus_reversal' | 'other';
/**
 * What a wallet row is, as the backend itself classifies it in `label_code`.
 * It says more than {@link TransactionType} can: a hold is not a charge, and a
 * welcome credit is not a top-up. `credit` is a credit with no known source.
 */
export type TransactionLabelCode =
  | 'battery_swap_hold' | 'battery_swap_charge' | 'battery_swap_hold_released'
  | 'fast_charging_hold' | 'fast_charging_charge' | 'fast_charging_hold_released'
  | 'topup' | 'bonus' | 'bonus_reversal' | 'refund'
  | 'staff_credit' | 'signup_credit' | 'credit' | 'debit';
/**
 * The statuses the backend stores, plus `'unknown'` — ours, not the
 * backend's — for anything else it sends. The value it actually sent is kept in
 * {@link WalletTransaction.rawStatus}.
 *
 * `expired` is a top-up whose payment window passed with no payment; it never
 * moved the balance. Neither it nor `cancelled` is final: a payment that
 * confirms late is still credited once, and the row then reads `completed`.
 * So a status is only ever what the last response said, never remembered.
 */
export type TransactionStatus = 'completed' | 'pending' | 'failed' | 'cancelled' | 'expired' | 'unknown';

/**
 * Which way the money moved: `'in'` = credit / refund, `'out'` = debit, and
 * `'unknown'` for a row with no `direction` whose `type` no document names
 * (FA-411) — shown neutral, with no sign, never as a credit.
 *
 * The backend's confirmed convention is that **a debit is a positive amount with
 * `type: "debit"`, never a negative** — so the sign of `amount` carries no
 * information and must never be used to tell a debit from a credit. Colour,
 * sign prefixes and any ledger arithmetic key off this field.
 */
export type TransactionDirection = 'in' | 'out' | 'unknown';

/**
 * A wallet row's `payment_method`, read into one of three shapes:
 *
 * - `card`: the gateway sent a brand **and** last 4 — "VISA •••• 0010";
 * - `gateway`: a gateway row with no card on record (older Moyasar rows) — "Card";
 * - `text`: the legacy plain string, shown as sent.
 */
export type TransactionPaymentMethod =
  | { kind: 'card'; gateway?: string; brand: string; last4: string }
  | { kind: 'gateway'; gateway?: string }
  | { kind: 'text'; value: string };

export interface WalletTransaction {
  id: string;
  /**
   * The canonical reference, as the backend sends it in `reference`: the one
   * the driver's app shows too. `SWP-<swap id>` for a battery swap,
   * `CHG-<session id>` for a fast charge, `TXN-<wallet transaction id, 8
   * digits>` for a top-up and everything else. **Absent on a backend that does
   * not send it yet**; it is never made up here, since which id it carries
   * depends on the kind of row.
   */
  reference?: string;
  createdAt: string;
  driverName: string;
  driverId: string;
  /**
   * Magnitude only — always ≥ 0, because that is how the backend sends it.
   * Pair it with {@link WalletTransaction.direction} to know the sign.
   */
  amount: number;
  /**
   * The exact fixed-precision value behind `amount`, as the backend sent it.
   * Use this for sums, CSV export and anything that must not drift; `amount` is
   * the lossy convenience view. Absent on locally-constructed fixtures.
   */
  money?: Money;
  /** Credit, debit, or unknown (no sign). The only safe source of the sign. */
  direction: TransactionDirection;
  /**
   * The backend's `signed_amount` — an exact decimal string carrying the sign
   * ('-3.250' for a debit). Derived from `direction` + `money` when the payload
   * predates the field, so it is always populated and always agrees with
   * `direction`.
   */
  signedAmount: string;
  type: TransactionType;
  /**
   * The backend value behind a `bonus`, `bonus_reversal` or `other` row,
   * verbatim — its `ledger_type`, `type`, or the `reference_type` that decided
   * it. Unset for the documented kinds.
   */
  rawType?: string;
  /**
   * The row's `label_code`, which names it in place of `type` when present.
   * Absent when the backend sent none, or one we have no words for.
   */
  labelCode?: TransactionLabelCode;
  /**
   * The backend's own words (`label`) for a `label_code` we don't know, in the
   * language the row was requested in. Never set together with `labelCode`.
   */
  serverLabel?: string;
  /** How the row was paid. Absent on rows no payment gateway handled (swaps, charging, manual credits). */
  paymentMethod?: TransactionPaymentMethod;
  note?: string;
  /**
   * A top-up made by a fleet admin. Its `note` is the backend's English audit
   * text, so the table and the CSV show a translated label instead.
   */
  byFleetAdmin?: boolean;
  status: TransactionStatus;
  /** The backend's status verbatim, when it is not one we know (`status: 'unknown'`). */
  rawStatus?: string;
  adminName?: string;
  /**
   * The fleet admin who started the row: their id; **null** when the row says
   * no admin did (a driver's own top-up); undefined when the row does not say.
   */
  adminId?: string | null;
}

export interface WalletStats {
  /** Money totals: **null** when the backend sent none or a shape we can't read — render "—", never 0. */
  totalTopUps: number | null;
  totalSpent: number | null;
  avgPerDriver: number | null;
  /** % change. **null** when the backend sent none — the chip is hidden, never "+0%" (FA-417). */
  topUpTrend: number | null;
  /** % of the fleet's budget used. **null** when there is no budget — the line is hidden. */
  budgetUsedPercent: number | null;
  // No driver count here. The stats endpoint's `active_drivers_count` read 0
  // for a fleet with five active drivers; the wallet page counts them from the
  // drivers list, as the Drivers page does (FAQ-9).
}

/**
 * A tokenized card the fleet account has chosen to save for future top-ups.
 * The raw PAN never reaches our servers — Moyasar tokenizes it and the backend
 * stores only this non-sensitive descriptor plus an opaque token.
 */
export interface SavedCard {
  id: string;          // backend record id (used to charge / delete)
  brand: string;       // 'visa' | 'mastercard' | 'mada' | 'amex' | ...
  last4: string;       // last four digits, e.g. '1121'
  name?: string;       // name on card, if captured
  expMonth?: number;   // 1-12
  expYear?: number;    // 4-digit year
  /**
   * The gateway holding the token. Moyasar cards arrive without one; HyperPay
   * (Jordan) cards say `'hyperpay'`. A HyperPay card is never charged
   * server-side: the admin pays with it inside the widget and enters the CVV.
   */
  gateway?: string;
}

/** The payment gateway `initiate` routed a top-up to. */
export type TopUpGateway = 'moyasar' | 'hyperpay';

/**
 * How a Jordanian (HyperPay) top-up pays — `card_choice` on `initiate`.
 *
 * - `new`   — the admin types a card; sent to HyperPay as INITIAL, and stored
 *             after a successful payment when `save_card` is true.
 * - `saved` — one of this admin's stored cards; sent as REPEATED. The widget
 *             lists the stored cards and the admin enters the CVV.
 */
export type CardChoice = 'new' | 'saved';

/**
 * A HyperPay COPYandPAY checkout from `POST /fleet-admin/wallet/top-up/initiate`
 * (Jordanian drivers).
 *
 * Everything the payment page needs, and nothing secret: the widget script URL
 * (test or live host, chosen by the backend), the SRI hash it must load with,
 * and the URL HyperPay sends the admin back to.
 */
export interface HyperPayCheckout {
  gateway: 'hyperpay';
  checkoutId: string;
  integrity: string;
  widgetScriptUrl: string;
  /** Card brands for the widget's `data-brands`, e.g. ['VISA', 'MASTER']. */
  brands: string[];
  /** `'test'` or `'live'`, as `initiate` says. The payment page tags a test checkout. */
  mode: string | null;
  /** Whether the backend can store cards right now (`save_card` is honoured). */
  tokenizationEnabled: boolean;
  /** What this checkout pays with, as `initiate` answered. A `saved` checkout lists the stored cards. */
  cardChoice: CardChoice;
  shopperResultUrl: string;
  /** Fixed-precision amount string, as the backend sent it ("20.000"). */
  amount: string;
  currency: CurrencyCode;
  decimals: number;
  /** ISO timestamp after which the checkout is dead, when the backend sends one. */
  expiresAt: string | null;
  transactionId: string | null;
  walletTransactionUuid: string | null;
}

/** The fleet's billing address — one per fleet, required for HyperPay card payments. */
export interface BillingAddress {
  street: string;
  city: string;
  /** Governorate. */
  state: string;
  /** Five digits. */
  postcode: string;
  /** Set by the server (JO); read-only here. */
  country?: string;
}

/**
 * Why the backend refuses a top-up below {@link TopUpOptions.minTopUp}.
 *
 * - `below_service_price` — the wallet must end up able to pay for at least one
 *   swap or one fast charge, so the floor is derived from the service prices.
 * - `absolute_floor` — a flat per-country minimum, unrelated to what the driver
 *   can currently afford.
 *
 * Anything else the backend adds later parses to `null`, which renders the plain
 * "minimum is X" message rather than a wrong explanation.
 */
export type MinTopUpReason = 'below_service_price' | 'absolute_floor';

/** What one chargeable service costs, from `topup-options.service_prices`. */
export interface ServicePrice {
  /** Backend key, e.g. 'battery_swap' | 'fast_charge'. */
  key: string;
  /** Backend-supplied display name, when it sends one. */
  label?: string;
  price: Money;
}

/**
 * `GET /fleet-admin/wallet/topup-options?driver_id={id}` — everything the top-up
 * form needs that depends on *this* driver's balance.
 *
 * The minimum is a function of the balance (a driver who cannot afford one swap
 * has to top up further than one who can), so both move together and the options
 * must be re-read whenever the balance changes.
 *
 * `suggestedAmounts` is rendered **verbatim**: the backend has already dropped
 * the chips that fall below `minTopUp` and prepended the minimum itself. Any
 * client-side filtering here would silently disagree with the server.
 */
export interface TopUpOptions {
  /** ISO 4217 code the amounts are denominated in; null when omitted. */
  currency: CurrencyCode | null;
  /** Minor-unit exponent for `currency`; null when the backend omits it. */
  decimals: number | null;
  balance: Money;
  minTopUp: Money;
  minTopUpReason: MinTopUpReason | null;
  /**
   * The most one top-up may be (`max_topup`), or **null** for no maximum: the
   * backend sends `null` when none is set, and an older backend does not send
   * the field at all. Never a number this app chose.
   */
  maxTopUp: Money | null;
  /** Quick-amount chips, in the backend's own order. Never re-sorted or filtered. */
  suggestedAmounts: Money[];
  /** Empty when the backend sends no prices — the UI just omits the hint. */
  servicePrices: ServicePrice[];
}

// ----- Battery Swapping -------------------------------------------------------

export interface SwappingStation {
  id: string;
  cabinetId: string;
  name: string;
  district: string;
  /** As recorded, `''` when unknown. Never defaulted to a city we guessed. */
  city: string;
  /**
   * The country the row itself states, **absent when it states none** (most
   * rows today). Never derived from the city or the position here: where a
   * station is, is decided in @/lib/country-bounds.
   */
  isoCountryCode?: IsoCountryCode;
  /** @see Vehicle.coordinates — absent means unlocated, not "somewhere central". */
  coordinates?: { lat: number; lng: number };
  readyBatteries: number;
  chargingBatteries: number;
  emptySlots: number;
  totalCapacity: number;
  avgWaitTimeMinutes: number;
  todaySwaps: number;
}

// ----- Fast Charging ----------------------------------------------------------

export type FastChargingStatus = 'operational' | 'high_demand' | 'error';

export interface FastChargingCabinet {
  id: string;
  cabinetId: string;
  name: string;
  district: string;
  /** As recorded, `''` when unknown. Never defaulted to a city we guessed. */
  city: string;
  /** @see SwappingStation.isoCountryCode */
  isoCountryCode?: IsoCountryCode;
  /** @see Vehicle.coordinates — absent means unlocated, not "somewhere central". */
  coordinates?: { lat: number; lng: number };
  availablePorts: number;
  chargingPorts: number;
  errorPorts: number;
  totalPorts: number;
  avgChargeTimeMinutes: number;
  todaySessions: number;
  status: FastChargingStatus;
}
