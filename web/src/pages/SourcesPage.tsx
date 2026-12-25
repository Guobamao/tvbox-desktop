import { useEffect, useMemo, useState } from 'react';
import { api, isTauriRuntime } from '@/api/tauri';
import { ScrollDock } from '@/components/ScrollDock';
import { useAppStore } from '@/store/appStore';
import type { Site, SourcePresetInfo, TestResult } from '@/types';
import { useScrollMemory } from '@/utils/useScrollMemory';

function siteTypeLabel(site: Site): string {
  if (site.unsupported) return `暂不支持`;
  if (site.type === 3 || site.type === 4) return 'CMS API';
  if (site.type === 1) return 'HTML 规则';
  if (site.type === 'netdisk_spider') return '网盘蜘蛛';
  if (site.type === 't4') return 'T4 远程';
  return String(site.type);
}

export function SourcesPage() {
  useScrollMemory('sources');
  const {
    sources,
    sites,
    settings,
    refreshSourcesAndSites,
    updateSettings,
    openConfirm,
    showToast,
  } = useAppStore();

  const [query, setQuery] = useState('');
  const [syncingAll, setSyncingAll] = useState(false);
  const [testingMap, setTestingMap] = useState<Record<string, TestResult>>({});
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [adding, setAdding] = useState(false);
  const [presets, setPresets] = useState<SourcePresetInfo[]>([]);

  useEffect(() => {
    if (addOpen && isTauriRuntime()) {
      void api.presetsList().then(setPresets).catch(() => {});
    }
  }, [addOpen]);

  const homeSiteKey = settings.homeSites[0] || '';
  const q = query.trim().toLowerCase();

  const visibleSites = useMemo(() => {
    if (!q) return sites;
    return sites.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.sourceName.toLowerCase().includes(q) ||
        siteTypeLabel(s).toLowerCase().includes(q),
    );
  }, [sites, q]);

  const enabledCount = useMemo(() => sites.filter((s) => s.enabled && !s.unsupported).length, [sites]);

  const handleSyncAll = async () => {
    setSyncingAll(true);
    try {
      await api.sourcesSyncAll();
      await refreshSourcesAndSites();
      showToast('全部订阅源已同步');
    } catch (err) {
      showToast(`同步失败：${String(err)}`);
    } finally {
      setSyncingAll(false);
    }
  };

  const handleSyncOne = async (id: string, name: string) => {
    try {
      showToast(`正在同步「${name}」...`);
      await api.sourcesSync(id);
      await refreshSourcesAndSites();
      showToast(`已同步「${name}」`);
    } catch (err) {
      showToast(`同步失败：${String(err)}`);
    }
  };

  const handleRemoveSource = (id: string, name: string) => {
    openConfirm({
      title: `删除订阅源`,
      desc: `确定删除订阅源「${name}」及其下属站点吗？`,
      confirmLabel: '删除',
      danger: true,
      onConfirm: async () => {
        await api.sourcesRemove(id);
        await refreshSourcesAndSites();
        showToast(`已删除「${name}」`);
      },
    });
  };

  const handleAddSource = async () => {
    const url = newUrl.trim();
    if (!url) return showToast('请输入订阅链接');
    setAdding(true);
    try {
      const added = await api.sourcesAdd(url, newName.trim() || undefined);
      await api.sourcesSync(added.id);
      await refreshSourcesAndSites();
      setAddOpen(false);
      setNewName('');
      setNewUrl('');
      showToast(`已添加并同步「${added.name}」`);
    } catch (err) {
      showToast(`添加失败：${String(err)}`);
    } finally {
      setAdding(false);
    }
  };

  const handleAddPreset = async (presetId: string) => {
    setAdding(true);
    try {
      const added = await api.presetsAdd(presetId);
      await api.sourcesSync(added.id);
      await refreshSourcesAndSites();
      setAddOpen(false);
      showToast(`已导入模板「${added.name}」`);
    } catch (err) {
      showToast(`导入失败：${String(err)}`);
    } finally {
      setAdding(false);
    }
  };

  const handleToggleSite = async (site: Site) => {
    try {
      await api.sitesSetEnabled(site.key, !site.enabled);
      await refreshSourcesAndSites();
    } catch (err) {
      showToast(`切换失败：${String(err)}`);
    }
  };

  const handleEnableAll = async () => {
    const keys = visibleSites.filter((s) => !s.unsupported).map((s) => s.key);
    if (keys.length === 0) return;
    await api.sitesSetManyEnabled(keys, true);
    await refreshSourcesAndSites();
    showToast(`已启用 ${keys.length} 个站点`);
  };

  const handleDisableAll = () => {
    const keys = visibleSites.filter((s) => s.enabled).map((s) => s.key);
    if (keys.length === 0) return showToast('当前没有已启用的站点');
    openConfirm({
      title: '全部禁用站点',
      desc: `确定禁用当前列表中的 ${keys.length} 个站点吗？禁用后聚合搜索与首页将不再请求它们。`,
      confirmLabel: '全部禁用',
      danger: true,
      onConfirm: async () => {
        await api.sitesSetManyEnabled(keys, false);
        await refreshSourcesAndSites();
        showToast(`已禁用 ${keys.length} 个站点`);
      },
    });
  };

  const handleTestOne = async (key: string) => {
    const res = await api.sitesTest(key);
    setTestingMap((prev) => ({ ...prev, [key]: res }));
    return res;
  };

  // Controlled 4-way concurrent batch test with live progress
  const handleBatchTest = async () => {
    const targets = visibleSites.filter((s) => s.enabled && !s.unsupported);
    if (targets.length === 0) return showToast('没有可测速的已启用站点');
    setBatchProgress({ done: 0, total: targets.length });
    let idx = 0;
    let done = 0;
    const workers = Array.from({ length: Math.min(4, targets.length) }, async () => {
      while (idx < targets.length) {
        const cur = targets[idx++];
        try {
          await handleTestOne(cur.key);
        } catch {
          // ignore individual failure
        }
        done++;
        setBatchProgress({ done, total: targets.length });
      }
    });
    await Promise.all(workers);
    setBatchProgress(null);
    showToast(`已完成 ${targets.length} 个站点连通性测速`);
  };

  const handleSetHomeSite = async (site: Site) => {
    await updateSettings({ homeSites: [site.key] });
    showToast(`已设「${site.name}」为首页源`);
  };

  return (
    <main className="relative z-10 max-w-[1180px] mx-auto px-6 sm:px-10 pt-8 pb-24">
      <section className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-[28px] sm:text-[30px] font-bold tracking-tight">影视源管理</h1>
          <p className="mt-1 text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
            多订阅源同步、站点连通性测速与首页来源设置
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={syncingAll}
            onClick={() => void handleSyncAll()}
            className="frosted-btn px-4 py-2 rounded-full text-[13px] font-medium"
          >
            {syncingAll ? '同步中...' : '同步全部'}
          </button>
          <button
            type="button"
            disabled={!!batchProgress}
            onClick={() => void handleBatchTest()}
            className="frosted-btn px-4 py-2 rounded-full text-[13px] font-medium"
          >
            {batchProgress ? `测速中 ${batchProgress.done}/${batchProgress.total}` : '批量测速'}
          </button>
          <button
            type="button"
            onClick={() => void handleEnableAll()}
            className="frosted-btn px-3.5 py-2 rounded-full text-[13px] font-medium"
          >
            全部启用
          </button>
          <button
            type="button"
            onClick={handleDisableAll}
            className="frosted-btn danger px-3.5 py-2 rounded-full text-[13px] font-medium"
          >
            全部禁用
          </button>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="frosted-btn primary px-4 py-2 rounded-full text-[13px] font-medium"
          >
            添加订阅源
          </button>
        </div>
      </section>

      {/* Subscriptions Panel */}
      <section className="glass-surface rounded-[16px] p-5 mb-6">
        <div className="flex items-center justify-between gap-3 mb-3">
          <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
            已配置订阅源 ({sources.length})
          </span>
          <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
            总计 {sites.length} 个站点 · 已启用 {enabledCount} 个
          </span>
        </div>
        {sources.length > 0 ? (
          <div className="space-y-2">
            {sources.map((src) => (
              <div
                key={src.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl"
                style={{ background: 'var(--bg-subcard)', border: '1px solid var(--border-subtle)' }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold truncate">{src.name}</span>
                    <span
                      className="px-2 py-0.5 rounded-full text-[11px]"
                      style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
                    >
                      {src.siteCount} 站点
                    </span>
                    {src.error && (
                      <span className="text-[11.5px] text-red-400 truncate max-w-xs">{src.error}</span>
                    )}
                  </div>
                  <div className="text-[11.5px] font-mono truncate mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    {src.url}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleSyncOne(src.id, src.name)}
                    className="frosted-btn px-3 py-1 rounded-full text-[12px]"
                  >
                    同步
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveSource(src.id, src.name)}
                    className="frosted-btn danger px-3 py-1 rounded-full text-[12px]"
                  >
                    删除
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="py-6 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
            尚未添加任何订阅源，请点击右上角「添加订阅源」
          </div>
        )}
      </section>

      {/* Site Filter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="inline-search-box w-64 sm:w-80">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" style={{ color: 'var(--text-muted)' }} className="shrink-0">
            <circle cx="11" cy="11" r="7.5" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索站点名称、来源或协议..."
            className="w-full bg-transparent outline-none text-[13px]"
            style={{ color: 'var(--text-primary)' }}
          />
          {query && (
            <button
              type="button"
              title="清空"
              onClick={() => setQuery('')}
              className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-white/15 shrink-0 cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        <div className="text-[12.5px] font-mono" style={{ color: 'var(--text-secondary)' }}>
          {batchProgress
            ? `正在并发测速 ${batchProgress.done} / ${batchProgress.total}...`
            : `显示 ${visibleSites.length} / ${sites.length} 个站点`}
        </div>
      </div>

      {/* Site List */}
      <div className="settings-card">
        {visibleSites.length > 0 ? (
          visibleSites.map((site) => {
            const testRes = testingMap[site.key];
            const isHome = site.key === homeSiteKey;
            return (
              <div key={site.key} className="settings-row">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14.5px] font-medium truncate">{site.name}</span>
                    <span
                      className="px-2 py-0.5 rounded-md text-[11px]"
                      style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
                    >
                      {siteTypeLabel(site)}
                    </span>
                    {isHome && (
                      <span
                        className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
                      >
                        当前首页源
                      </span>
                    )}
                  </div>
                  <div className="text-[12px] mt-0.5 flex flex-wrap items-center gap-2" style={{ color: 'var(--text-muted)' }}>
                    <span>{site.sourceName}</span>
                    {site.unsupported && <span className="text-amber-400">· {site.unsupported}</span>}
                    {testRes && (
                      <span
                        className="font-mono"
                        style={{ color: testRes.ok ? '#34D399' : '#F87171' }}
                      >
                        · {testRes.ok ? `连通 ${testRes.ms}ms` : testRes.message}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!site.unsupported && (
                    <button
                      type="button"
                      onClick={() => void handleTestOne(site.key)}
                      className="frosted-btn px-2.5 py-1 rounded-full text-[12px]"
                    >
                      测速
                    </button>
                  )}
                  {!isHome && site.enabled && !site.unsupported && (
                    <button
                      type="button"
                      onClick={() => void handleSetHomeSite(site)}
                      className="frosted-btn px-3 py-1 rounded-full text-[12px]"
                    >
                      设为首页源
                    </button>
                  )}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={site.enabled}
                    disabled={!!site.unsupported}
                    onClick={() => void handleToggleSite(site)}
                    className="apple-switch disabled:opacity-40"
                  >
                    <span className="knob" />
                  </button>
                </div>
              </div>
            );
          })
        ) : (
          <div className="py-16 text-center text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
            未找到匹配的影视站点
          </div>
        )}
      </div>

      {/* Add Source Modal */}
      {addOpen && (
        <div
          className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAddOpen(false);
          }}
        >
          <div className="w-full max-w-[460px] rounded-[20px] glass-strong p-6">
            <h3 className="text-[17px] font-semibold mb-1.5">添加订阅源</h3>
            <p className="text-[12.5px] mb-4" style={{ color: 'var(--text-secondary)' }}>
              输入 TVBox JSON 订阅链接，或直接导入内置推荐模板
            </p>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="订阅名称（可选）"
              className="cinema-input w-full text-[13px] mb-3"
            />
            <input
              type="text"
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleAddSource();
              }}
              placeholder="https://example.com/tvbox/config.json"
              className="cinema-input w-full font-mono text-[12.5px] mb-4"
            />

            {presets.length > 0 && (
              <div className="mb-5">
                <div className="text-[11.5px] mb-2" style={{ color: 'var(--text-muted)' }}>
                  或一键导入内置模板
                </div>
                <div className="flex flex-wrap gap-2">
                  {presets.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      disabled={adding}
                      onClick={() => void handleAddPreset(p.id)}
                      className="filter-pill px-3 py-1 rounded-full text-[12px]"
                    >
                      {p.name} ({p.siteCount}站)
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2.5">
              <button type="button" onClick={() => setAddOpen(false)} className="frosted-btn px-4 py-2 rounded-full text-[13px]">
                取消
              </button>
              <button
                type="button"
                disabled={adding}
                onClick={() => void handleAddSource()}
                className="frosted-btn primary px-5 py-2 rounded-full text-[13px] font-medium"
              >
                {adding ? '同步中...' : '保存并同步'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ScrollDock />
    </main>
  );
}
