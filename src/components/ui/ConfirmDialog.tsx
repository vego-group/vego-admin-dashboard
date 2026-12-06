'use client';

import { AlertTriangle, HelpCircle } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { useI18n } from '@/i18n/I18nProvider';
import { cn } from '@/lib/cn';

/**
 * How much the confirmed action takes away, which decides the colours:
 *
 * - `neutral`: gives something back (activate, unblock). The app's primary button.
 * - `caution`: takes something away that the opposite action restores (deactivate). Amber.
 * - `danger`:  the destructive one (block). Red.
 */
export type ConfirmTone = 'neutral' | 'caution' | 'danger';

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  /** Names the action and what it acts on: "Block Omar Haddad?". */
  title: string;
  /** One line on what happens. */
  description?: string;
  confirmLabel: string;
  /** Default: "Cancel". */
  cancelLabel?: string;
  tone?: ConfirmTone;
  /** Replaces the tone's own icon. */
  icon?: React.ReactNode;
  isLoading?: boolean;
  /**
   * Why the confirmed action failed. Shown in the dialog, which stays open so
   * the operator can retry or close it: a refusal must never look like a done.
   */
  error?: string[] | null;
}

const TONE: Record<ConfirmTone, { tile: string; confirm: string | undefined }> = {
  neutral: {
    tile: 'bg-indigo-100 text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-400',
    confirm: undefined,
  },
  caution: {
    tile: 'bg-amber-100 text-amber-600 dark:bg-amber-500/15 dark:text-amber-400',
    confirm:
      'bg-amber-500 text-white hover:bg-amber-600 active:bg-amber-600 disabled:bg-amber-300 dark:bg-amber-500 dark:hover:bg-amber-400',
  },
  danger: {
    tile: 'bg-rose-100 text-rose-600 dark:bg-rose-500/15 dark:text-rose-400',
    confirm: undefined,
  },
};

/**
 * One confirmation for every action that changes something for someone else
 * (FAQ-3): a title naming the action and its subject, one line on what
 * happens, and a confirm button coloured by severity. Focus starts on the safe
 * button, so Enter or Space right after opening never confirms by accident.
 *
 * `ConfirmDeleteDialog` is the older, delete-only form of this.
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'neutral',
  icon,
  isLoading,
  error,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const style = TONE[tone];

  return (
    <Modal open={open} onClose={onClose} size="sm" hideCloseButton>
      <div className="px-6 pb-6 pt-8 text-center">
        <div className={cn('mx-auto flex h-14 w-14 items-center justify-center rounded-2xl', style.tile)}>
          {icon ?? (tone === 'neutral' ? <HelpCircle className="h-6 w-6" /> : <AlertTriangle className="h-6 w-6" />)}
        </div>

        <h2 className="mt-4 break-words text-lg font-bold text-slate-900 dark:text-slate-50">{title}</h2>
        {description && <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">{description}</p>}

        {error && error.length > 0 && (
          <div
            role="alert"
            className="mt-4 space-y-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-start text-sm text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-400"
          >
            {error.map((line) => <p key={line} className="break-words">{line}</p>)}
          </div>
        )}

        <div className="mt-6 flex items-center justify-center gap-3">
          <Button variant="secondary" onClick={onClose} className="min-w-[110px]" disabled={isLoading} autoFocus>
            {cancelLabel ?? t('common.cancel')}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            isLoading={isLoading}
            className={cn('min-w-[140px]', style.confirm)}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
