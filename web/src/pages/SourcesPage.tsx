import { useEffect, useMemo, useRef, useState } from 'react';
import { api, isTauriRuntime } from '@/api/tauri';
import { AddSourceModal } from '@/components/AddSourceModal';
import { EmptyState } from '@/components/EmptyState';
import { ScrollDock } from '@/components/ScrollDock';
import { SearchInput } from '@/components/SearchInput';
import { useAppStore } from '@/store/appStore';
import type { ConfigSource, Site, SourcePresetInfo, TestResult } from '@/types';
import { formatRelativeTime } from '@/utils/media';
import { useScrollMemory } from '@/utils/useScrollMemory';

function siteTypeLabel(site: Site): string {
  if (site.unsupported) return '暂不支持';
  if (site.type === 3 || site.type === 4) return 'CMS API';
  if (site.type === 1) return 'HTML 规则';
  if (site.type === 'netdisk_spider') return '网盘蜘蛛';
  if (site.type === 't4') return 'T4 远程';
  return String(site.type);
}

function SourceStatusBadge({ src, syncing }: { src: ConfigSource; syncing: boolean }) {
  if (syncing) {
    return (
      <span
        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0"
        style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: 'var(--accent)' }} />
        同步中
      </span>
    );
  }
  if (src.error) {
    return (
      <span
        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0"
        style={{ background: 'var(--danger-soft)', color: 'var(--danger-text)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--danger)' }} />
        同步失败
      </span>
    );
  }
  if (src.lastSync > 0) {
    return (
      <span
        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0"
        style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
      >
        <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--success)' }} />
        已连接
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium shrink-0"
      style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
      待同步
    </span>
  );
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
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [testingMap, setTestingMap] = useState<Record<string, TestResult>>({});
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<ConfigSource | null>(null);
  const [formName, setFormName] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [savingSource, setSavingSource] = useState(false);
  const [presets, setPresets] = useState<SourcePresetInfo[]>([]);

  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (modalOpen && !editingSource && isTauriRuntime()) {
      void api.presetsList().then(setPresets).catch(() => {});
    }
  }, [modalOpen, editingSource]);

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

  const enabledCount = useMemo(
    () => sites.filter((s) => s.enabled && !s.unsupported).length,
    [sites],
  );

  const openAddModal = () => {
    setEditingSource(null);
    setFormName('');
    setFormUrl('');
    setModalOpen(true);
  };

  const openEditModal = (src: ConfigSource) => {
    setEditingSource(src);
    setFormName(src.name);
    setFormUrl(src.url);
    setModalOpen(true);
  };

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
    setSyncingId(id);
    try {
      await api.sourcesSync(id);
      await refreshSourcesAndSites();
      showToast(`已同步「${name}」`);
    } catch (err) {
      showToast(`同步失败：${String(err)}`);
    } finally {
      setSyncingId(null);
    }
  };

  const handleRemoveSource = (id: string, name: string) => {
    openConfirm({
      title: '删除订阅源',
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

  const handleSaveSource = async () => {
    const url = formUrl.trim();
    if (!url) return showToast('请输入订阅链接');
    setSavingSource(true);
    try {
      if (editingSource) {
        await api.sourcesUpdate(editingSource.id, {
          name: formName.trim() || editingSource.name,
          url,
        });
        await api.sourcesSync(editingSource.id);
        await refreshSourcesAndSites();
        setModalOpen(false);
        showToast(`已更新并同步「${formName.trim() || editingSource.name}」`);
      } else {
        const added = await api.sourcesAdd(url, formName.trim() || undefined);
        await api.sourcesSync(added.id);
        await refreshSourcesAndSites();
        setModalOpen(false);
        setFormName('');
        setFormUrl('');
        showToast(`已添加并同步「${added.name}」`);
      }
    } catch (err) {
      showToast(`${editingSource ? '更新' : '添加'}失败：${String(err)}`);
    } finally {
      setSavingSource(false);
    }
  };

  const handleAddPreset = async (presetId: string) => {
    setSavingSource(true);
    try {
      const added = await api.presetsAdd(presetId);
      await api.sourcesSync(added.id);
      await refreshSourcesAndSites();
      setModalOpen(false);
      showToast(`已导入模板「${added.name}」`);
    } catch (err) {
      showToast(`导入失败：${String(err)}`);
    } finally {
      setSavingSource(false);
    }
  };

  const handleExportSources = () => {
    if (sources.length === 0) return showToast('暂无可导出的订阅源');
    const payload = {
      exportedAt: new Date().toISOString(),
      sources: sources.map((s) => ({ name: s.name, url: s.url, kind: s.kind })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tvbox-sources-backup.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 ${sources.length} 个订阅源配置`);
  };

  const handleImportSourcesFile = async (file: File) => {
    try {
      const raw = JSON.parse(await file.text()) as
        | { sources?: Array<{ name?: string; url?: string }> }
        | Array<{ name?: string; url?: string }>;
      const list = Array.isArray(raw) ? raw : Array.isArray(raw?.sources) ? raw.sources : [];
      const valid = list.filter((item) => typeof item?.url === 'string' && item.url.trim().length > 0);
      if (valid.length === 0) {
        showToast('文件中未找到有效的订阅源链接');
        return;
      }
      const existingUrls = new Set(sources.map((s) => s.url.trim()));
      let imported = 0;
      for (const item of valid) {
        const u = item.url!.trim();
        if (existingUrls.has(u)) continue;
        const added = await api.sourcesAdd(u, item.name?.trim() || undefined);
        await api.sourcesSync(added.id).catch(() => {});
        existingUrls.add(u);
        imported++;
      }
      await refreshSourcesAndSites();
      showToast(imported > 0 ? `已导入并同步 ${imported} 个新订阅源` : '文件中订阅源均已存在');
    } catch (err) {
      showToast(`导入失败：${String(err)}`);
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
    if (keys.length === 0) return showToast('没有可启用的站点');
    try {
      await api.sitesSetManyEnabled(keys, true);
      await refreshSourcesAndSites();
      showToast(`已启用 ${keys.length} 个站点`);
    } catch (err) {
      showToast(`批量启用失败：${String(err)}`);
    }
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
    setTestingKey(key);
    try {
      const res = await api.sitesTest(key);
      setTestingMap((prev) => ({ ...prev, [key]: res }));
      showToast(res.ok ? `站点连通正常 (${res.ms}ms)` : `测速失败：${res.message}`);
      return res;
    } catch (err) {
      const message = String(err);
      setTestingMap((prev) => ({ ...prev, [key]: { ok: false, ms: 0, message } }));
      showToast(`测速失败：${message}`);
      return null;
    } finally {
      setTestingKey((cur) => (cur === key ? null : cur));
    }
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
          const res = await api.sitesTest(cur.key);
          setTestingMap((prev) => ({ ...prev, [cur.key]: res }));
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
    try {
      await updateSettings({ homeSites: [site.key] });
      showToast(`已设「${site.name}」为首页源`);
    } catch (err) {
      showToast(`设置首页源失败：${String(err)}`);
    }
  };

  return (
    <main className="relative z-10 max-w-[1440px] mx-auto px-6 sm:px-10 pt-8 pb-24">
      <section className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-[28px] sm:text-[30px] font-bold tracking-tight">影视源管理</h1>
          <p className="mt-1 text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
            多订阅源管理、站点连通性测速与首页来源设置
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={syncingAll}
            onClick={() => void handleSyncAll()}
            className="frosted-btn px-3.5 py-2 rounded-full text-[13px] font-medium"
          >
            {syncingAll ? '同步中...' : '同步全部'}
          </button>
          <button
            type="button"
            onClick={handleExportSources}
            className="frosted-btn px-3.5 py-2 rounded-full text-[13px] font-medium"
          >
            导出
          </button>
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="frosted-btn px-3.5 py-2 rounded-full text-[13px] font-medium"
          >
            导入
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportSourcesFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={openAddModal}
            className="frosted-btn primary px-4 py-2 rounded-full text-[13px] font-medium"
          >
            添加订阅源
          </button>
        </div>
      </section>

      {/* Subscriptions Panel (Solid Surface) */}
      <section className="surface-solid rounded-[16px] p-5 mb-7">
        <div className="flex items-center justify-between gap-3 mb-3.5">
          <span className="text-[13px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            订阅源列表 ({sources.length})
          </span>
          <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
            总计 {sites.length} 个站点 · 已启用 {enabledCount} 个
          </span>
        </div>
        {sources.length > 0 ? (
          <div className="space-y-2.5">
            {sources.map((src) => {
              const isSyncing = syncingAll || syncingId === src.id;
              return (
                <div
                  key={src.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl"
                  style={{ background: 'var(--bg-subcard)', border: '1px solid var(--border-subtle)' }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-semibold truncate">{src.name}</span>
                      <SourceStatusBadge src={src} syncing={isSyncing} />
                      <span
                        className="px-2 py-0.5 rounded-full text-[11px]"
                        style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
                      >
                        {src.siteCount} 站点
                      </span>
                      {src.lastSync > 0 && (
                        <span className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                          更新于 {formatRelativeTime(src.lastSync)}
                        </span>
                      )}
                    </div>
                    <div className="text-[11.5px] font-mono truncate mt-1" style={{ color: 'var(--text-muted)' }}>
                      {src.url}
                    </div>
                    {src.error && (
                      <div className="text-[11.5px] mt-1 truncate" style={{ color: 'var(--danger-text)' }}>
                        错误：{src.error}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={isSyncing}
                      onClick={() => void handleSyncOne(src.id, src.name)}
                      className="frosted-btn px-3 py-1 rounded-full text-[12px]"
                    >
                      {isSyncing ? '同步中...' : '同步'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(src)}
                      className="frosted-btn px-3 py-1 rounded-full text-[12px]"
                    >
                      编辑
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
              );
            })}
          </div>
        ) : (
          <EmptyState
            compact
            icon={
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 8v8M8 12h8" />
              </svg>
            }
            title="尚未添加任何订阅源"
            description="点击「添加订阅源」或导入已有备份文件，即可启用全站片源与聚合搜索"
            actions={[{ label: '添加订阅源', primary: true, onClick: openAddModal }]}
          />
        )}
      </section>

      {/* Site Filter & Batch Actions Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="搜索站点名称、来源或协议..."
          className="w-64 sm:w-80"
        />
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] font-mono mr-1" style={{ color: 'var(--text-muted)' }}>
            {batchProgress
              ? `测速 ${batchProgress.done}/${batchProgress.total}`
              : `${visibleSites.length}/${sites.length} 站点`}
          </span>
          <button
            type="button"
            disabled={!!batchProgress}
            onClick={() => void handleBatchTest()}
            className="frosted-btn px-3 py-1.5 rounded-full text-[12px] font-medium"
          >
            {batchProgress ? `测速中 ${batchProgress.done}/${batchProgress.total}` : '批量测速'}
          </button>
          <button
            type="button"
            onClick={() => void handleEnableAll()}
            className="frosted-btn px-3 py-1.5 rounded-full text-[12px] font-medium"
          >
            全部启用
          </button>
          <button
            type="button"
            onClick={handleDisableAll}
            className="frosted-btn danger px-3 py-1.5 rounded-full text-[12px] font-medium"
          >
            全部禁用
          </button>
        </div>
      </div>

      {/* Site List (Solid Surface) */}
      <div className="settings-card">
        {visibleSites.length > 0 ? (
          visibleSites.map((site) => {
            const testRes = testingMap[site.key];
            const isTesting = testingKey === site.key;
            const isHome = site.key === homeSiteKey;
            return (
              <div key={site.key} className="settings-row">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-medium truncate">{site.name}</span>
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
                    {site.unsupported && <span style={{ color: 'var(--warn-text)' }}>· {site.unsupported}</span>}
                    {isTesting ? (
                      <span style={{ color: 'var(--accent-text)' }}>· 正在检测连通性...</span>
                    ) : (
                      testRes && (
                        <span
                          className="font-mono"
                          style={{ color: testRes.ok ? 'var(--success-text)' : 'var(--danger-text)' }}
                        >
                          · {testRes.ok ? `连通 ${testRes.ms}ms` : testRes.message}
                        </span>
                      )
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {!site.unsupported && (
                    <button
                      type="button"
                      disabled={isTesting}
                      onClick={() => void handleTestOne(site.key)}
                      className="frosted-btn px-2.5 py-1 rounded-full text-[12px]"
                    >
                      {isTesting ? '检测中' : '测速'}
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
          <EmptyState
            compact
            icon={
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="7.5" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
            }
            title="未找到匹配的影视站点"
            description={q ? '可清空关键词查看全部已同步站点' : '添加并同步订阅源后将在此展示下属站点'}
            actions={q ? [{ label: '清空筛选', onClick: () => setQuery('') }] : undefined}
          />
        )}
      </div>

      <AddSourceModal
        open={modalOpen}
        mode={editingSource ? 'edit' : 'add'}
        name={formName}
        url={formUrl}
        busy={savingSource}
        presets={presets}
        onNameChange={setFormName}
        onUrlChange={setFormUrl}
        onSelectPreset={(id) => void handleAddPreset(id)}
        onClose={() => setModalOpen(false)}
        onConfirm={() => void handleSaveSource()}
      />

      <ScrollDock subtle />
    </main>
  );
}
