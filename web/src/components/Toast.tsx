import { useAppStore } from '@/store/appStore';

export function Toast() {
  const toast = useAppStore((s) => s.toast);
  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-7 left-1/2 -translate-x-1/2 z-[95] px-4 py-2 rounded-full surface-glass-light toast-pill text-[13px] font-medium pointer-events-none"
      style={{ color: 'var(--text-primary)' }}
    >
      {toast}
    </div>
  );
}
