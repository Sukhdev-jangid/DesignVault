import React from 'react';
import { AlertCircle, CheckCircle2, Info, TriangleAlert, X } from 'lucide-react';
import { useApp } from '@/store/AppContext';
import type { ToastMessage } from '@/types/api';

const iconMap: Record<ToastMessage['type'], React.ReactNode> = {
  info: <Info className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />,
  success: <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />,
  warning: <TriangleAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />,
  error: <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />,
};

export const ToastContainer: React.FC = () => {
  const { toasts, dismissToast } = useApp();

  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-[70] flex flex-col gap-2 w-80 max-w-[calc(100vw-2rem)] pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="pointer-events-auto bg-surface-panel border border-line-strong rounded-xl shadow-lg p-3.5 flex items-start gap-2.5"
        >
          <div className="mt-0.5">{iconMap[toast.type]}</div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-ink-primary">{toast.title}</p>
            {toast.description ? (
              <p className="text-xs text-ink-secondary mt-0.5 break-words">
                {toast.description}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => dismissToast(toast.id)}
            className="text-ink-muted hover:text-ink-primary p-0.5 rounded"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
