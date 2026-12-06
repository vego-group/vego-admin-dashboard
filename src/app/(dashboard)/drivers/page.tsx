'use client';

import { useEffect, useMemo, useState } from 'react';
import { Bike, Clock, UserX, Ban, Search, Plus } from 'lucide-react';
import { DashboardShell } from '@/components/layout/DashboardShell';
import { MetricCard } from '@/components/dashboard/MetricCard';
import { DriversTable } from '@/components/drivers/DriversTable';
import { DocumentUploadError, DriverFormModal, type DriverFormValues } from '@/components/drivers/DriverFormModal';
import { TopUpModal } from '@/components/drivers/TopUpModal';
import { AssignMotorcycleModal } from '@/components/drivers/AssignMotorcycleModal';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { Pagination } from '@/components/ui/Pagination';
import { SuccessDialog } from '@/components/ui/SuccessDialog';
import { NoAccessState } from '@/components/ui/NoAccessState';
import { LoadError } from '@/components/ui/LoadError';
import { useI18n } from '@/i18n/I18nProvider';
import { useVehicleTerm } from '@/hooks/useVehicleTerm';
import { useCountries } from '@/hooks/useCountries';
import { useFleetContext } from '@/hooks/useFleetContext';
import { driversApi, fleetApi } from '@/lib/api';
import { failureLines, isForbiddenError } from '@/lib/api-errors';
import { toE164 } from '@/lib/country';
import { cleanDriverName } from '@/lib/driver-name';
import { bidiIsolate, ltrIsolate } from '@/lib/format';
import { useToastStore } from '@/store/toast';
import type { CancelledSessions, DialCode, Driver, DriverStatus, Vehicle } from '@/types';
import { logger } from '@/lib/logger';

type TabValue = 'all' | DriverStatus;
type SortValue = 'newest' | 'oldest';
type FormMode = { kind: 'closed' } | { kind: 'add' } | { kind: 'edit'; driver: Driver };

/**
 * Creation order for a driver, as a sortable number.
 *
 * `GET /fleet-admin/drivers` returns no `created_at`, so the autoincrement id is
 * the ordering key — it *is* creation order, by construction. `createdAt` is
 * preferred the moment the backend starts sending it. Non-numeric ids (fixtures
 * like 'Driv-1001') fall back to 0 and keep their incoming relative order,
 * because the sort below is stable.
 */
function recencyKey(d: Driver): number {
  if (d.createdAt) {
    const ms = Date.parse(d.createdAt);
    if (Number.isFinite(ms)) return ms;
  }
  const id = Number(d.id);
  return Number.isFinite(id) ? id : 0;
}

/**
 * The driver without its document image links. Those are signed and expire 15
 * minutes after they are issued, so the list keeps none: the edit form fetches
 * fresh ones each time it opens.
 */
function withoutDocumentLinks(driver: Driver): Driver {
  const { license, plate } = driver.documents;
  return {
    ...driver,
    documents: {
      ...driver.documents,
      license: { ...license, fileUrl: undefined, backFileUrl: undefined },
      plate:   { ...plate, fileUrl: undefined },
    },
  };
}

