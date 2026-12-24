'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  TrendingUp, ShoppingCart, Users2,
  Download, CheckCircle2, Clock, XCircle, HelpCircle, TimerOff, RefreshCw, X,
  ArrowUp, ArrowDown, Minus, AlertTriangle, Calendar, Info,
} from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ConfirmDeleteDialog } from '@/components/ui/ConfirmDeleteDialog';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import { Pagination } from '@/components/ui/Pagination';
import { NoAccessState } from '@/components/ui/NoAccessState';
import { LoadError } from '@/components/ui/LoadError';
import { PaymentSettings } from '@/components/wallet/PaymentSettings';
import { brandLabel } from '@/components/wallet/SavedCardsList';
import { translate, useI18n } from '@/i18n/I18nProvider';
import { cn } from '@/lib/cn';
import { useFleetContext } from '@/hooks/useFleetContext';
import { useMarketTime } from '@/hooks/useMarketTime';
import { bidiIsolate, formatNumber } from '@/lib/format';
import {
  apiTransactionType, cancelTopUpRefusalFrom, driversApi, walletApi, walletFilterErrorFrom,
} from '@/lib/api';
import { failureLines, isForbiddenError } from '@/lib/api-errors';
import { useAuthStore } from '@/store/auth';
import { fractionDigitsOf, fromMinorUnits, toMinorUnits } from '@/lib/money';
import type {
  CurrencyCode, Driver, TransactionLabelCode, TransactionType, TransactionStatus, WalletTransaction, WalletStats,
} from '@/types';
import { logger } from '@/lib/logger';

const PAGE_SIZE = 8;

// ── Config maps ───────────────────────────────────────────────────────────

const NEUTRAL_BADGE = 'bg-slate-100  text-slate-700  dark:bg-slate-500/15  dark:text-slate-300';

// `other` is neutral and keeps the backend's own casing — the raw value is the
// point of the badge, so it isn't uppercased like the known kinds.
const TYPE_CLASS: Record<TransactionType, string> = {
  top_up:       'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
  bonus:        'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
  bonus_reversal: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400',
  fast_charge:  'bg-blue-100   text-blue-700   dark:bg-blue-500/15   dark:text-blue-400',
  battery_swap: 'bg-violet-100 text-violet-700 dark:bg-violet-500/15 dark:text-violet-400',
  refund:       'bg-amber-100  text-amber-700  dark:bg-amber-500/15  dark:text-amber-400',
  other:        `${NEUTRAL_BADGE} normal-case tracking-normal`,
};

const TYPE_I18N: Record<TransactionType, string> = {
  top_up:       'wallet.typeTopUp',
  bonus:        'wallet.typeBonus',
  bonus_reversal: 'wallet.typeBonusReversal',
  fast_charge:  'wallet.typeFastCharge',
  battery_swap: 'wallet.typeBatterySwap',
  refund:       'wallet.typeRefund',
  other:        'wallet.typeOther',
};

/**
 * The backend's own `label_code`, as a label and the badge's colours. A hold,
 * its release and the charge it becomes share a colour; the words tell them apart.
 */
const LABEL_CODES: Record<TransactionLabelCode, { label: string; className: string }> = {
  battery_swap_hold:           { label: 'wallet.kindBatterySwapHold',          className: TYPE_CLASS.battery_swap },
  battery_swap_charge:         { label: 'wallet.kindBatterySwapCharge',        className: TYPE_CLASS.battery_swap },
  battery_swap_hold_released:  { label: 'wallet.kindBatterySwapHoldReleased',  className: TYPE_CLASS.battery_swap },
  fast_charging_hold:          { label: 'wallet.kindFastChargingHold',         className: TYPE_CLASS.fast_charge },
  fast_charging_charge:        { label: 'wallet.kindFastChargingCharge',       className: TYPE_CLASS.fast_charge },
  fast_charging_hold_released: { label: 'wallet.kindFastChargingHoldReleased', className: TYPE_CLASS.fast_charge },
  topup:                       { label: 'wallet.kindTopup',                    className: TYPE_CLASS.top_up },
  bonus:                       { label: 'wallet.kindBonus',                    className: TYPE_CLASS.bonus },
  bonus_reversal:              { label: 'wallet.kindBonusReversal',            className: TYPE_CLASS.bonus_reversal },
  refund:                      { label: 'wallet.kindRefund',                   className: TYPE_CLASS.refund },
  staff_credit:                { label: 'wallet.kindStaffCredit',              className: TYPE_CLASS.top_up },
  signup_credit:               { label: 'wallet.kindSignupCredit',             className: TYPE_CLASS.top_up },
  credit:                      { label: 'wallet.kindCredit',                   className: TYPE_CLASS.top_up },
  debit:                       { label: 'wallet.kindDebit',                    className: NEUTRAL_BADGE },
};

/**
 * What the row is: its `label_code` in words, or the backend's own label for a
 * code we don't know. A row with neither is named from its `type` — "Top-Up", or
 * "Other (mystery)" for a type no backend document names.
 */
function typeLabel(tx: WalletTransaction, t: (key: string, params?: Record<string, string>) => string): string {
  if (tx.labelCode) return t(LABEL_CODES[tx.labelCode].label);
  if (tx.serverLabel) return bidiIsolate(tx.serverLabel);
  const key = TYPE_I18N[tx.type];
  if (key && tx.type !== 'other') return t(key);
  return t('wallet.typeOther', { value: bidiIsolate(tx.rawType || '—') });
}

