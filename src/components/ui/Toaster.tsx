'use client';

import { CheckCircle2, Info, Trash2, X, XCircle } from 'lucide-react';
import { useI18n } from '@/i18n/I18nProvider';
import { cn } from '@/lib/cn';
import { useToastStore, type ToastType } from '@/store/toast';

const ICON: Record<ToastType, React.ElementType> = {
  success: CheckCircle2,
  error:   XCircle,
  info:    Info,
  delete:  Trash2,
};

const ICON_CLASS: Record<ToastType, string> = {
  success: 'text-emerald-500',
  error:   'text-rose-500',
  info:    'text-sky-500',
  delete:  'text-rose-500',
};

/**
 * The toasts of `useToastStore`, in the bottom corner at the end of the line
 * (right in English, left in Arabic), above any open modal.
 *
 * A toast is for something that **has happened** and needs no answer: it goes
 * away by itself. A failure, or anything the operator must act on, stays where
 * it happened instead (a dialog, a banner).
 */
export function Toaster() {
  const { t } = useI18n();
  const toasts  = useToastStore((s) => s.toasts);
  const dismiss = useToastStore((s) => s.dismiss);

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-4 bottom-4 z-[1100] flex flex-col items-end gap-2 sm:inset-x-auto sm:end-6 sm:bottom-6"
    >
      {toasts.map((toast) => {
        const Icon = ICON[toast.type] ?? Info;
        return (
          <div
            key={toast.id}
            role="status"
            className="pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-xl border bg-[rgb(var(--card))] px-4 py-3 shadow-elevated animate-slide-up"
            style={{ borderColor: 'rgb(var(--border))' }}
          >
            <Icon className={cn('mt-0.5 h-5 w-5 shrink-0', ICON_CLASS[toast.type])} />
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm font-semibold text-slate-900 dark:text-slate-50">{toast.title}</p>
              {toast.description && (
                <p className="mt-0.5 break-words text-xs text-slate-500 dark:text-slate-400">{toast.description}</p>
              )}
              {toast.onUndo && (
                <button
                  type="button"
                  onClick={() => { toast.onUndo?.(); dismiss(toast.id); }}
                  className="mt-1.5 text-xs font-semibold text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  {t('common.undo')}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              className="shrink-0 rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              aria-label={t('common.close')}
              title={t('common.close')}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
