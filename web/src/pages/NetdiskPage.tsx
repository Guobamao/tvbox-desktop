import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { api, isTauriRuntime } from '@/api/tauri';
import { useAppStore } from '@/store/appStore';
import type { NetdiskAccountStatus, NetdiskProviderId, QrLoginSession } from '@/types';
import { formatBytes } from '@/utils/media';

const BRAND_COLORS: Record<NetdiskProviderId, string> = {
  quark: '#3B82F6',
  alipan: '#6366F1',
  uc: '#F59E0B',
  baidu: '#2563EB',
  tianyi: '#0EA5E9',
  pan115: '#64748B',
};

const APP_NAMES: Record<NetdiskProviderId, string> = {
  quark: '夸克 App',
  alipan: '阿里云盘 App',
  uc: 'UC App',
  baidu: '百度网盘 App',
  tianyi: '天翼云盘 App',
  pan115: '115 App',
};

const MANUAL_HINTS: Record<NetdiskProviderId, string> = {
  quark: '请输入夸克网盘 Cookie',
  alipan: '请输入阿里云盘 refresh_token',
  uc: '请输入 UC 网盘 Cookie',
  baidu: '请输入百度网盘 Cookie（需含 BDUSS / STOKEN）',
  tianyi: '暂不支持',
  pan115: '暂不支持',
};