/** The Type badge's colours, decided by whatever decided its label. */
function typeClass(tx: WalletTransaction): string {
  if (tx.labelCode) return LABEL_CODES[tx.labelCode].className;
  return TYPE_CLASS[tx.type] ?? TYPE_CLASS.other;
}

/**
 * The note in the UI language: a fleet admin's top-up gets our own label, since
 * its `note` is the backend's English audit text. Anything else keeps its note.
 */
function localisedNote(tx: WalletTransaction, t: (key: string) => string): string | undefined {
  return tx.byFleetAdmin ? t('wallet.noteFleetAdminTopUp') : tx.note;
}

/**
 * The Note cell. A `bonus`, `bonus_reversal` or `other` row with no note of its
 * own shows the backend's raw type, so it never reads as an unexplained blank.
 */
function noteText(tx: WalletTransaction, t: (key: string) => string): string | undefined {
  const note = localisedNote(tx, t);
  if (note?.trim()) return note;
  return tx.type === 'bonus' || tx.type === 'bonus_reversal' || tx.type === 'other'
    ? tx.rawType || undefined
    : undefined;
}

/** Gateways that only take cards, so a row of theirs with no card on record is still "Card". */
const CARD_GATEWAYS: ReadonlySet<string> = new Set(['hyperpay', 'moyasar']);

/**
 * The Payment method cell and CSV column: "VISA •••• 0010", "Card" for a card
 * gateway's row with no card on record, or undefined ("—") for rows no gateway
 * handled. Another gateway's row shows that gateway's name rather than "Card",
 * which it may not be. A `card` value is a left-to-right token: render it in
 * `dir="ltr"`.
 */
function paymentMethodText(tx: WalletTransaction, t: (key: string) => string): string | undefined {
  const pm = tx.paymentMethod;
  if (!pm) return undefined;
  if (pm.kind === 'card') return `${brandLabel(pm.brand)} •••• ${pm.last4}`;
  if (pm.kind === 'text') return pm.value;
  return !pm.gateway || CARD_GATEWAYS.has(pm.gateway.toLowerCase())
    ? t('wallet.paymentMethodCard')
    : pm.gateway;
}

/** The CSV's Type column: our kind, or the backend's own value when we have none. */
function csvType(tx: WalletTransaction): string {
  return tx.type === 'other' ? (tx.rawType ?? '') : tx.type;
}

/**
 * The CSV's Kind column: {@link typeLabel} in English whatever the UI language,
 * without the invisible characters that wrap a raw value on screen. Only the
 * backend's own label, for a `label_code` we don't know, is in the UI language.
 */
function csvKind(tx: WalletTransaction): string {
  return typeLabel(tx, (key, params) => translate('en', key, params)).replace(/[\u2068\u2069]/g, '');
}

// `unknown` is a status the backend sent that we don't know. It renders neutral,
// with the raw value in its label — see `statusLabel`.
//
// `expired` is a top-up nobody paid in time: it never moved the balance and
// there is nothing left to pay, so it is grey like `cancelled`, never the amber
// of something still waiting (FAQ-2).
const STATUS_ICON: Record<TransactionStatus, React.ElementType> = {
  completed: CheckCircle2,
  pending:   Clock,
  failed:    XCircle,
  cancelled: XCircle,
  expired:   TimerOff,
  unknown:   HelpCircle,
};

const STATUS_CLASS: Record<TransactionStatus, string> = {
  completed: 'text-emerald-600 dark:text-emerald-400',
  pending:   'text-amber-600   dark:text-amber-400',
  failed:    'text-rose-600    dark:text-rose-400',
  cancelled: 'text-slate-500   dark:text-slate-400',
  expired:   'text-slate-500   dark:text-slate-400',
  unknown:   'text-slate-500   dark:text-slate-400',
};

const STATUS_I18N: Record<TransactionStatus, string> = {
  completed: 'wallet.statusCompleted',
  pending:   'wallet.statusPending',
  failed:    'wallet.statusFailed',
  cancelled: 'wallet.statusCancelled',
  expired:   'wallet.statusExpired',
  unknown:   'wallet.statusOther',
};

/**
 * Whether to offer Cancel on a row (FAQ-2): a pending top-up, unless the row
 * says it is not this admin's. Only the admin who started a top-up can cancel
 * it; where the row does not say who did, the button is offered and the
 * backend's `404 topup_not_found` settles it.
 */
function canOfferCancel(tx: WalletTransaction, adminId: string | undefined): boolean {
  if (tx.type !== 'top_up' || tx.status !== 'pending') return false;
  if (tx.adminId === null) return false;                 // no admin started it
  if (tx.adminId === undefined || !adminId) return true; // not stated: the server decides
  return tx.adminId === adminId;
}

/** A row's status as the mapper read it: one we know, or `unknown` with the raw value. */
type RowStatus = Pick<WalletTransaction, 'status' | 'rawStatus'>;

/** The backend's own status for an unknown one — the CSV and the label both show it. */
function rawStatusOf(tx: RowStatus): string {
  return tx.status === 'unknown' ? (tx.rawStatus ?? '') : tx.status;
}

