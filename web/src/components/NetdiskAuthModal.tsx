import type { NetdiskAccountStatus, NetdiskProviderId, QrLoginSession } from '@/types';

export interface NetdiskAuthModalProps {
  open: boolean;
  account: NetdiskAccountStatus | null;
  isOnline: boolean;
  brandColor: string;
  appName: string;
  manualHint: string;
  authTab: 'qr' | 'manual';
  onTabChange: (tab: 'qr' | 'manual') => void;
  qrDataUrl: string;
  qrSession: QrLoginSession | null;
  qrLoading: boolean;
  qrStatusText: string;
  onRefreshQr: (provider: NetdiskProviderId) => void;
  manualInput: string;
  onManualInputChange: (val: string) => void;
  savingManual: boolean;
  onSaveManual: () => void;
  onClose: () => void;
}

export function NetdiskAuthModal({
  open,
  account,
  isOnline,
  brandColor,
  appName,
  manualHint,
  authTab,
  onTabChange,
  qrDataUrl,
  qrSession,
  qrLoading,
  qrStatusText,
  onRefreshQr,
  manualInput,
  onManualInputChange,
  savingManual,
  onSaveManual,
  onClose,
}: NetdiskAuthModalProps) {
  if (!open || !account) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="netdisk-auth-modal-title"
      className="fixed inset-0 z-[75] flex items-center justify-center p-4 modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[440px] modal-panel surface-glass-strong p-6 relative">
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

        <div className="flex items-center gap-3 mb-4">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center font-bold text-[15px]"
            style={{
              background: `${brandColor}22`,
              color: brandColor,
            }}
          >
            {account.name.slice(0, 1)}
          </div>
          <div>
            <h3 id="netdisk-auth-modal-title" className="text-[16.5px] font-semibold">
              {isOnline ? `重新授权 ${account.name}` : `登录 ${account.name}`}
            </h3>
            <p className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
              凭证仅保存在本地便携目录，不会上传外部服务器
            </p>
          </div>
        </div>

        <div className="seg-control mb-5">
          <button
            type="button"
            onClick={() => onTabChange('qr')}
            className={`seg-btn ${authTab === 'qr' ? 'active' : ''}`}
          >
            扫码登录
          </button>
          <button
            type="button"
            onClick={() => onTabChange('manual')}
            className={`seg-btn ${authTab === 'manual' ? 'active' : ''}`}
          >
            手动配置
          </button>
        </div>

        {authTab === 'qr' ? (
          <div className="flex flex-col items-center py-2">
            <div className="relative w-[220px] h-[220px] rounded-[16px] bg-white p-3 shadow-xl flex items-center justify-center overflow-hidden">
              {qrDataUrl ? (
                <>
                  <img src={qrDataUrl} alt="扫码登录二维码" className="w-full h-full object-contain" />
                  {qrSession && <div className="qr-scan-line" />}
                </>
              ) : (
                <div className="text-[12.5px] text-slate-500">
                  {qrLoading ? '正在获取二维码...' : '点击下方按钮获取二维码'}
                </div>
              )}
            </div>
            <p className="mt-4 text-[13px] font-medium text-center">
              {qrStatusText || `使用 ${appName} 扫描上方二维码`}
            </p>
            <div className="mt-4 flex items-center gap-2.5">
              <button
                type="button"
                disabled={qrLoading}
                onClick={() => onRefreshQr(account.provider)}
                className="frosted-btn px-4 py-1.5 rounded-full text-[12.5px]"
              >
                {qrLoading ? '刷新中...' : '刷新二维码'}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="frosted-btn px-4 py-1.5 rounded-full text-[12.5px]"
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <div>
            <label className="block text-[12.5px] mb-2" style={{ color: 'var(--text-secondary)' }}>
              {manualHint}
            </label>
            <input
              type="password"
              autoFocus
              value={manualInput}
              onChange={(e) => onManualInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !savingManual) onSaveManual();
              }}
              placeholder="粘贴访问凭证（掩码保护）..."
              className="cinema-input w-full mb-5"
            />
            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="frosted-btn px-4 py-2 rounded-full text-[13px]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={savingManual}
                onClick={onSaveManual}
                className="frosted-btn primary px-5 py-2 rounded-full text-[13px] font-medium"
              >
                {savingManual ? '校验保存中...' : '校验并保存'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
