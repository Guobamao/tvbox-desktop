import { useEffect, useRef } from 'react';
import type { SourcePresetInfo } from '@/types';

interface AddSourceModalProps {
  open: boolean;
  mode?: 'add' | 'edit';
  name: string;
  url: string;
  busy: boolean;
  presets?: SourcePresetInfo[];
  onNameChange: (v: string) => void;
  onUrlChange: (v: string) => void;
  onSelectPreset?: (presetId: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}

export function AddSourceModal({
  open,
  mode = 'add',
  name,
  url,
  busy,
  presets = [],
  onNameChange,
  onUrlChange,
  onSelectPreset,
  onClose,
  onConfirm,
}: AddSourceModalProps) {
  const urlInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      urlInputRef.current?.focus();
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-source-modal-title"
      className="fixed inset-0 z-[75] flex items-center justify-center p-4 modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[460px] modal-panel surface-glass-strong p-6 relative">
        <button
          type="button"
          aria-label="关闭"
          onClick={onClose}
          className="absolute top-4 right-4 w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--win-btn-hover)] cursor-pointer transition-colors"
          style={{ color: 'var(--text-secondary)' }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>
        <h3 id="add-source-modal-title" className="text-[17px] font-semibold mb-1.5 pr-8">
          {mode === 'edit' ? '编辑订阅源' : '添加订阅源'}
        </h3>
        <p className="text-[12.5px] mb-4" style={{ color: 'var(--text-secondary)' }}>
          {mode === 'edit'
            ? '修改订阅源名称或链接后将自动重新同步站点列表'
            : '支持标准 TVBox JSON 订阅链接或本地配置文件路径'}
        </p>
        <input
          type="text"
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="订阅名称（可选）"
          className="cinema-input w-full text-[13px] mb-3"
        />
        <input
          ref={urlInputRef}
          type="text"
          value={url}
          onChange={(e) => onUrlChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !busy) onConfirm();
          }}
          placeholder="https://example.com/tvbox/config.json"
          className="cinema-input w-full font-mono text-[12.5px] mb-4"
        />

        {mode === 'add' && presets.length > 0 && onSelectPreset && (
          <div className="mb-5">
            <div className="text-[11.5px] mb-2" style={{ color: 'var(--text-muted)' }}>
              或一键导入内置模板
            </div>
            <div className="flex flex-wrap gap-2">
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  disabled={busy}
                  onClick={() => onSelectPreset(p.id)}
                  className="filter-pill px-3 py-1 rounded-full text-[12px]"
                >
                  {p.name} ({p.siteCount}站)
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2.5 mt-1">
          <button
            type="button"
            onClick={onClose}
            className="frosted-btn px-4 py-2 rounded-full text-[13px]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="frosted-btn primary px-5 py-2 rounded-full text-[13px] font-medium"
          >
            {busy ? '同步中...' : '保存并同步'}
          </button>
        </div>
      </div>
    </div>
  );
}