/**
 * "Completed", or "Other (reversed)" for a status we don't know. The maps above
 * are typed complete, but a row can still carry a value they lack at runtime, so
 * a miss falls through to the neutral label rather than an undefined key.
 */
function statusLabel(tx: RowStatus, t: (key: string, params?: Record<string, string>) => string): string {
  const key = STATUS_I18N[tx.status];
  if (key && tx.status !== 'unknown') return t(key);
  return t('wallet.statusOther', { value: bidiIsolate(rawStatusOf(tx) || '—') });
}

// ── Date helpers ──────────────────────────────────────────────────────────

function isoDate(d: Date): string {
  return d.toISOString().split('T')[0];
}

// A row's date and time come from `useMarketTime().formatDateTime`: the fleet's
// market timezone, with its offset (FAQ-6). An unreadable `created_at` renders
// as the fallback — "—" on screen, the raw value in the CSV — and never throws.

function defaultFrom(): string {
  const d = new Date();
  d.setMonth(d.getMonth() - 2);
  d.setDate(1);
  return isoDate(d);
}
function defaultTo(): string { return isoDate(new Date()); }

// ── CSV export ────────────────────────────────────────────────────────────

/**
 * The signed amount, at the precision the value actually has.
 *
 * `toFixed(2)` was wrong twice over in Jordan: it labelled JOD as SAR and it
 * truncated the third decimal, so an exported "1.234" became "1.23" and a
 * reconciled total drifted. The exact decimal string the backend sent is
 * preferred; the fleet's own decimals are the fallback for rows that predate the
 * money object.
 *
 * The **sign comes from `direction`**, never from the characters of the amount.
 * Debits arrive positive (`type: "debit"`), so the old `startsWith('-')` test
 * exported every single row with a leading `+` and a reconciliation against the
 * export added spending to the balance instead of subtracting it.
 *
 * A row whose direction is unknown (FA-411) gets no sign of ours: the value as
 * the backend sent it, never a "+" it did not state.
 */
function csvAmount(tx: WalletTransaction, fleetDecimals: number | null): string {
  const decimals = tx.money?.decimals ?? fleetDecimals ?? fractionDigitsOf(tx.amount);
  // The backend's own signed string first; then the exact magnitude; then a
  // reconstruction for rows that predate the money object.
  const source = tx.signedAmount
    || tx.money?.amount
    || fromMinorUnits(toMinorUnits(tx.amount, decimals), decimals);
  if (tx.direction === 'unknown') return source;
  return `${tx.direction === 'out' ? '-' : '+'}${source.replace(/^[+-]/, '')}`;
}

/** One CSV cell: quoted, with embedded quotes doubled. */
function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

/**
 * A text cell that a spreadsheet can't run (FA-415). Driver names, notes and
 * admin names are user-controlled (a driver registers from the mobile app), and
 * Excel, LibreOffice and Sheets treat a cell starting with `=`, `+`, `-` or `@`
 * — or a tab or carriage return before one — as a formula. A leading `'` makes
 * the cell plain text. The Amount column is never passed through this: its
 * leading sign is data, and it is built by {@link csvAmount}, not typed by anyone.
 */