function StatusPill({ acc }: { acc: NetdiskAccountStatus }) {
  if (acc.loggedIn && !acc.expired) {
    return (
      <span
        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium shrink-0"
        style={{ background: 'rgba(16,185,129,0.14)', color: '#34D399' }}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-[#10B981]" />
        已登录
      </span>
    );
  }
  if (acc.expired) {
    return (
      <span
        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium shrink-0"
        style={{ background: 'rgba(245,158,11,0.14)', color: '#FBBF24' }}
      >
        <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
        已过期
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium shrink-0"
      style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
      未登录
    </span>
  );
}

export function NetdiskPage() {
  const { openConfirm, showToast } = useAppStore();
  const [accounts, setAccounts] = useState<NetdiskAccountStatus[]>([]);
  const [selectedId, setSelectedId] = useState<NetdiskProviderId>('quark');
  const [checking, setChecking] = useState(false);
  const [extOpen, setExtOpen] = useState(false);

  const [authTab, setAuthTab] = useState<'qr' | 'manual'>('qr');
  const [manualInput, setManualInput] = useState('');
  const [savingManual, setSavingManual] = useState(false);

  const [qrSession, setQrSession] = useState<QrLoginSession | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrStatusText, setQrStatusText] = useState('');
  const [qrLoading, setQrLoading] = useState(false);
  const [reauthMode, setReauthMode] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pollTimerRef = useRef<number | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);

  const loadAccounts = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const list = await api.netdiskListAccounts();
      setAccounts(list);
    } catch (err) {
      showToast(`读取网盘账号失败：${String(err)}`);
    }
  }, [showToast]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const stopQrPolling = useCallback(() => {
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (activeSessionIdRef.current && isTauriRuntime()) {
      const sid = activeSessionIdRef.current;
      activeSessionIdRef.current = null;
      void api.netdiskCancelQr(sid).catch(() => {});
    }
    setQrSession(null);
    setQrDataUrl('');
    setQrStatusText('');
  }, []);

  useEffect(() => () => stopQrPolling(), [stopQrPolling]);

  const supportedAccounts = useMemo(() => accounts.filter((a) => a.supported), [accounts]);
  const reservedAccounts = useMemo(() => accounts.filter((a) => !a.supported), [accounts]);
  const selected = useMemo(
    () => supportedAccounts.find((a) => a.provider === selectedId) || supportedAccounts[0] || null,
    [supportedAccounts, selectedId],
  );

  const startQrFor = useCallback(
    async (provider: NetdiskProviderId) => {
      stopQrPolling();
      setQrLoading(true);
      setQrStatusText('正在获取二维码...');
      try {
        const session = await api.netdiskStartQr(provider);
        setQrSession(session);
        activeSessionIdRef.current = session.sessionId;
        if (session.qrImageDataUrl) {
          setQrDataUrl(session.qrImageDataUrl);
        } else if (session.qrUrl) {
          const dataUrl = await QRCode.toDataURL(session.qrUrl, { width: 220, margin: 1 });
          setQrDataUrl(dataUrl);
        }
        setQrStatusText(`请使用 ${APP_NAMES[provider]} 扫码确认`);

        pollTimerRef.current = window.setInterval(async () => {
          const sid = activeSessionIdRef.current;
          if (!sid) return;
          try {
            const res = await api.netdiskPollQr(sid);
            if (res.status === 'confirmed') {
              activeSessionIdRef.current = null;
              if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
              setQrSession(null);
              setReauthMode(false);
              await loadAccounts();
              showToast('网盘登录成功');
            } else if (res.status === 'scanned') {
              setQrStatusText('已扫码，请在手机上确认登录');
            } else if (res.status === 'expired' || res.status === 'error') {
              activeSessionIdRef.current = null;
              if (pollTimerRef.current) window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
              setQrStatusText(res.message || '二维码已过期，请点击刷新');
            }
          } catch {
            // keep polling on transient network blip
          }
        }, 2000);
      } catch (err) {
        setQrStatusText(`获取二维码失败：${String(err)}`);
      } finally {
        setQrLoading(false);
      }
    },
    [stopQrPolling, loadAccounts, showToast],
  );

  const handleSelectDrive = (provider: NetdiskProviderId) => {
    stopQrPolling();
    setSelectedId(provider);
    setReauthMode(false);
    setAuthTab('qr');
    setManualInput('');
  };

  const handleCheckAccounts = async (provider?: NetdiskProviderId) => {
    setChecking(true);
    try {
      const list = await api.netdiskCheckAccounts(provider);
      setAccounts(list);
      showToast(provider ? '账号状态检测完成' : '全部网盘账号状态检测完成');
    } catch (err) {
      showToast(`检测失败：${String(err)}`);
    } finally {
      setChecking(false);
    }
  };

  const handleSaveManual = async () => {
    if (!selected) return;
    const cred = manualInput.trim();
    if (!cred) return showToast('请输入访问凭证');
    setSavingManual(true);
    try {
      await api.netdiskSetManual(selected.provider, cred);
      setManualInput('');
      setReauthMode(false);
      await loadAccounts();
      showToast(`${selected.name} 凭证校验并保存成功`);
    } catch (err) {
      showToast(`保存失败：${String(err)}`);
    } finally {
      setSavingManual(false);
    }
  };

  const handleLogout = (acc: NetdiskAccountStatus) => {
    openConfirm({
      title: `注销 ${acc.name}`,
      desc: `注销后将清除本地保存的 ${acc.name} 授权凭证，确定继续吗？`,
      confirmLabel: '注销',
      danger: true,
      onConfirm: async () => {
        const list = await api.netdiskLogout(acc.provider);
        setAccounts(list);
        setReauthMode(false);
        showToast(`已注销 ${acc.name}`);
      },
    });
  };

  const handleCleanCache = (acc?: NetdiskAccountStatus) => {
    openConfirm({
      title: acc ? `清空 ${acc.name} 缓存` : '一键清理全部缓存',
      desc: acc
        ? `将清理 ${acc.name} 临时目录「${acc.cacheDirName}」中的转存文件。`
        : '将清理所有已登录网盘中的临时转存缓存文件，确定继续吗？',
      confirmLabel: '清理缓存',
      danger: true,
      onConfirm: async () => {
        const summary = await api.netdiskCleanCache(acc?.provider);
        await loadAccounts();
        showToast(`已清理 ${summary.removed} 个临时转存文件`);
      },
    });
  };

  const handleCopyCredential = async (acc: NetdiskAccountStatus) => {
    try {
      const [cred, label] = await api.netdiskGetCredentialForCopy(acc.provider);
      await navigator.clipboard.writeText(cred);
      showToast(`已复制 ${acc.name} ${label} 至剪贴板`);
    } catch (err) {
      showToast(`复制失败：${String(err)}`);
    }
  };

  const handleExport = async () => {
    try {
      const [payload, count] = await api.netdiskExportData();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tvbox-netdisk-backup.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`已导出 ${count} 个网盘账号配置`);
    } catch (err) {
      showToast(`导出失败：${String(err)}`);
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const raw = JSON.parse(text);
      const res = await api.netdiskImportData(raw);
      setAccounts(res.accounts);
      showToast(`已导入 ${res.imported.length} 个网盘配置并完成校验`);
    } catch (err) {
      showToast(`导入失败：${String(err)}`);
    }
  };

  const onlineList = supportedAccounts.filter((a) => a.loggedIn && !a.expired);
  const expiredCount = supportedAccounts.filter((a) => a.expired).length;
  const totalCacheFiles = supportedAccounts.reduce((s, a) => s + a.cacheFileCount, 0);

  const showAuthPanel = selected && (!selected.loggedIn || selected.expired || reauthMode);

  return (
    <main className="relative z-10 max-w-[1260px] mx-auto px-6 sm:px-8 pt-8 pb-24">
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-[28px] sm:text-[30px] font-bold tracking-tight">网盘账号</h1>
          <p className="mt-1 text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
            4K 原画直连与防爆盘临时转存管理（凭证仅保存在本地）
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={checking}
            onClick={() => void handleCheckAccounts()}
            className="frosted-btn px-4 py-2 rounded-full text-[13px] font-medium"
          >
            {checking ? '检测中...' : '全部检测'}
          </button>
          <button
            type="button"
            onClick={() => handleCleanCache()}
            className="frosted-btn px-4 py-2 rounded-full text-[13px] font-medium"
          >
            一键清理缓存
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            className="frosted-btn px-4 py-2 rounded-full text-[13px] font-medium"
          >
            导出配置
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="frosted-btn px-4 py-2 rounded-full text-[13px] font-medium"
          >
            导入配置
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportFile(f);
              e.target.value = '';
            }}
          />
        </div>
      </section>

      {/* Panoramic Telemetry Strip (Solid Surface) */}
      <section className="surface-solid rounded-[16px] grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x mb-5">
        <div className="px-5 py-3.5">
          <div className="text-[11.5px] mb-1" style={{ color: 'var(--text-muted)' }}>
            账号状态
          </div>
          <div className="flex items-center gap-3 text-[14px] font-semibold">
            <span>
              在线 {onlineList.length} / {supportedAccounts.length}
            </span>
            {expiredCount > 0 ? (
              <span className="text-[12px] font-medium text-amber-400">{expiredCount} 个需续期</span>
            ) : (
              <span className="text-[12px] font-normal" style={{ color: 'var(--text-secondary)' }}>
                运行正常
              </span>
            )}
          </div>
        </div>
        <div className="px-5 py-3.5" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="text-[11.5px] mb-1" style={{ color: 'var(--text-muted)' }}>
            已就绪 4K 原画通道
          </div>
          <div className="text-[13.5px] font-medium truncate">
            {onlineList.map((d) => d.name).join(' / ') || '尚未登录网盘'}
          </div>
        </div>
        <div className="px-5 py-3.5" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="text-[11.5px] mb-1" style={{ color: 'var(--text-muted)' }}>
            防爆盘临时转存池
          </div>
          <div className="text-[13.5px] font-mono" style={{ color: 'var(--text-secondary)' }}>
            当前追踪 {totalCacheFiles} 个临时转存文件
          </div>
        </div>
      </section>

      {/* Master-Detail Workbench */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 flex flex-col gap-3">
          {supportedAccounts.map((acc) => {
            const pct =
              acc.usedBytes && acc.totalBytes && acc.totalBytes > 0
                ? Math.min(100, Math.round((acc.usedBytes / acc.totalBytes) * 100))
                : 0;
            const color = BRAND_COLORS[acc.provider];
            return (
              <article
                key={acc.provider}
                onClick={() => handleSelectDrive(acc.provider)}
                className={`drive-selector p-4 ${selected?.provider === acc.provider ? 'selected' : ''}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 font-bold text-[14px]"
                      style={{ background: `${color}22`, color }}
                    >
                      {acc.name.slice(0, 1)}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[14.5px] font-semibold truncate">{acc.name}</div>
                      <div className="text-[12px] truncate" style={{ color: 'var(--text-secondary)' }}>
                        {acc.nickname || (acc.loggedIn ? '已授权' : '未登录')}
                      </div>
                    </div>
                  </div>
                  <StatusPill acc={acc} />
                </div>
                <div className="mt-3 flex justify-between text-[11.5px] mb-1.5">
                  <span style={{ color: 'var(--text-muted)' }}>
                    {acc.totalBytes ? `${formatBytes(acc.usedBytes)} / ${formatBytes(acc.totalBytes)}` : '未获取容量'}
                  </span>
                  <span style={{ color: 'var(--text-secondary)' }}>缓存 {acc.cacheFileCount} 个</span>
                </div>
                <div className="w-full h-[3px] rounded-full overflow-hidden" style={{ background: 'var(--progress-track)' }}>
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${pct}%`, background: acc.expired ? '#F59E0B' : 'var(--accent)' }}
                  />
                </div>
              </article>
            );
          })}

          {reservedAccounts.length > 0 && (
            <div className="surface-solid rounded-[16px] overflow-hidden mt-1">
              <button
                type="button"
                onClick={() => setExtOpen((v) => !v)}
                className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-white/[0.02] cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-[12.5px] font-medium shrink-0" style={{ color: 'var(--text-secondary)' }}>
                    预留扩展
                  </span>
                  <span className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                    {reservedAccounts.map((a) => a.name).join(' · ')}（暂未开放）
                  </span>
                </div>
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className={`shrink-0 transition-transform ${extOpen ? 'rotate-180' : ''}`}
                  style={{ color: 'var(--text-muted)' }}
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
              {extOpen && (
                <div className="grid grid-cols-2 gap-2.5 px-4 pb-3.5 pt-2" style={{ borderTop: '1px solid var(--border-subtle)' }}>
                  {reservedAccounts.map((a) => (
                    <div
                      key={a.provider}
                      className="rounded-xl p-3 opacity-60"
                      style={{ background: 'var(--chip-bg)', border: '1px solid var(--border-subtle)' }}
                    >
                      <div className="text-[12.5px] font-medium">{a.name}</div>
                      <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                        敬请期待
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Workbench Detail (Solid Surface) */}
        <div className="lg:col-span-8 surface-solid rounded-[16px] p-6 sm:p-7 min-h-[480px] flex flex-col justify-between">
          {selected && !showAuthPanel ? (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-4 pb-5" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                <div className="flex items-center gap-4">
                  <div
                    className="w-12 h-12 rounded-2xl flex items-center justify-center font-bold text-[18px]"
                    style={{ background: `${BRAND_COLORS[selected.provider]}22`, color: BRAND_COLORS[selected.provider] }}
                  >
                    {selected.name.slice(0, 1)}
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[19px] font-bold">{selected.name}</h2>
                      <StatusPill acc={selected} />
                      {selected.vipType && (
                        <span
                          className="px-2 py-0.5 rounded-full text-[11px]"
                          style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                        >
                          {selected.vipType}
                        </span>
                      )}
                    </div>
                    <div className="text-[12.5px] mt-1" style={{ color: 'var(--text-secondary)' }}>
                      {selected.nickname || '已授权账号'}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={checking}
                    onClick={() => void handleCheckAccounts(selected.provider)}
                    className="frosted-btn px-3.5 py-1.5 rounded-full text-[12.5px]"
                  >
                    检测
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyCredential(selected)}
                    className="frosted-btn px-3.5 py-1.5 rounded-full text-[12.5px]"
                  >
                    复制凭证
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setReauthMode(true);
                      setAuthTab('qr');
                    }}
                    className="frosted-btn px-3.5 py-1.5 rounded-full text-[12.5px]"
                  >
                    重新授权
                  </button>
                  <button
                    type="button"
                    onClick={() => handleLogout(selected)}
                    className="frosted-btn danger px-3.5 py-1.5 rounded-full text-[12.5px]"
                  >
                    注销
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-5">
                <div className="rounded-[14px] p-4" style={{ background: 'var(--bg-subcard)', border: '1px solid var(--border-subtle)' }}>
                  <div className="flex justify-between text-[12px] mb-2">
                    <span style={{ color: 'var(--text-muted)' }}>空间配额</span>
                    <span style={{ color: 'var(--text-secondary)' }}>
                      {selected.totalBytes && selected.usedBytes !== undefined
                        ? `可用 ${formatBytes(Math.max(0, selected.totalBytes - selected.usedBytes))}`
                        : '—'}
                    </span>
                  </div>
                  <div className="text-[20px] font-bold mb-3">
                    {selected.totalBytes
                      ? `${formatBytes(selected.usedBytes)} / ${formatBytes(selected.totalBytes)}`
                      : '未返回空间信息'}
                  </div>
                  <div className="w-full h-[6px] rounded-full overflow-hidden" style={{ background: 'var(--progress-track)' }}>
                    <div
                      className="h-full"
                      style={{
                        width: `${
                          selected.totalBytes && selected.usedBytes
                            ? Math.min(100, Math.round((selected.usedBytes / selected.totalBytes) * 100))
                            : 0
                        }%`,
                        background: 'var(--accent)',
                      }}
                    />
                  </div>
                </div>

                <div className="rounded-[14px] p-4 flex flex-col justify-between" style={{ background: 'var(--bg-subcard)', border: '1px solid var(--border-subtle)' }}>
                  <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                    安全凭证（脱敏显示）
                  </div>
                  <div className="text-[14.5px] font-semibold font-mono my-2">
                    {selected.credentialHint || '已加密保存'}
                  </div>
                  <div className="flex justify-between text-[12px] pt-2" style={{ borderTop: '1px solid var(--border-subtle)', color: 'var(--text-secondary)' }}>
                    <span>临时转存目录</span>
                    <span className="font-mono">{selected.cacheDirName}</span>
                  </div>
                </div>
              </div>

              <div className="mt-6 rounded-[14px] p-4 flex items-center justify-between gap-4" style={{ background: 'var(--bg-subcard)', border: '1px solid var(--border-subtle)' }}>
                <div>
                  <div className="text-[14px] font-semibold">
                    防爆盘临时转存缓存（{selected.cacheFileCount} 个文件）
                  </div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    达到上限或退出软件时将自动按 FIFO 清理，也可随时手动清空
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleCleanCache(selected)}
                  className="frosted-btn px-4 py-2 rounded-full text-[12.5px] font-medium shrink-0"
                >
                  清空此盘缓存
                </button>
              </div>
            </div>
          ) : selected ? (
            <div className="flex flex-col h-full justify-between">
              <div className="flex items-center justify-between gap-4 pb-5" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                <div className="flex items-center gap-4">
                  <div
                    className="w-12 h-12 rounded-2xl flex items-center justify-center font-bold text-[18px]"
                    style={{ background: `${BRAND_COLORS[selected.provider]}22`, color: BRAND_COLORS[selected.provider] }}
                  >
                    {selected.name.slice(0, 1)}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-[19px] font-bold">{selected.name}</h2>
                      <StatusPill acc={selected} />
                    </div>
                    <p className="text-[12.5px] mt-1" style={{ color: 'var(--text-secondary)' }}>
                      {selected.expired ? '登录凭证已过期，请扫码或手动更新' : '扫码或手动配置凭证即可启用 4K 原画直连'}
                    </p>
                  </div>
                </div>
                {reauthMode && (
                  <button
                    type="button"
                    onClick={() => {
                      stopQrPolling();
                      setReauthMode(false);
                    }}
                    className="frosted-btn px-3.5 py-1.5 rounded-full text-[12.5px]"
                  >
                    返回详情
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center my-auto py-7">
                <div className="md:col-span-6 space-y-5">
                  <div className="seg-control">
                    <button
                      type="button"
                      onClick={() => {
                        setAuthTab('qr');
                      }}
                      className={`seg-btn ${authTab === 'qr' ? 'active' : ''}`}
                    >
                      扫码登录
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        stopQrPolling();
                        setAuthTab('manual');
                      }}
                      className={`seg-btn ${authTab === 'manual' ? 'active' : ''}`}
                    >
                      手动配置
                    </button>
                  </div>
                  <div className="space-y-2.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                    <div>· 4K 原画直连与按需单集转存</div>
                    <div>· 防爆盘 FIFO 限额与退出自动回收</div>
                    <div>· 凭证仅存本机便携目录，不回传明文</div>
                  </div>
                </div>

                <div className="md:col-span-6 flex flex-col items-center">
                  {authTab === 'qr' ? (
                    <>
                      <div className="relative w-[220px] h-[220px] rounded-[16px] bg-white p-3 shadow-2xl flex items-center justify-center overflow-hidden">
                        {qrDataUrl ? (
                          <>
                            <img src={qrDataUrl} alt="扫码登录二维码" className="w-full h-full object-contain" />
                            {qrSession && <div className="qr-scan-line" />}
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={qrLoading}
                            onClick={() => void startQrFor(selected.provider)}
                            className="frosted-btn primary px-5 py-2.5 rounded-full text-[13px] font-medium"
                          >
                            {qrLoading ? '获取中...' : '获取登录二维码'}
                          </button>
                        )}
                      </div>
                      <p className="mt-4 text-[13px] font-medium text-center">
                        {qrStatusText || `点击上方按钮生成 ${APP_NAMES[selected.provider]} 二维码`}
                      </p>
                      {qrDataUrl && (
                        <button
                          type="button"
                          disabled={qrLoading}
                          onClick={() => void startQrFor(selected.provider)}
                          className="mt-2.5 frosted-btn px-4 py-1.5 rounded-full text-[12px]"
                        >
                          刷新二维码
                        </button>
                      )}
                    </>
                  ) : (
                    <div className="w-full max-w-[320px] p-4 rounded-2xl" style={{ background: 'var(--bg-subcard)', border: '1px solid var(--border-subtle)' }}>
                      <label className="block text-[12px] mb-2" style={{ color: 'var(--text-secondary)' }}>
                        {MANUAL_HINTS[selected.provider]}
                      </label>
                      <input
                        type="password"
                        value={manualInput}
                        onChange={(e) => setManualInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void handleSaveManual();
                        }}
                        placeholder="粘贴凭证（掩码保护）..."
                        className="cinema-input w-full mb-3.5"
                      />
                      <button
                        type="button"
                        disabled={savingManual}
                        onClick={() => void handleSaveManual()}
                        className="frosted-btn primary w-full py-2 rounded-full text-[13px] font-medium"
                      >
                        {savingManual ? '校验保存中...' : '校验并保存'}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-20 text-center text-[14px]" style={{ color: 'var(--text-secondary)' }}>
              正在读取网盘账号状态...
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
