import { useEffect, useRef } from 'react';
import { useAppStore } from '@/store/appStore';

export function ConfirmModal() {
  const confirm = useAppStore((s) => s.confirm);
  const closeConfirm = useAppStore((s) => s.closeConfirm);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirm.open) return;
    const timer = window.setTimeout(() => cancelBtnRef.current?.focus(), 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeConfirm();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [confirm.open, closeConfirm]);

  if (!confirm.open) return null;

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) closeConfirm();
      }}
    >
      <div className="w-full max-w-[400px] rounded-[20px] glass-strong p-6">
        <h3 id="confirm-modal-title" className="text-[16.5px] font-semibold mb-2" style={{ color: 'var(--text-primary)' }}>
          {confirm.title}
        </h3>
        <p className="text-[13.5px] leading-relaxed mb-6" style={{ color: 'var(--text-secondary)' }}>
          {confirm.desc}
        </p>
        <div className="flex justify-end gap-2.5">
          <button
            ref={cancelBtnRef}
            type="button"
            onClick={closeConfirm}
            className="frosted-btn px-4 py-2 rounded-full text-[13px] font-medium focus:outline-none focus:ring-2"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => {
              const fn = confirm.onConfirm;
              closeConfirm();
              if (fn) void fn();
            }}
            className={`frosted-btn px-5 py-2 rounded-full text-[13px] font-medium ${confirm.danger !== false ? 'danger-solid' : 'primary'}`}
          >
            {confirm.confirmLabel || '确认'}
          </button>
        </div>
      </div>
    </div>
  );
}
