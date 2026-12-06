'use client';

import { useState } from 'react';
import { Pencil, IdCard, FileText, Hash, Wallet, ShieldX, ShieldCheck, Bike, UserCheck, UserX } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog, type ConfirmTone } from '@/components/ui/ConfirmDialog';
import { StatusPill } from '@/components/ui/StatusPill';
import { useI18n } from '@/i18n/I18nProvider';
import { useVehicleTerm } from '@/hooks/useVehicleTerm';
import { failureLines } from '@/lib/api-errors';
import { cn } from '@/lib/cn';
import { bidiIsolate, ltrIsolate } from '@/lib/format';
import type { Driver, DocumentStatus } from '@/types';
import type { LucideIcon } from 'lucide-react';
import { useFleetContext } from '@/hooks/useFleetContext';

interface DriversTableProps {
  drivers: Driver[];
  /** Said in the table's body when `drivers` is empty, instead of a bare header. */
  emptyMessage?: string;
  onEdit?: (driver: Driver) => void;
  onTopUp?: (driver: Driver) => void;
  /** Throws when the backend refuses; the table then says why (FA-210). */
  onToggleStatus?: (driver: Driver) => Promise<void>;
  /** Throws when the backend refuses; the table then says why (FA-210). */
  onBlockToggle?: (driver: Driver) => Promise<void>;
  onAssignMotorcycle?: (driver: Driver) => void;
}

function walletBalanceColor(balance: number): string {
  if (balance > 50) return 'text-emerald-600 dark:text-emerald-400';
  if (balance >= 10) return 'text-amber-500 dark:text-amber-400';
  return 'text-rose-600 dark:text-rose-400';
}

// ── Document status dot ────────────────────────────────────────────────────

const DOC_DOT: Record<DocumentStatus, string> = {
  not_uploaded: 'bg-slate-300 dark:bg-slate-600',
  pending:      'bg-amber-400',
  verified:     'bg-emerald-500',
  rejected:     'bg-rose-500',
};

const DOC_LABEL_KEY: Record<DocumentStatus, string> = {
  not_uploaded: 'drivers.docNotUploaded',
  pending:      'drivers.docPending',
  verified:     'drivers.docVerified',
  rejected:     'drivers.docRejected',
};

function DocDot({
  status, Icon, label,
}: {
  status: DocumentStatus;
  Icon: React.ElementType;
  label: string;
}) {
  const { t } = useI18n();
  return (
    <span
      title={`${label}: ${t(DOC_LABEL_KEY[status])}`}
      className={cn(
        'inline-flex h-6 w-6 items-center justify-center rounded-full text-white transition-transform hover:scale-110',
        DOC_DOT[status]
      )}
    >
      <Icon className="h-3 w-3" />
    </span>
  );
}

function DocsCount(driver: Driver) {
  const docs = driver.documents;
  const all = [docs.license.status, docs.customsCard.status, docs.plate.status];
  const verified = all.filter((s) => s === 'verified').length;
  return { verified, total: 3 };
}

// ── Status changes ─────────────────────────────────────────────────────────

/** The four status changes an operator can make from a row. */
type StatusAction = 'activate' | 'deactivate' | 'block' | 'unblock';

/**
 * One confirmation for all four (FAQ-3). They used to differ: deactivate and
 * block asked first, each in its own words, while activate and unblock ran on
 * the click with no question and no word afterwards. Every one now opens the
 * same dialog: a title naming the action and the driver, one line on what
 * happens, and a confirm button coloured by what the action takes away.
 */
const STATUS_ACTIONS: Record<StatusAction, {
  titleKey: string;
  descriptionKey: string;
  confirmKey: string;
  failedKey: string;
  tone: ConfirmTone;
  Icon: LucideIcon;
}> = {
  activate: {
    titleKey: 'drivers.confirmActivateTitle',
    descriptionKey: 'drivers.confirmActivateDescription',
    confirmKey: 'drivers.activate',
    failedKey: 'drivers.activateFailed',
    tone: 'neutral',
    Icon: UserCheck,
  },
  deactivate: {
    titleKey: 'drivers.confirmDeactivateTitle',
    descriptionKey: 'drivers.confirmDeactivateDescription',
    confirmKey: 'drivers.deactivate',
    failedKey: 'drivers.deactivateFailed',
    tone: 'caution',
    Icon: UserX,
  },
  block: {
    titleKey: 'drivers.confirmBlockTitle',
    descriptionKey: 'drivers.confirmBlockDescription',
    confirmKey: 'drivers.block',
    failedKey: 'drivers.blockFailed',
    tone: 'danger',
    Icon: ShieldX,
  },
  unblock: {
    titleKey: 'drivers.confirmUnblockTitle',
    descriptionKey: 'drivers.confirmUnblockDescription',
    confirmKey: 'drivers.unblock',
    failedKey: 'drivers.unblockFailed',
    tone: 'neutral',
    Icon: ShieldCheck,
  },
};

// ── Table ──────────────────────────────────────────────────────────────────

