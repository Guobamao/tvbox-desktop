import { useLocation } from 'react-router-dom';
import { useAppStore, type ToastVariant } from '@/store/appStore';

const VARIANT_META: Record<ToastVariant, { color: string; bg: string }> = {
  success: { color: 'var(--success-text)', bg: 'var(--success-soft)' },
  error: { color: 'var(--danger-text)', bg: 'var(--danger-soft)' },
  warning: { color: 'var(--warn-text)', bg: 'var(--warn-soft)' },
  info: { color: 'var(--accent-text)', bg: 'var(--accent-soft)' },
};

function ToastIcon({ type }: { type: ToastVariant }) {
  if (type === 'success') {
    return (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="20 6 9 17 4 12" />
      </svg>
    );
  }
  if (type === 'error') {
    return (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M18 6L6 18M6 6l12 12" />
      </svg>
    );
  }
  if (type === 'warning') {
    return (
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 8v5" />
        <path d="M12 16.5h.01" />
      </svg>
    );
  }
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <path d="M12 8h.01" />
    </svg>
  );
}

export function Toast() {
  const toast = useAppStore((s) => s.toast);
  const location = useLocation();
  if (!toast) return null;

  const isPlayer = location.pathname.startsWith('/player');
  const meta = VARIANT_META[toast.type];

  return (
    <div
      key={toast.id}
      role={toast.type === 'error' ? 'alert' : 'status'}
      aria-live={toast.type === 'error' ? 'assertive' : 'polite'}
      className={`fixed left-1/2 -translate-x-1/2 z-[95] inline-flex items-center gap-2 max-w-[min(520px,90vw)] pl-2.5 pr-4 py-2 rounded-full surface-glass-light toast-pill text-[13px] font-medium pointer-events-none ${
        isPlayer ? 'top-[74px]' : 'bottom-7'
      }`}
      style={{ color: 'var(--text-primary)' }}
    >
      <span
        className="w-5 h-5 rounded-full flex items-center justify-center shrink-0"
        style={{ background: meta.bg, color: meta.color }}
      >
        <ToastIcon type={toast.type} />
      </span>
      <span className="truncate">{toast.message}</span>
    </div>
  );
}