export default function DriversPage() {
  const { t } = useI18n();
  const { tv } = useVehicleTerm();
  const showToast = useToastStore((s) => s.show);

  // A driver is created in the fleet's country — fleets do not span countries —
  // so the dial code that builds the E.164 number comes from the fleet profile.
  const { isoCountryCode: fleetIso } = useFleetContext();
  const { byIso } = useCountries();
  const fleetDialCode: DialCode | undefined = byIso(fleetIso)?.dialCode;

  // Data
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [motorcycles, setMotorcycles] = useState<Vehicle[]>([]);
  const [loading, setLoading] = useState(true);
  const [forbidden, setForbidden] = useState(false);
  /**
   * Why the last load failed, shown with a Retry. A failure used to be only
   * logged, so the page read as "no drivers" with a row of 0s (FA-209).
   */
  const [loadError, setLoadError] = useState<unknown>(undefined);
  /** The drivers have loaded at least once; until then the counts are unknown. */
  const [loaded, setLoaded] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // Filters
  const [tab, setTab] = useState<TabValue>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortValue>('newest');
  const [page, setPage] = useState(1);

  // Modals
  const [formMode, setFormMode] = useState<FormMode>({ kind: 'closed' });
  const [driverToTopUp, setDriverToTopUp] = useState<Driver | null>(null);
  const [driverToAssign, setDriverToAssign] = useState<Driver | null>(null);
  const [successDialog, setSuccessDialog] = useState<
    | { kind: 'added' }
    | { kind: 'updated' }
    | { kind: 'statusChanged'; title: string; description: string }
    | null
  >(null);

  // Initial load
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        // Motorcycles power the assignment picker; a failure there shouldn't hide drivers.
        const [driverData, motorcycleData] = await Promise.all([
          driversApi.list(),
          fleetApi.list().catch((err) => {
            logger.error('[Drivers] Failed to load motorcycles for assignment:', err);
            return [] as Vehicle[];
          }),
        ]);
        if (!cancelled) {
          setDrivers(driverData.map(withoutDocumentLinks));
          setMotorcycles(motorcycleData);
          setLoadError(undefined);
          setLoaded(true);
        }
      } catch (err) {
        logger.error('[Drivers] Failed to load data:', err);
        if (cancelled) return;
        if (isForbiddenError(err)) setForbidden(true);
        else setLoadError(err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [reloadKey]);

  const PAGE_SIZE = 10;

  const filtered = useMemo(() => {
    let result = drivers;
    if (tab !== 'all') result = result.filter((d) => d.status === tab);
    if (query) {
      const q = query.toLowerCase();
      result = result.filter(
        (d) => d.name.toLowerCase().includes(q) || d.id.toLowerCase().includes(q)
      );
    }
    // The dropdown used to set state nobody read, so the list never reordered.
    // Copy before sorting — `result` can still be the `drivers` array itself.
    const dir = sort === 'oldest' ? 1 : -1;
    return [...result].sort((a, b) => dir * (recencyKey(a) - recencyKey(b)));
  }, [drivers, tab, query, sort]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  // Never past the last page: a search, a status change or a removed driver can
  // shrink the list under the page the operator is on, which used to leave an
  // empty table with the pager hidden (FA-214).
  const currentPage = Math.min(page, totalPages);
  const paginated  = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  // ----- Handlers -----------------------------------------------------------

  /**
   * Upload licence/plate images if the form selected any; returns updated docs.
   *
   * Runs after the driver itself is saved. A refused upload throws
   * {@link DocumentUploadError} carrying that driver's id: the form stays open
   * with the API's reason, and saving again retries against the same driver.
   */
  const uploadDocsIfAny = async (driverId: string, values: DriverFormValues) => {
    // "No licence" uploads no licence images or details, even ones picked
    // before the operator switched to it (FA-212).
    const withLicense  = values.hasLicense;
    const licenseFront = withLicense ? values.licenseFrontFile : null;
    const licenseBack  = withLicense ? values.licenseBackFile : null;
    if (!licenseFront && !licenseBack && !values.plateImageFile) return null;
    try {
      return await driversApi.uploadDocuments(driverId, {
        licenseFront,
        licenseBack,
        licenseNumber: withLicense ? values.licenseNumber || undefined : undefined,
        licenseExpiry: withLicense ? values.licenseExpiry || undefined : undefined,
        plateImage:    values.plateImageFile,
        plateNumber:   values.plateNumber || undefined,
      });
    } catch (err) {
      logger.warn('[Drivers] Document upload failed:', err);
      throw new DocumentUploadError(driverId, err);
    }
  };

  const handleAddSubmit = async (values: DriverFormValues) => {
    const created = await driversApi.create({
      // Trimmed as the form checked it (see @/lib/driver-name).
      name: cleanDriverName(values.fullName),
      // Full E.164 plus the dial code, instead of the old hardcoded '966' + phone.
      phone: toE164(values.phone, fleetDialCode),
      dialCode: fleetDialCode,
      email: values.email || undefined,
      address: values.address || undefined,
      city: values.city || undefined,
      documents: {
        license: {
          status: values.licenseFrontName ? 'pending' : 'not_uploaded',
          hasLicense: values.hasLicense,
          // "No licence" sends no licence details, whatever was typed before
          // switching to it (FA-212).
          number: values.hasLicense ? values.licenseNumber || undefined : undefined,
          expiryDate: values.hasLicense ? values.licenseExpiry || undefined : undefined,
        },
        customsCard: { status: 'not_uploaded' },
        plate: {
          status: values.plateImageName ? 'pending' : 'not_uploaded',
          number: values.plateNumber || undefined,
        },
      },
    });
    // The driver exists from here on, whatever the upload does.
    setDrivers((prev) => [withoutDocumentLinks(created), ...prev]);
    const docs = await uploadDocsIfAny(created.id, values);
    if (docs) {
      setDrivers((prev) => prev.map((d) => (
        d.id === created.id
          ? withoutDocumentLinks({ ...d, documents: { ...d.documents, license: docs.license, plate: docs.plate } })
          : d
      )));
    }
    setSuccessDialog({ kind: 'added' });
  };

  const handleEditSubmit = async (values: DriverFormValues, driverId?: string) => {
    if (!driverId) return;

    // A refused save throws, and the form stays open with the backend's reason
    // and the operator's edits (FA-201).
    //
    // On edit, `''` is a deliberate clear and must reach the request body — the
    // `|| undefined` that create uses would turn it back into "not supplied" and
    // the old value would survive. `driversApi.update` guards on `!== undefined`.
    // `name` and `phone` are the exceptions: they are not clearable, the form
    // will not submit either one blank, and a blank would be a 422 by name.
    const updated = await driversApi.update(driverId, {
      name: cleanDriverName(values.fullName),
      phone: toE164(values.phone, fleetDialCode),
      dialCode: fleetDialCode,
      email: values.email.trim(),
      address: values.address.trim(),
      city: values.city.trim(),
      // Licence expiry and plate number are text fields on this form; they must
      // be sent whether or not the operator also picked a new image.
      documents: {
        license: {
          status:     'not_uploaded',
          hasLicense: values.hasLicense,
          // With "No licence", has_license says so and the licence details on
          // the server are left alone (`undefined`), not wiped: a reviewed
          // licence document is not this form's to delete (FA-212).
          number:     values.hasLicense ? values.licenseNumber.trim() : undefined,
          expiryDate: values.hasLicense ? values.licenseExpiry.trim() : undefined,
        },
        customsCard: { status: 'not_uploaded' },
        plate: { status: 'not_uploaded', number: values.plateNumber.trim() },
      },
    });

    const applyUpdate = (docs: Awaited<ReturnType<typeof uploadDocsIfAny>>) =>
      setDrivers((prev) => prev.map((d) => {
        if (d.id !== updated.id) return d;
        return withoutDocumentLinks({
          ...updated,
          status:        d.status,
          walletBalance: d.walletBalance,
          documents:     docs ? { ...updated.documents, license: docs.license, plate: docs.plate } : updated.documents,
        });
      }));
    try {
      applyUpdate(await uploadDocsIfAny(driverId, values));
    } catch (err) {
      // The details were saved even though the documents were not.
      applyUpdate(null);
      throw err;
    }
    setSuccessDialog({ kind: 'updated' });
  };

  const handleTopUpSuccess = (updated: Driver) => {
    setDrivers((prev) => prev.map((d) => (d.id === updated.id ? { ...d, walletBalance: updated.walletBalance } : d)));
  };

  /** Build a "N session(s) cancelled" line from the backend's cancelled_sessions. */
  const cancelledSessionsText = (sessions?: CancelledSessions): string => {
    if (!sessions) return '';
    const swap = sessions.swap_sessions.length;
    const charging = sessions.charging_sessions.length;
    const parts: string[] = [];
    if (swap > 0) {
      parts.push(t(swap === 1 ? 'drivers.swapSessionCancelled' : 'drivers.swapSessionsCancelled', { count: swap }));
    }
    if (charging > 0) {
      parts.push(t(charging === 1 ? 'drivers.chargingSessionCancelled' : 'drivers.chargingSessionsCancelled', { count: charging }));
    }
    return parts.join(' ');
  };

  /**
   * Put a status change on the row. When the server accepted it without saying
   * what the status became, read the driver back rather than guess. Returns the
   * status shown, or null when it is still unknown.
   */
  const applyStatus = async (driverId: string, reported: DriverStatus | null): Promise<DriverStatus | null> => {
    const status = reported ?? (await driversApi.get(driverId))?.status ?? null;
    if (status) {
      setDrivers((prev) => prev.map((d) => (d.id === driverId ? { ...d, status } : d)));
    }
    return status;
  };

  // The status handlers below let a refusal throw: DriversTable keeps the
  // confirmation open with the backend's reason (FA-210).

  /**
   * The one success message for all four status changes (FAQ-3): a toast
   * naming the driver and what was done, with the sessions the backend
   * cancelled as its second line when there were any. Deactivate and block
   * used to open a dialog; activate and unblock said nothing.
   */
  const announceStatusChange = (driver: Driver, titleKey: string, cancelled?: CancelledSessions) => {
    const description = cancelledSessionsText(cancelled);
    showToast({
      type: 'success',
      title: t(titleKey, { name: bidiIsolate(driver.name) }),
      description: description || undefined,
      // Longer when there is a second line to read.
      duration: description ? 8000 : 5000,
    });
  };

  /** Toggle active ↔ inactive via /toggle-status */
  const handleToggleStatus = async (driver: Driver) => {
    const result = await driversApi.toggleStatus(driver.id);
    const status = await applyStatus(driver.id, result.status);
    // Say what the driver is *now*. A toggle flips whatever the server holds,
    // so if the status changed elsewhere first, it went the other way. With no
    // status to read at all, a 2xx toggle means the opposite of the row's.
    const now = status ?? (driver.status === 'active' ? 'inactive' : 'active');
    if (now === 'active') announceStatusChange(driver, 'drivers.statusToastActivated');
    else if (now === 'inactive') announceStatusChange(driver, 'drivers.statusToastDeactivated', result.cancelled_sessions);
  };

  /** Block ↔ Unblock via /block or /unblock */
  const handleBlockToggle = async (driver: Driver) => {
    if (driver.status === 'blocked') {
      const result = await driversApi.unblock(driver.id);
      await applyStatus(driver.id, result.status);
      announceStatusChange(driver, 'drivers.statusToastUnblocked');
      return;
    }
    const result = await driversApi.block(driver.id);
    await applyStatus(driver.id, result.status);
    announceStatusChange(driver, 'drivers.statusToastBlocked', result.cancelled_sessions);
  };

  /**
   * Assign / change the motorcycle for a driver (calls the motorcycle endpoint).
   * A refusal throws, and the picker shows the backend's reason.
   */
  const handleAssignMotorcycle = async (motorcycleId: string, driverId: string): Promise<void> => {
    await fleetApi.assignDriver(motorcycleId, driverId);
    const moto = motorcycles.find((m) => m.id === motorcycleId);
    const driver = drivers.find((d) => d.id === driverId);
    const plate = moto?.plateNumber ?? `#${motorcycleId}`;
    const previousMotorcycleId = driver?.assignedMotorcycleId;

    setDrivers((prev) =>
      prev.map((d) =>
        d.id === driverId
          ? { ...d, assignedMotorcycleId: motorcycleId, assignedMotorcyclePlate: moto?.plateNumber, vehicleModel: moto?.model ?? d.vehicleModel }
          : d
      )
    );
    // Keep the local motorcycle list consistent: the new one is now taken, the old one freed.
    setMotorcycles((prev) =>
      prev.map((m) => {
        if (m.id === motorcycleId) return { ...m, assignedDriverId: driverId, assignedDriverName: driver?.name };
        if (m.id === previousMotorcycleId) return { ...m, assignedDriverId: undefined, assignedDriverName: undefined };
        return m;
      })
    );
    setSuccessDialog({
      kind: 'statusChanged',
      title: tv('drivers.motorcycleAssignedTitle'),
      description: t('drivers.motorcycleAssignedDescription', { motorcycle: ltrIsolate(plate), driver: driver?.name ?? driverId }),
    });
  };

  /** Clear a driver's motorcycle assignment. A refusal throws, as for assign. */
  const handleUnassignMotorcycle = async (motorcycleId: string, driverId: string): Promise<void> => {
    await fleetApi.unassignDriver(motorcycleId);
    const driver = drivers.find((d) => d.id === driverId);
    setDrivers((prev) =>
      prev.map((d) =>
        d.id === driverId
          ? { ...d, assignedMotorcycleId: undefined, assignedMotorcyclePlate: undefined, vehicleModel: '' }
          : d
      )
    );
    setMotorcycles((prev) =>
      prev.map((m) => (m.id === motorcycleId ? { ...m, assignedDriverId: undefined, assignedDriverName: undefined } : m))
    );
    setSuccessDialog({
      kind: 'statusChanged',
      title: tv('drivers.motorcycleUnassignedTitle'),
      description: tv('drivers.motorcycleUnassignedDescription', { driver: driver?.name ?? driverId }),
    });
  };

  // ----- Render -------------------------------------------------------------

  const tabOptions = [
    { value: 'all' as TabValue,      label: t('common.all') },
    { value: 'active' as TabValue,   label: t('status.driverActive') },
    { value: 'blocked' as TabValue,  label: t('status.blocked') },
    { value: 'inactive' as TabValue, label: t('status.driverInactive') },
  ];

  if (forbidden) {
    return (
      <DashboardShell title={t('drivers.title')} subtitle={t('drivers.subtitle')}>
        <NoAccessState />
      </DashboardShell>
    );
  }

  return (
    <DashboardShell title={t('drivers.title')} subtitle={t('drivers.subtitle')}>
      {loadError !== undefined && (
        <LoadError
          className="mb-4"
          title={t('drivers.loadFailed')}
          lines={failureLines(loadError, t)}
          onRetry={() => setReloadKey((k) => k + 1)}
          retrying={loading}
        />
      )}

      {/* KPI cards — "—" until the drivers have loaded, not 0 */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <MetricCard
          label={t('drivers.activeDrivers')}
          value={loaded ? drivers.filter((d) => d.status === 'active').length : '—'}
          icon={<Bike className="h-5 w-5" />}
          iconColor="indigo"
        />
        {/* Informational only (FA-203). Drivers who registered in the app are
            approved by VEGO (SuperAdmin), not by the fleet; drivers added here
            are approved at once. There is nothing to act on from this page. */}
        <MetricCard
          label={t('drivers.pendingDrivers')}
          value={loaded ? drivers.filter((d) => d.status === 'pending').length : '—'}
          icon={<Clock className="h-5 w-5" />}
          iconColor="blue"
          hint={t('drivers.pendingDriversHint')}
        />
        <MetricCard
          label={t('drivers.inactive')}
          value={loaded ? drivers.filter((d) => d.status === 'inactive').length : '—'}
          icon={<UserX className="h-5 w-5" />}
          iconColor="orange"
        />
        <MetricCard
          label={t('drivers.blockedDrivers')}
          value={loaded ? drivers.filter((d) => d.status === 'blocked').length : '—'}
          icon={<Ban className="h-5 w-5" />}
          iconColor="orange"
        />
      </div>

      {/* Filters bar */}
      <Card className="mt-5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 overflow-x-auto">
            <SegmentedControl
              value={tab}
              onChange={(v) => { setTab(v); setPage(1); }}
              options={tabOptions}
            />
          </div>
          <Button
            variant="primary"
            leftIcon={<Plus className="h-4 w-4" />}
            onClick={() => setFormMode({ kind: 'add' })}
          >
            {t('drivers.addNewDriver')}
          </Button>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div className="min-w-[240px] flex-1">
            <Input
              placeholder={t('common.searchByName')}
              value={query}
              onChange={(e) => { setQuery(e.target.value); setPage(1); }}
              leftIcon={<Search className="h-4 w-4" />}
            />
          </div>
          <Select
            value={sort}
            onChange={(e) => { setSort(e.target.value as SortValue); setPage(1); }}
            options={[
              { value: 'newest', label: t('common.newestFirst') },
              { value: 'oldest', label: t('common.oldestFirst') },
            ]}
            className="w-[200px]"
          />
        </div>
      </Card>

      {/* Content */}
      <div className="mt-5">
        {loading && !loaded ? (
          <Card className="p-5">
            <Skeleton className="h-[400px] w-full" />
          </Card>
        ) : !loaded ? null : (
          <DriversTable
            drivers={paginated}
            // Nobody at all, or nobody this search/tab matches: two different
            // things to tell the operator (FA-209).
            emptyMessage={drivers.length === 0 ? t('drivers.emptyNone') : t('drivers.emptyNoMatch')}
            onEdit={(d) => setFormMode({ kind: 'edit', driver: d })}
            onTopUp={(d) => setDriverToTopUp(d)}
            onToggleStatus={handleToggleStatus}
            onBlockToggle={handleBlockToggle}
            onAssignMotorcycle={(d) => setDriverToAssign(d)}
          />
        )}
      </div>

      {totalPages > 1 && (
        <Pagination currentPage={currentPage} totalPages={totalPages} onChange={setPage} />
      )}

      {/* Modals */}
      <DriverFormModal
        open={formMode.kind !== 'closed'}
        onClose={() => setFormMode({ kind: 'closed' })}
        driver={formMode.kind === 'edit' ? formMode.driver : null}
        // An id means the driver exists: editing, or retrying the upload for a
        // driver this form has just created.
        onSubmit={(values, id) =>
          id
            ? handleEditSubmit(values, id)
            : handleAddSubmit(values)
        }
      />

      <TopUpModal
        open={!!driverToTopUp}
        onClose={() => setDriverToTopUp(null)}
        driver={driverToTopUp}
        onSuccess={handleTopUpSuccess}
      />

      <AssignMotorcycleModal
        open={!!driverToAssign}
        onClose={() => setDriverToAssign(null)}
        driver={driverToAssign}
        motorcycles={motorcycles}
        onAssign={handleAssignMotorcycle}
        onUnassign={handleUnassignMotorcycle}
      />

      <SuccessDialog
        open={!!successDialog}
        onClose={() => setSuccessDialog(null)}
        variant={successDialog?.kind === 'updated' || successDialog?.kind === 'statusChanged' ? 'updated' : 'added'}
        title={successDialog?.kind === 'statusChanged' ? successDialog.title : undefined}
        description={successDialog?.kind === 'statusChanged' ? successDialog.description : undefined}
      />
    </DashboardShell>
  );
}