export function DriversTable({ drivers, emptyMessage, onEdit, onTopUp, onToggleStatus, onBlockToggle, onAssignMotorcycle }: DriversTableProps) {
  const { t, locale } = useI18n();
  const { tv } = useVehicleTerm();
  const { formatMoney, currencyStatus } = useFleetContext();

  // The status change awaiting its confirmation, whether it is running, and
  // why the backend refused it. A refusal is shown inside the dialog, which
  // stays open: it used to vanish, and the dialog closed as if the driver had
  // been blocked (FA-210).
  const [confirmAction, setConfirmAction] = useState<{ driver: Driver; action: StatusAction } | null>(null);
  const [running, setRunning] = useState(false);
  const [confirmError, setConfirmError] = useState<string[] | null>(null);

  const ask = (driver: Driver, action: StatusAction) => {
    setConfirmError(null);
    setConfirmAction({ driver, action });
  };

  const handleConfirm = async () => {
    if (!confirmAction || running) return;
    const { driver, action } = confirmAction;
    const run = action === 'activate' || action === 'deactivate' ? onToggleStatus : onBlockToggle;
    if (!run) return;
    setRunning(true);
    setConfirmError(null);
    try {
      await run(driver);
      setConfirmAction(null);
    } catch (err) {
      // What failed, then why, in the backend's words when it wrote some.
      setConfirmError([
        t(STATUS_ACTIONS[action].failedKey, { name: bidiIsolate(driver.name) }),
        ...failureLines(err, t),
      ]);
    } finally {
      setRunning(false);
    }
  };

  const closeConfirm = () => {
    if (running) return;
    setConfirmAction(null);
    setConfirmError(null);
  };

  const confirmConfig = confirmAction ? STATUS_ACTIONS[confirmAction.action] : null;

  return (
    <>
    <Card className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr
              className="border-b text-left text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 rtl:text-right"
              style={{ borderColor: 'rgb(var(--border))' }}
            >
              <th className="px-5 py-4">{t('drivers.driverId')}</th>
              <th className="px-5 py-4">{t('drivers.name')}</th>
              <th className="px-5 py-4">{t('drivers.phone')}</th>
              <th className="px-5 py-4">{tv('drivers.vehicles')}</th>
              <th className="px-5 py-4">{t('drivers.status')}</th>
              <th className="px-5 py-4">{t('drivers.documents')}</th>
              <th className="px-5 py-4">{t('drivers.walletBalance')}</th>
              <th className="px-5 py-4">{t('drivers.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {drivers.length === 0 && (
              <tr>
                <td colSpan={8} className="px-5 py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                  {emptyMessage ?? t('common.noData')}
                </td>
              </tr>
            )}
            {drivers.map((d) => {
              const { verified, total } = DocsCount(d);
              const isBlocked = d.status === 'blocked';

              return (
                <tr
                  key={d.id}
                  className="border-b transition-colors hover:bg-slate-50/60 dark:hover:bg-slate-800/40"
                  style={{ borderColor: 'rgb(var(--border))' }}
                >
                  {/* Ids, phones and plates are left-to-right tokens: in Arabic
                      "+962…" would otherwise render as "…962+". */}
                  <td className="px-5 py-4 font-medium text-slate-700 dark:text-slate-200">
                    <span dir="ltr">#{d.id}</span>
                  </td>
                  <td className="px-5 py-4 text-slate-900 dark:text-slate-100">{d.name}</td>
                  <td className="px-5 py-4 text-slate-600 dark:text-slate-300"><span dir="ltr">{d.phone}</span></td>
                  <td className="px-5 py-4 text-slate-600 dark:text-slate-300">
                    {d.assignedMotorcyclePlate || d.assignedMotorcycleId || d.vehicleModel ? (
                      <div className="flex items-center gap-1.5">
                        <Bike className="h-3.5 w-3.5 text-slate-400" />
                        <div className="min-w-0 leading-tight">
                          <p className="truncate font-medium text-slate-700 dark:text-slate-200">
                            {d.assignedMotorcyclePlate != null || d.assignedMotorcycleId
                              ? <span dir="ltr">{d.assignedMotorcyclePlate ?? `#${d.assignedMotorcycleId}`}</span>
                              : d.vehicleModel}
                          </p>
                          {d.vehicleModel && (d.assignedMotorcyclePlate || d.assignedMotorcycleId) && (
                            <p className="truncate text-[10px] text-slate-400">{d.vehicleModel}</p>
                          )}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">{tv('drivers.noMotorcycleAssigned')}</span>
                    )}
                  </td>
                  <td className="px-5 py-4">
                    <StatusPill status={d.status} type="driver" />
                  </td>

                  {/* Documents column */}
                  <td className="px-5 py-4">
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <DocDot status={d.documents.license.status}    Icon={IdCard}   label={t('drivers.drivingLicense')} />
                        <DocDot status={d.documents.customsCard.status} Icon={FileText} label={t('drivers.customsCard')} />
                        <DocDot status={d.documents.plate.status}       Icon={Hash}     label={tv('drivers.licensePlate')} />
                      </div>
                      <span className="text-[10px] tabular-nums text-slate-400">
                        {t('drivers.docsVerifiedCount', { count: ltrIsolate(`${verified}/${total}`) })}
                      </span>
                    </div>
                  </td>

                  {/* Wallet balance column */}
                  <td className="px-5 py-4">
                    <span className={cn(
                      'font-bold tabular-nums text-sm',
                      // No balance on screen yet — a red/green tint would imply a
                      // judgment about a value we are not showing.
                      currencyStatus === 'pending'
                        ? 'text-slate-400 dark:text-slate-500'
                        : walletBalanceColor(d.walletBalance),
                    )}>
                      {formatMoney(d.walletBalance, locale)}
                    </span>
                  </td>

                  {/* Actions column */}
                  <td className="px-5 py-4">
                    <div className="flex items-center gap-1.5">

                      {/* Active ↔ Inactive toggle switch — for active and
                          inactive drivers only. On a pending driver it would be
                          an approval, which belongs to VEGO (FA-203, FA-211);
                          a blocked driver has Unblock. The spacer keeps the
                          other actions aligned. */}
                      {onToggleStatus && d.status !== 'active' && d.status !== 'inactive' && (
                        <span className="inline-block h-5 w-9 shrink-0" aria-hidden />
                      )}
                      {onToggleStatus && (d.status === 'active' || d.status === 'inactive') && (
                        <button
                          type="button"
                          onClick={() => ask(d, d.status === 'active' ? 'deactivate' : 'activate')}
                          title={d.status === 'active' ? t('drivers.deactivate') : t('drivers.activate')}
                          aria-label={d.status === 'active' ? t('drivers.deactivate') : t('drivers.activate')}
                          className={cn(
                            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent',
                            'transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-1',
                            d.status === 'active'
                              ? 'bg-emerald-500 hover:bg-emerald-600'
                              : 'bg-slate-300 hover:bg-slate-400 dark:bg-slate-600 dark:hover:bg-slate-500',
                          )}
                        >
                          <span
                            className={cn(
                              'pointer-events-none inline-flex h-4 w-4 items-center justify-center rounded-full bg-white shadow transition-transform duration-200',
                              // Mirrored in RTL, where the track starts on the right (FA-222).
                              d.status === 'active' ? 'translate-x-4 rtl:-translate-x-4' : 'translate-x-0',
                            )}
                          />
                        </button>
                      )}

                      {/* Edit */}
                      <button
                        type="button"
                        onClick={() => onEdit?.(d)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-blue-600 transition-colors hover:bg-blue-50 dark:hover:bg-blue-500/10"
                        aria-label={t('common.edit')}
                        title={t('common.edit')}
                      >
                        <Pencil className="h-4 w-4" />
                      </button>

                      {/* Assign / change motorcycle */}
                      {onAssignMotorcycle && (
                        <button
                          type="button"
                          onClick={() => onAssignMotorcycle(d)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-indigo-600 transition-colors hover:bg-indigo-50 dark:hover:bg-indigo-500/10"
                          aria-label={d.assignedMotorcycleId ? tv('drivers.changeMotorcycleAction') : tv('drivers.assignMotorcycleAction')}
                          title={d.assignedMotorcycleId ? tv('drivers.changeMotorcycleAction') : tv('drivers.assignMotorcycleAction')}
                        >
                          <Bike className="h-4 w-4" />
                        </button>
                      )}

                      {/* Top-up wallet */}
                      <button
                        type="button"
                        onClick={() => onTopUp?.(d)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-emerald-600 transition-colors hover:bg-emerald-50 dark:hover:bg-emerald-500/10"
                        aria-label={t('drivers.topUp')}
                        title={t('drivers.topUp')}
                      >
                        <Wallet className="h-4 w-4" />
                      </button>

                      {/* Block / Unblock */}
                      {onBlockToggle && (
                        <button
                          type="button"
                          onClick={() => ask(d, isBlocked ? 'unblock' : 'block')}
                          title={isBlocked ? t('drivers.unblock') : t('drivers.block')}
                          aria-label={isBlocked ? t('drivers.unblock') : t('drivers.block')}
                          className={cn(
                            'inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors',
                            isBlocked
                              ? 'text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-500/10'
                              : 'text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10',
                          )}
                        >
                          {isBlocked ? <ShieldCheck className="h-4 w-4" /> : <ShieldX className="h-4 w-4" />}
                        </button>
                      )}

                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>

    <ConfirmDialog
      open={!!confirmAction}
      onClose={closeConfirm}
      onConfirm={() => { void handleConfirm(); }}
      isLoading={running}
      error={confirmError}
      tone={confirmConfig?.tone}
      icon={confirmConfig ? <confirmConfig.Icon className="h-6 w-6" /> : undefined}
      title={confirmAction && confirmConfig
        ? t(confirmConfig.titleKey, { name: bidiIsolate(confirmAction.driver.name) })
        : ''}
      description={confirmConfig ? t(confirmConfig.descriptionKey) : undefined}
      confirmLabel={confirmConfig ? t(confirmConfig.confirmKey) : ''}
    />
    </>
  );
}