function csvTextCell(value: string): string {
  return csvCell(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
}

function exportCsv(
  rows: WalletTransaction[],
  currency: CurrencyCode | null,
  decimals: number | null,
  t: (key: string) => string,
  formatDateTime: (value: string, fallback?: string) => string,
) {
  // The header names the currency only when we actually know it — an unlabelled
  // "Amount" is honest, "Amount (SAR)" on a Jordanian export is not. A per-row
  // Currency column carries the value each transaction was settled in.
  // The reference the driver's app shows, and our own id beside it (FAQ-8).
  // Both columns are added at the end, and only once the backend sends
  // `reference`: until then the file is exactly what it was.
  const withReference = rows.some((r) => r.reference);
  // What each row is, in words. After those two, on the same terms: only once
  // the backend sends `label_code`. The Type column keeps its own values.
  const withKind = rows.some((r) => r.labelCode || r.serverLabel);
  const headers = [
    'Date', 'Driver',
    currency ? `Amount (${currency})` : 'Amount',
    'Currency',
    'Type', 'Payment Method', 'Note', 'Status', 'Admin',
    ...(withReference ? ['Reference', 'Transaction ID'] : []),
    ...(withKind ? ['Kind'] : []),
  ];
  const lines = rows.map((r) => [
    // Market time with its offset ("14 Nov 2026, 11:48 GMT+3"), as on screen.
    csvTextCell(formatDateTime(r.createdAt, r.createdAt)),
    csvTextCell(r.driverName),
    csvCell(csvAmount(r, decimals)),
    csvTextCell(r.money?.currency ?? currency ?? ''),
    csvTextCell(csvType(r)),
    csvTextCell(paymentMethodText(r, t) ?? ''),
    csvTextCell(localisedNote(r, t) ?? ''),
    csvTextCell(rawStatusOf(r)),
    csvTextCell(r.adminName ?? ''),
    ...(withReference ? [csvTextCell(r.reference ?? ''), csvTextCell(r.id)] : []),
    ...(withKind ? [csvTextCell(csvKind(r))] : []),
  ].join(','));
  // The BOM is what tells Excel the file is UTF-8. Without it Excel on Windows
  // reads the bytes in the system code page and garbles every Arabic name.
  const csv  = '﻿' + [headers.join(','), ...lines].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url; a.download = 'wallet-transactions.csv'; a.click();
  URL.revokeObjectURL(url);
}

// ── Stat card ─────────────────────────────────────────────────────────────

/**
 * The trend chip, by its sign (FA-417): up green "+12%", down rose "−12%",
 * flat grey "0%". It was always green, up and "+", so a fall read "+-12%".
 */
function TrendChip({ trend }: { trend: number }) {
  const { locale } = useI18n();
  const up   = trend > 0;
  const down = trend < 0;
  const TrendIcon = up ? ArrowUp : down ? ArrowDown : Minus;
  return (
    <div className={cn(
      'mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold',
      up ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400'
        : down ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400'
        : 'bg-slate-100 text-slate-600 dark:bg-slate-500/15 dark:text-slate-300',
    )}>
      <TrendIcon className="h-3 w-3" />
      <span dir="ltr">{up ? '+' : down ? '−' : ''}{formatNumber(Math.abs(trend), locale)}%</span>
    </div>
  );
}

function StatCard({
  label, value, unit, subtitle, trend, iconBg, Icon, loading,
}: {
  label: string;
  value: string;
  unit?: string;
  subtitle?: React.ReactNode;
  /** Hidden when null or undefined — no trend is not a 0% trend. */
  trend?: number | null;
  iconBg: string;
  Icon: React.ElementType;
  loading?: boolean;
}) {
  return (
    <Card className="relative overflow-hidden p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {label}
          </p>
          {loading ? (
            <>
              <Skeleton className="mt-2 h-8 w-24" />
              <Skeleton className="mt-2 h-3 w-32" />
            </>
          ) : (
            <>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="text-[28px] font-bold leading-none tracking-tight text-slate-900 dark:text-slate-50">
                  {value}
                </span>
                {unit && (
                  <span className="text-sm font-medium text-slate-500 dark:text-slate-400">{unit}</span>
                )}
              </div>
              {trend != null && <TrendChip trend={trend} />}
              {subtitle && (
                <p className="mt-1.5 text-xs text-slate-400 dark:text-slate-500">{subtitle}</p>
              )}
            </>
          )}
        </div>
        <div className={cn('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-sm', iconBg)}>
          <Icon className="h-5 w-5" />
        </div>
      </div>
    </Card>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────

export default function WalletPage() {
  const { t, locale } = useI18n();
  const { formatMoney, currency, currencyDecimals } = useFleetContext();
  const { formatDateTime } = useMarketTime();

  // Data. Every filter is honoured server-side, so `served` — one page straight
  // from the paginator — is the whole story for the table.
  const [served, setServed] = useState<{ rows: WalletTransaction[]; total: number; lastPage: number }>(
    { rows: [], total: 0, lastPage: 1 },
  );
  const [stats, setStats] = useState<WalletStats | null>(null);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  /** The driver list has loaded at least once; until then its counts are unknown. */
  const [driversLoaded, setDriversLoaded] = useState(false);
  const [dataLoading, setDataLoading] = useState(true);
  const [truncated, setTruncated] = useState(false);
  const [exporting, setExporting] = useState(false);
  // A filter the endpoint refused, in its own words. An empty table for this
  // reason must not read as "this fleet has no such activity".
  const [filterError, setFilterError] = useState<string | null>(null);
  // The ledger refused with a 403: this account may not see it at all.
  const [forbidden, setForbidden] = useState(false);
  // The page of transactions could not be loaded (network, timeout, 5xx): said
  // as such, with Retry — never "No transactions found" (FA-413). Held as the
  // error itself so its lines follow the UI language.
  const [loadError, setLoadError] = useState<unknown>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // The CSV export failed for a reason other than a refused filter (FA-414).
  const [exportError, setExportError] = useState<unknown>(null);
  // Bumped by Refresh, which reads the stats and the driver roster again too.
  const [refreshKey, setRefreshKey] = useState(0);

  // Cancelling a pending top-up (FAQ-2). Nothing here remembers a status: a
  // cancelled or expired top-up whose payment still confirms becomes
  // `completed`, so every outcome ends by reading the ledger again.
  const adminId = useAuthStore((s) => s.user?.id) || undefined;
  const [cancelTarget, setCancelTarget] = useState<WalletTransaction | null>(null);
  const [cancelling, setCancelling]     = useState(false);
  const [cancelError, setCancelError]   = useState<string[] | null>(null);
  /** Rows the backend said are not this admin's to cancel (`404 topup_not_found`). */
  const [notCancellable, setNotCancellable] = useState<ReadonlySet<string>>(() => new Set());
  /** The cancel route is missing on this backend: no Cancel on any row. */
  const [cancelUnavailable, setCancelUnavailable] = useState(false);
  /** What the last cancel came to, said above the table until dismissed. */
  const [notice, setNotice] = useState<{ tone: 'success' | 'info'; text: string } | null>(null);

  // Filters
  const [fromDate, setFromDate] = useState(defaultFrom);
  const [toDate,   setToDate]   = useState(defaultTo);
  const [driverFilter, setDriverFilter] = useState('all');
  const [typeFilter,   setTypeFilter]   = useState<TransactionType | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<TransactionStatus | 'all'>('all');
  const [page, setPage] = useState(1);

  /**
   * The filters the endpoint understands, in its own vocabulary.
   *
   * All five map one-to-one now: the swap / fast-charge sub-kinds are resolved
   * server-side, so `type` is an exact filter across the whole set and every
   * request is true server-side pagination. `apiTransactionType` only ever
   * produces a value from the endpoint's own table — anything else is a 422.
   */
  const apiType = apiTransactionType(typeFilter);
  const query = useMemo(() => ({
    from:     fromDate || undefined,
    to:       toDate   || undefined,
    driverId: driverFilter !== 'all' ? driverFilter : undefined,
    status:   statusFilter !== 'all' ? statusFilter : undefined,
    type:     apiType,
  }), [fromDate, toDate, driverFilter, statusFilter, apiType]);

  // Stats and the driver roster are filter-independent, so they load once, and
  // again on Refresh.
  // Crucially the roster comes from the *drivers* endpoint: deriving it from
  // whatever transactions happened to be on screen meant a driver whose activity
  // fell past the cap could not be selected, while the dropdown looked complete.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [statsRes, driversRes] = await Promise.allSettled([
        walletApi.getStats(),
        driversApi.list(),
      ]);
      if (cancelled) return;
      if (statsRes.status === 'fulfilled') setStats(statsRes.value);
      else logger.error('[Wallet] Failed to load stats:', statsRes.reason);
      if (driversRes.status === 'fulfilled') {
        setDrivers(driversRes.value);
        setDriversLoaded(true);
      } else {
        logger.error('[Wallet] Failed to load drivers for the filter:', driversRes.reason);
      }
    })();
    return () => { cancelled = true; };
  }, [refreshKey]);

  // Anything that changes what should be on screen puts the table back into
  // loading; the fetch effect clears it. Declared first so it runs before it.
  useEffect(() => { setDataLoading(true); }, [query, page, reloadKey]);

  // One page per request, totals from the paginator — the server's filter is
  // exactly ours for every category, so nothing is refined here.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await walletApi.getTransactions({ ...query, perPage: PAGE_SIZE, page });
        if (cancelled) return;
        setServed({ rows: res.rows, total: res.page.total, lastPage: Math.max(1, res.page.lastPage) });
        setTruncated(false);
        setFilterError(null);
        setLoadError(null);
      } catch (err) {
        if (cancelled) return;
        logger.error('[Wallet] Failed to load transactions:', err);
        if (isForbiddenError(err)) setForbidden(true);
        // A refused filter says which parameter it refused — show that, not an
        // empty table that looks like an answer.
        const refused = walletFilterErrorFrom(err);
        setFilterError(refused?.message ?? null);
        // Anything else is a failed load, not an empty ledger.
        setLoadError(refused || isForbiddenError(err) ? null : err);
        setServed({ rows: [], total: 0, lastPage: 1 });
      } finally {
        if (!cancelled) setDataLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [query, page, reloadKey]);

  // Straight from the paginator: no local slice, no local filter.
  const { rows, total, lastPage: totalPages } = served;

  // The Reference column (FAQ-8) appears once the backend sends `reference`.
  // Until then the table has the columns it always had.
  const showReference = rows.some((tx) => tx.reference);
  const columnCount = showReference ? 9 : 8;

  // "Across N active drivers" (FAQ-9): counted exactly as the Drivers page
  // counts its Active Drivers card — drivers whose status is `active`, from the
  // same list — so the two pages cannot disagree. It was the stats endpoint's
  // own number, which read 0. Unknown until the list has loaded: the line is
  // then left out rather than showing a 0.
  const activeDrivers = driversLoaded ? drivers.filter((d) => d.status === 'active').length : null;

  const driverOptions = useMemo(() => [
    { value: 'all', label: t('wallet.allDrivers') },
    ...drivers.map((d) => ({ value: d.id, label: d.name })),
  ], [drivers, t]);

  /**
   * Export every row matching the current filters — not just the page on screen.
   * Walks the paginator, so the CSV is the ledger rather than a window onto it.
   */
  const handleExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const res = await walletApi.getAllTransactions(query);
      exportCsv(res.rows, currency, currencyDecimals, t, formatDateTime);
      if (res.truncated) setTruncated(true);
    } catch (err) {
      logger.error('[Wallet] CSV export failed:', err);
      const refused = walletFilterErrorFrom(err);
      setFilterError(refused?.message ?? null);
      // Anything but a refused filter used to fail silently (FA-414).
      if (!refused) setExportError(err);
    } finally {
      setExporting(false);
    }
  };

  const setFilter = <T,>(setter: (v: T) => void) => (v: T) => { setter(v); setPage(1); };

  /** Read everything on the page again: the ledger, the totals, the roster. */
  const refresh = () => {
    setRefreshKey((k) => k + 1);
    setReloadKey((k) => k + 1);
  };

  const closeCancel = () => {
    if (cancelling) return;
    setCancelTarget(null);
    setCancelError(null);
  };

  const handleCancelTopUp = async () => {
    if (!cancelTarget || cancelling) return;
    const target = cancelTarget;
    setCancelling(true);
    setCancelError(null);
    /** Close the dialog, say what happened, and read the ledger again. */
    const settle = (next: { tone: 'success' | 'info'; text: string }) => {
      setCancelTarget(null);
      setNotice(next);
      setReloadKey((k) => k + 1);
    };
    try {
      await walletApi.cancelTopUp(target.id);
      settle({ tone: 'success', text: t('wallet.cancelTopUpDone') });
    } catch (err) {
      const refusal = cancelTopUpRefusalFrom(err);
      if (!refusal) {
        // Anything else stays in the dialog, which stays open: retry or close.
        logger.error('[Wallet] Cancelling a top-up failed:', err);
        setCancelError([t('wallet.cancelTopUpFailed'), ...failureLines(err, t)]);
      } else if (refusal.kind === 'not_pending') {
        // It ended some other way first; `meta.status` says how.
        settle({
          tone: 'info',
          text: refusal.status
            ? t('wallet.cancelTopUpNotPending', { status: statusLabel(refusal.status, t) })
            : t('wallet.cancelTopUpNotPendingUnknown'),
        });
      } else if (refusal.kind === 'not_found') {
        setNotCancellable((ids) => new Set(ids).add(target.id));
        settle({ tone: 'info', text: t('wallet.cancelTopUpNotYours') });
      } else {
        // No such route on this backend: Cancel goes away for every row.
        setCancelUnavailable(true);
        settle({ tone: 'info', text: t('wallet.cancelTopUpUnavailable') });
      }
    } finally {
      setCancelling(false);
    }
  };

  if (forbidden) {
    return (
      <DashboardShell title={t('wallet.title')} subtitle={t('wallet.subtitle')}>
        <NoAccessState />
      </DashboardShell>
    );
  }

  return (
    <DashboardShell title={t('wallet.title')} subtitle={t('wallet.subtitle')}>

      {/* ── KPI cards ─────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          label={t('wallet.totalTopUps')}
          value={stats?.totalTopUps != null ? formatMoney(stats.totalTopUps, locale) : '—'}
          iconBg="bg-gradient-to-br from-emerald-400 to-emerald-600"
          Icon={TrendingUp}
          trend={stats?.topUpTrend}
          loading={dataLoading}
        />
        <StatCard
          label={t('wallet.totalSpent')}
          value={stats?.totalSpent != null ? formatMoney(stats.totalSpent, locale) : '—'}
          iconBg="bg-gradient-to-br from-rose-400 to-rose-600"
          Icon={ShoppingCart}
          subtitle={stats?.budgetUsedPercent != null
            ? t('wallet.ofBudget', { percent: formatNumber(stats.budgetUsedPercent, locale) })
            : undefined}
          loading={dataLoading}
        />
        <StatCard
          label={t('wallet.avgPerDriver')}
          value={stats?.avgPerDriver != null ? formatMoney(stats.avgPerDriver, locale) : '—'}
          iconBg="bg-gradient-to-br from-indigo-500 to-violet-600"
          Icon={Users2}
          subtitle={activeDrivers == null ? undefined
            : activeDrivers === 1 ? t('wallet.acrossOneDriver')
            : t('wallet.acrossDrivers', { count: activeDrivers })}
          loading={dataLoading}
        />
      </div>

      {/* ── Filters bar ───────────────────────────────────────────────── */}
      <Card className="mt-5 p-4">
        <div className="grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-end">

          {/* Date range */}
          <div className="grid grid-cols-2 items-end gap-2 sm:flex sm:w-auto">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{t('wallet.fromDate')}</label>
              <div className="relative">
                <Calendar className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => setFilter(setFromDate)(e.target.value)}
                  className="h-10 w-full rounded-xl border bg-white ps-9 pe-3 text-sm text-slate-700 outline-none transition-colors focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 dark:bg-slate-900/40 dark:text-slate-200"
                  style={{ borderColor: 'rgb(var(--border))' }}
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">{t('wallet.toDate')}</label>
              <div className="relative">
                <Calendar className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setFilter(setToDate)(e.target.value)}
                  className="h-10 w-full rounded-xl border bg-white ps-9 pe-3 text-sm text-slate-700 outline-none transition-colors focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 dark:bg-slate-900/40 dark:text-slate-200"
                  style={{ borderColor: 'rgb(var(--border))' }}
                />
              </div>
            </div>
          </div>

          {/* Driver */}
          <div className="w-full sm:w-auto sm:min-w-[160px]">
            <label className="mb-1 block text-xs font-medium text-slate-500">{t('wallet.driver')}</label>
            <Select
              value={driverFilter}
              onChange={(e) => setFilter(setDriverFilter)(e.target.value)}
              options={driverOptions}
              className="w-full"
            />
          </div>

          {/* Type */}
          <div className="w-full sm:w-auto sm:min-w-[140px]">
            <label className="mb-1 block text-xs font-medium text-slate-500">{t('wallet.type')}</label>
            <Select
              value={typeFilter}
              onChange={(e) => setFilter(setTypeFilter)(e.target.value as TransactionType | 'all')}
              options={[
                { value: 'all',          label: t('wallet.allTypes') },
                { value: 'top_up',       label: t('wallet.typeTopUp') },
                { value: 'fast_charge',  label: t('wallet.typeFastCharge') },
                { value: 'battery_swap', label: t('wallet.typeBatterySwap') },
                { value: 'refund',       label: t('wallet.typeRefund') },
              ]}
              className="w-full"
            />
          </div>

          {/* Status */}
          <div className="w-full sm:w-auto sm:min-w-[140px]">
            <label className="mb-1 block text-xs font-medium text-slate-500">{t('wallet.status')}</label>
            <Select
              value={statusFilter}
              onChange={(e) => setFilter(setStatusFilter)(e.target.value as TransactionStatus | 'all')}
              options={[
                { value: 'all',       label: t('wallet.allStatuses') },
                { value: 'completed', label: t('wallet.statusCompleted') },
                { value: 'pending',   label: t('wallet.statusPending') },
                { value: 'failed',    label: t('wallet.statusFailed') },
                { value: 'cancelled', label: t('wallet.statusCancelled') },
              ]}
              className="w-full"
            />
          </div>

          <div className="flex w-full gap-2 sm:ms-auto sm:w-auto">
            {/* Refresh — a pending, expired or cancelled top-up can still change
                (a late payment is credited), and nothing on this page polls. */}
            <Button
              variant="outline"
              leftIcon={<RefreshCw className={cn('h-4 w-4', dataLoading && 'animate-spin')} />}
              onClick={refresh}
              disabled={dataLoading}
              className="flex-1 sm:flex-none"
            >
              {t('wallet.refresh')}
            </Button>
            {/* Export — walks every page, so it exports the ledger, not the view */}
            <Button
              variant="primary"
              leftIcon={<Download className="h-4 w-4" />}
              onClick={handleExport}
              isLoading={exporting}
              className="flex-1 sm:flex-none"
            >
              {t('wallet.exportCsv')}
            </Button>
          </div>
        </div>

        {/* Fleet-funded top-ups never earn a bonus (decided rule). Bonus rows can
            still appear here from drivers' own top-ups; this line no longer claims
            which filter lists them (FA-430). */}
        <p className="mt-2 flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-slate-500">
          <Info className="h-3 w-3 shrink-0" />
          {t('wallet.fleetTopUpsNoBonus')}
        </p>

        {/* A filter the endpoint refused, in its own words. Without this the
            operator reads "no transactions" as an answer about their fleet. */}
        {filterError && (
          <p className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <span className="font-semibold">{t('wallet.filterRejected')}</span> {filterError}
            </span>
          </p>
        )}

        {/* The export failed, and why — never a button that silently did nothing. */}
        {exportError != null && (
          <LoadError
            className="mt-3"
            title={t('wallet.exportFailed')}
            lines={failureLines(exportError, t)}
            onRetry={() => { void handleExport(); }}
            retrying={exporting}
          />
        )}

        {/* A capped result must say so — a short export that looks complete is
            the exact failure this page had. */}
        {truncated && (
          <p className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {t('wallet.resultTruncated')}
          </p>
        )}

        {/* What the last Cancel came to. The table below has been read again. */}
        {notice && (
          <div
            role="status"
            className={cn(
              'mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs',
              notice.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300'
                : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300',
            )}
          >
            {notice.tone === 'success'
              ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              : <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <span className="min-w-0 flex-1">{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
              aria-label={t('common.close')}
              title={t('common.close')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </Card>

      {/* ── Transaction table ─────────────────────────────────────────── */}
      <Card className="mt-5 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr
                className="border-b text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 rtl:text-right"
                style={{ borderColor: 'rgb(var(--border))' }}
              >
                <th className="px-5 py-4">{t('wallet.date')}</th>
                {showReference && <th className="px-5 py-4">{t('wallet.reference')}</th>}
                <th className="px-5 py-4">{t('wallet.driver')}</th>
                <th className="px-5 py-4">{t('wallet.amount')}</th>
                <th className="px-5 py-4">{t('wallet.type')}</th>
                <th className="px-5 py-4">{t('wallet.paymentMethod')}</th>
                <th className="px-5 py-4">{t('wallet.note')}</th>
                <th className="px-5 py-4">{t('wallet.status')}</th>
                <th className="px-5 py-4">{t('wallet.admin')}</th>
              </tr>
            </thead>
            <tbody>
              {dataLoading ? (
                Array.from({ length: PAGE_SIZE }).map((_, i) => (
                  <tr key={i} style={{ borderBottom: '1px solid rgb(var(--border))' }}>
                    {Array.from({ length: columnCount }).map((__, j) => (
                      <td key={j} className="px-5 py-4">
                        <Skeleton className="h-4 w-full" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : loadError != null ? (
                <tr>
                  <td colSpan={columnCount} className="px-5 py-8">
                    <LoadError
                      title={t('wallet.loadFailed')}
                      lines={failureLines(loadError, t)}
                      onRetry={() => setReloadKey((k) => k + 1)}
                      retrying={dataLoading}
                    />
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={columnCount} className="px-5 py-16 text-center">
                    <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
                      {t('wallet.noTransactions')}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">{t('wallet.noTransactionsHint')}</p>
                  </td>
                </tr>
              ) : (
                rows.map((tx) => {
                  const StatusIcon = STATUS_ICON[tx.status] ?? HelpCircle;
                  // Direction, never the sign. A debit is a positive amount with
                  // type "debit" — reading `amount >= 0` painted every debit
                  // green as if it were a credit. An unknown direction is
                  // neutral: grey, no sign (FA-411).
                  const isCredit   = tx.direction === 'in';
                  const isDebit    = tx.direction === 'out';
                  const payment    = paymentMethodText(tx, t);
                  const offerCancel = !cancelUnavailable && !notCancellable.has(tx.id) && canOfferCancel(tx, adminId);
                  return (
                    <tr
                      key={tx.id}
                      className="border-b transition-colors hover:bg-slate-50/60 dark:hover:bg-slate-800/40"
                      style={{ borderColor: 'rgb(var(--border))' }}
                    >
                      <td className="whitespace-nowrap px-5 py-4 text-slate-600 dark:text-slate-300">
                        {/* An English date inside an RTL row reorders ("Oct 2026, 15:00 02")
                            unless it is isolated as LTR. */}
                        <span dir="ltr">{formatDateTime(tx.createdAt)}</span>
                      </td>
                      {/* The reference the driver's app shows first, our own id
                          under it. A row without one shows its id alone. */}
                      {showReference && (
                        <td className="whitespace-nowrap px-5 py-4">
                          {tx.reference ? (
                            <>
                              <span dir="ltr" className="block font-mono text-[13px] font-semibold text-slate-800 dark:text-slate-100">{tx.reference}</span>
                              <span dir="ltr" className="block text-[11px] text-slate-400" title={t('common.internalId')}>#{tx.id}</span>
                            </>
                          ) : (
                            <span dir="ltr" className="text-slate-500 dark:text-slate-400" title={t('common.internalId')}>#{tx.id}</span>
                          )}
                        </td>
                      )}
                      <td className="px-5 py-4 font-medium text-slate-900 dark:text-slate-100">
                        {tx.driverName}
                      </td>
                      <td className={cn(
                        'px-5 py-4 font-bold tabular-nums',
                        isCredit ? 'text-emerald-600 dark:text-emerald-400'
                          : isDebit ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-600 dark:text-slate-300',
                      )}>
                        {/* `amount` is a magnitude; the sign is the direction's. */}
                        <span dir="ltr">{isCredit ? '+' : isDebit ? '−' : ''}{formatMoney(tx.amount, locale)}</span>
                      </td>
                      <td className="px-5 py-4">
                        <span className={cn(
                          'inline-flex items-center rounded-md px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide',
                          typeClass(tx),
                        )}>
                          {typeLabel(tx, t)}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-slate-600 dark:text-slate-300">
                        {/* "VISA •••• 0010" stays in card order in Arabic too. */}
                        {payment != null
                          ? <span dir={tx.paymentMethod?.kind === 'card' ? 'ltr' : undefined} className="whitespace-nowrap">{payment}</span>
                          : <span className="text-slate-300 dark:text-slate-600">—</span>}
                      </td>
                      <td className="px-5 py-4 italic text-slate-500 dark:text-slate-400">
                        {noteText(tx, t) ?? <span className="not-italic text-slate-300 dark:text-slate-600">—</span>}
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                          <div className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium', STATUS_CLASS[tx.status] ?? STATUS_CLASS.unknown)}>
                            <StatusIcon className="h-4 w-4" />
                            {statusLabel(tx, t)}
                          </div>
                          {/* Only on a pending top-up; asks first (FAQ-2). */}
                          {offerCancel && (
                            <button
                              type="button"
                              onClick={() => { setCancelError(null); setCancelTarget(tx); }}
                              className="rounded-md border border-rose-200 px-2 py-0.5 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10"
                              aria-label={t('wallet.cancelTopUpConfirm')}
                              title={t('wallet.cancelTopUpConfirm')}
                            >
                              {t('common.cancel')}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-4 text-slate-600 dark:text-slate-300">
                        {tx.adminName ?? <span className="text-slate-300 dark:text-slate-600">—</span>}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {total > 0 && (
          <div
            className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-3"
            style={{ borderColor: 'rgb(var(--border))' }}
          >
            {/* `total` is the paginator's own count across every page, not the
                length of what happens to be loaded. */}
            <p className="text-xs text-slate-500">
              {t('wallet.showing', { count: rows.length, total })}
            </p>
            <Pagination currentPage={page} totalPages={totalPages} onChange={setPage} />
          </div>
        )}
      </Card>

      {/* ── Payment settings: billing address (Jordan) + saved cards ── */}
      <PaymentSettings />

      {/* Cancel a pending top-up. A refusal other than the three the backend
          documents stays in the dialog, which stays open. */}
      <ConfirmDeleteDialog
        open={cancelTarget !== null}
        onClose={closeCancel}
        onConfirm={() => { void handleCancelTopUp(); }}
        isLoading={cancelling}
        error={cancelError}
        title={t('wallet.cancelTopUpTitle')}
        description={cancelTarget
          ? t('wallet.cancelTopUpDescription', {
              amount: bidiIsolate(formatMoney(cancelTarget.amount, locale)),
              driver: bidiIsolate(cancelTarget.driverName || '—'),
            })
          : undefined}
        confirmLabel={t('wallet.cancelTopUpConfirm')}
        cancelLabel={t('wallet.cancelTopUpKeep')}
      />

    </DashboardShell>
  );
}
