import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, isTauriRuntime } from '@/api/tauri';
import { PosterImage } from '@/components/PosterImage';
import { ScrollDock } from '@/components/ScrollDock';
import { VodCard } from '@/components/VodCard';
import { useAppStore } from '@/store/appStore';
import type { CategoryBucket, HomeSection, SourcePresetInfo, Vod } from '@/types';
import { formatDuration, formatRelativeTime } from '@/utils/media';
import { useScrollMemory } from '@/utils/useScrollMemory';

export function HomePage() {
  useScrollMemory('home');
  const navigate = useNavigate();
  const { settings, library, sources, sites, updateSettings, refreshSourcesAndSites, showToast } =
    useAppStore();

  const [sections, setSections] = useState<HomeSection[]>([]);
  const [buckets, setBuckets] = useState<CategoryBucket[]>([]);
  const [activeBucket, setActiveBucket] = useState<string>('全部');
  const [activeSub, setActiveSub] = useState<string>('');
  const [browseItems, setBrowseItems] = useState<Vod[]>([]);
  const [browsePage, setBrowsePage] = useState(1);
  const [browseHasMore, setBrowseHasMore] = useState(false);
  const [loadingHome, setLoadingHome] = useState(false);
  const [loadingBrowse, setLoadingBrowse] = useState(false);
  const [heroIdx, setHeroIdx] = useState(0);

  const [siteMenuOpen, setSiteMenuOpen] = useState(false);
  const siteMenuRef = useRef<HTMLDivElement>(null);

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newSubName, setNewSubName] = useState('');
  const [newSubUrl, setNewSubUrl] = useState('');
  const [addingSub, setAddingSub] = useState(false);
  const [presets, setPresets] = useState<SourcePresetInfo[]>([]);

  const enabledSites = useMemo(() => sites.filter((s) => s.enabled && !s.unsupported), [sites]);
  const activeSiteKey = settings.homeSites[0] || '';
  const activeSite = useMemo(
    () => enabledSites.find((s) => s.key === activeSiteKey) || null,
    [enabledSites, activeSiteKey],
  );

  // Close home-site dropdown on outside click or Escape
  useEffect(() => {
    if (!siteMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (siteMenuRef.current && !siteMenuRef.current.contains(e.target as Node)) {
        setSiteMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSiteMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [siteMenuOpen]);

  // Load presets when no sources configured
  useEffect(() => {
    if (sources.length === 0 && isTauriRuntime()) {
      void api.presetsList().then(setPresets).catch(() => {});
    }
  }, [sources.length]);

  // Fetch home sections and category tree whenever active home site changes
  useEffect(() => {
    if (!isTauriRuntime() || !activeSiteKey) {
      setSections([]);
      setBuckets([]);
      return;
    }
    let cancelled = false;
    setLoadingHome(true);
    setActiveBucket('全部');
    setActiveSub('');
    setBrowseItems([]);
    Promise.all([api.homeList(false), api.categoryList()])
      .then(([sec, cats]) => {
        if (cancelled) return;
        setSections(sec);
        setBuckets(cats);
      })
      .catch((err) => {
        if (!cancelled) showToast(`加载首页失败：${String(err)}`);
      })
      .finally(() => {
        if (!cancelled) setLoadingHome(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSiteKey, showToast]);

  const homeVods = useMemo(() => {
    const seen = new Set<string>();
    const list: Vod[] = [];
    for (const sec of sections) {
      for (const item of sec.items) {
        const key = `${item.siteKey}::${item.vod_id}`;
        if (!seen.has(key)) {
          seen.add(key);
          list.push(item);
        }
      }
    }
    return list;
  }, [sections]);

  const heroItems = useMemo(() => homeVods.slice(0, 4), [homeVods]);

  useEffect(() => {
    if (heroItems.length <= 1) return;
    const timer = window.setInterval(() => {
      setHeroIdx((i) => (i + 1) % heroItems.length);
    }, 6500);
    return () => window.clearInterval(timer);
  }, [heroItems.length]);

  const selectHomeSite = async (siteKey: string) => {
    setSiteMenuOpen(false);
    try {
      await updateSettings({ homeSites: [siteKey] });
      const target = enabledSites.find((s) => s.key === siteKey);
      showToast(`已切换首页源：${target?.name || siteKey}`);
    } catch (err) {
      showToast(`切换失败：${String(err)}`);
    }
  };

  const loadCategory = async (bucket: string, sub: string, page: number, append: boolean) => {
    setLoadingBrowse(true);
    try {
      const res = await api.categoryBrowse(bucket, sub, page);
      const items = res.results.flatMap((r) => r.list);
      setBrowseItems((prev) => (append ? [...prev, ...items] : items));
      setBrowsePage(page);
      setBrowseHasMore(page < res.pageCount && items.length > 0);
    } catch (err) {
      showToast(`加载分类失败：${String(err)}`);
    } finally {
      setLoadingBrowse(false);
    }
  };

  const handleSelectBucket = (bucketName: string) => {
    setActiveBucket(bucketName);
    setActiveSub('');
    if (bucketName === '全部') {
      setBrowseItems([]);
      setBrowseHasMore(false);
      return;
    }
    void loadCategory(bucketName, '', 1, false);
  };

  const handleAddSource = async () => {
    const url = newSubUrl.trim();
    if (!url) {
      showToast('请输入订阅链接');
      return;
    }
    setAddingSub(true);
    try {
      const added = await api.sourcesAdd(url, newSubName.trim() || undefined);
      await api.sourcesSync(added.id);
      await refreshSourcesAndSites();
      setAddModalOpen(false);
      setNewSubName('');
      setNewSubUrl('');
      showToast(`已添加并同步订阅：${added.name}`);
    } catch (err) {
      showToast(`添加失败：${String(err)}`);
    } finally {
      setAddingSub(false);
    }
  };

  const handleUsePreset = async (presetId: string) => {
    setAddingSub(true);
    try {
      const added = await api.presetsAdd(presetId);
      await api.sourcesSync(added.id);
      await refreshSourcesAndSites();
      showToast(`已导入模板：${added.name}`);
    } catch (err) {
      showToast(`导入失败：${String(err)}`);
    } finally {
      setAddingSub(false);
    }
  };

  const openVodDetail = (vod: Vod) => {
    navigate(`/detail/${encodeURIComponent(vod.siteKey)}/${encodeURIComponent(vod.vod_id)}`, {
      state: { vod },
    });
  };

  const continueList = (library.history || []).slice(0, 4);
  const displayVods = activeBucket === '全部' ? homeVods : browseItems;
  const activeBucketObj = buckets.find((b) => b.name === activeBucket);
  const currentHero = heroItems[heroIdx % Math.max(1, heroItems.length)];

  // Empty state: no subscription sources at all
  if (sources.length === 0) {
    return (
      <main className="relative z-10 min-h-full flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-[480px] rounded-[24px] glass-surface p-10 text-center">
          <div
            className="w-14 h-14 mx-auto mb-5 rounded-2xl flex items-center justify-center"
            style={{ background: 'var(--accent-soft)', border: '1px solid var(--accent-border)', color: 'var(--accent-text)' }}
          >
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="5" width="18" height="13" rx="3" />
              <path d="M8 21h8M12 9v4M10 11h4" />
            </svg>
          </div>
          <h2 className="text-[20px] font-semibold tracking-tight mb-2">未配置影视源</h2>
          <p className="text-[13.5px] mb-7" style={{ color: 'var(--text-secondary)' }}>
            添加标准 TVBox 订阅链接，或导入内置推荐模板即可开始观影
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="frosted-btn primary px-5 py-2.5 rounded-full text-[13.5px] font-medium"
            >
              添加订阅源
            </button>
            {presets.length > 0 && (
              <button
                type="button"
                disabled={addingSub}
                onClick={() => void handleUsePreset(presets[0].id)}
                className="frosted-btn px-5 py-2.5 rounded-full text-[13.5px] font-medium"
              >
                {addingSub ? '导入中...' : `导入「${presets[0].name}」`}
              </button>
            )}
          </div>
        </div>
        {addModalOpen && (
          <AddSourceDialog
            name={newSubName}
            url={newSubUrl}
            busy={addingSub}
            onNameChange={setNewSubName}
            onUrlChange={setNewSubUrl}
            onClose={() => setAddModalOpen(false)}
            onConfirm={() => void handleAddSource()}
          />
        )}
      </main>
    );
  }

  return (
    <main className="relative z-10 w-full pb-24">
      {/* Hero Banner */}
      <section className="hero-wrapper">
        <div className="hero-container">
          {currentHero ? (
            <>
              <div className="absolute inset-0">
                <PosterImage
                  src={currentHero.vod_pic}
                  alt={currentHero.vod_name}
                  className="w-full h-full object-cover scale-105 opacity-75"
                />
              </div>
              <div className="hero-fade" />
              <div className="absolute inset-0 flex flex-col justify-end px-8 sm:px-12 pb-10 sm:pb-12 pointer-events-none">
                <div className="max-w-xl pointer-events-auto">
                  {currentHero.vod_remarks && (
                    <div className="inline-flex items-center px-3 py-1 rounded-full text-[12px] font-medium text-white/95 bg-white/15 backdrop-blur-md border border-white/15 mb-3">
                      {currentHero.vod_remarks}
                    </div>
                  )}
                  <h1 className="text-3xl sm:text-[44px] font-bold tracking-tight text-white leading-[1.12] mb-2.5 line-clamp-2">
                    {currentHero.vod_name}
                  </h1>
                  <p className="text-[14px] text-slate-200/85 tracking-wide mb-6">
                    {[currentHero.vod_year, currentHero.type_name, currentHero.siteName]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => openVodDetail(currentHero)}
                      className="frosted-btn primary inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[14px] font-medium"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M6 4l15 8-15 8V4z" />
                      </svg>
                      <span>立即观看</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openVodDetail(currentHero)}
                      className="inline-flex items-center px-6 py-2.5 rounded-full bg-white/14 hover:bg-white/22 text-white text-[14px] font-medium backdrop-blur-xl border border-white/15 transition-all cursor-pointer"
                    >
                      详情
                    </button>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div
              className="w-full h-full flex flex-col items-center justify-center text-center px-6"
              style={{ background: 'linear-gradient(135deg, #0F172A 0%, #1E293B 60%, #0B0D12 100%)' }}
            >
              <h2 className="text-[22px] font-semibold text-white mb-2">
                {activeSite ? (loadingHome ? `正在加载「${activeSite.name}」...` : '暂无推荐影片') : '未选择首页来源'}
              </h2>
              <p className="text-[13.5px] text-slate-300/80 mb-5">
                {activeSite ? '可尝试切换其他首页来源或直接搜索影片' : '请在右下角选择一个已启用站点作为首页片库'}
              </p>
              {!activeSite && enabledSites.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSiteMenuOpen(true)}
                  className="frosted-btn primary px-5 py-2 rounded-full text-[13.5px] font-medium"
                >
                  选择首页来源
                </button>
              )}
            </div>
          )}

          {/* Bottom Right: Hero Dots + Single-Select Home Site Switcher */}
          <div className="absolute right-8 sm:right-12 bottom-10 sm:bottom-12 flex items-center gap-4 z-20">
            {heroItems.length > 1 && (
              <div className="flex items-center gap-2">
                {heroItems.map((item, i) => (
                  <button
                    key={`${item.siteKey}-${item.vod_id}`}
                    type="button"
                    aria-label={`幻灯片 ${i + 1}`}
                    onClick={() => setHeroIdx(i)}
                    className={`h-[7px] rounded-full transition-all cursor-pointer ${
                      i === heroIdx ? 'w-6 bg-white' : 'w-[7px] bg-white/35'
                    }`}
                  />
                ))}
              </div>
            )}

            <div className="relative" ref={siteMenuRef}>
              <button
                type="button"
                onClick={() => setSiteMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12.5px] font-medium text-white/95 bg-black/45 hover:bg-black/62 backdrop-blur-xl border border-white/15 transition-all cursor-pointer"
              >
                <span>{activeSite ? `首页源：${activeSite.name}` : '选择首页来源'}</span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {siteMenuOpen && (
                <div className="absolute right-0 bottom-11 w-64 max-h-72 overflow-y-auto rounded-2xl glass-strong p-2.5 z-40">
                  <div className="flex items-center justify-between px-2 py-1 mb-1">
                    <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      切换首页来源（单选）
                    </span>
                    <span className="text-[11px] opacity-60" style={{ color: 'var(--text-secondary)' }}>
                      Esc
                    </span>
                  </div>
                  <div className="space-y-0.5">
                    {enabledSites.map((s) => {
                      const selected = s.key === activeSiteKey;
                      return (
                        <button
                          key={s.key}
                          type="button"
                          onClick={() => void selectHomeSite(s.key)}
                          className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[13px] hover:bg-white/10 cursor-pointer"
                          style={{
                            color: selected ? 'var(--accent-text)' : 'var(--text-primary)',
                            background: selected ? 'var(--accent-soft)' : 'transparent',
                          }}
                        >
                          <span className="truncate">{s.name}</span>
                          {selected && (
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6">
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          )}
                        </button>
                      );
                    })}
                    {enabledSites.length === 0 && (
                      <div className="px-2.5 py-4 text-center text-[12px]" style={{ color: 'var(--text-muted)' }}>
                        暂无可用站点，请前往「影视源」启用
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Continue Watching */}
      {continueList.length > 0 && (
        <section className="px-8 sm:px-12 mt-9">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-[19px] font-semibold tracking-tight">继续观看</h2>
            <button
              type="button"
              onClick={() => navigate('/library?tab=recent')}
              className="text-[13px] font-medium hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--accent-text)' }}
            >
              全部记录 →
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {continueList.map((group) => {
              const latest = group.items[0];
              const pct =
                latest.duration > 0
                  ? Math.min(100, Math.round((latest.position / latest.duration) * 100))
                  : 0;
              return (
                <article
                  key={group.key}
                  className="continue-card aspect-video"
                  onClick={() =>
                    navigate(
                      `/player/${encodeURIComponent(latest.siteKey)}/${encodeURIComponent(latest.vodId)}?line=${latest.lineIndex}&ep=${latest.epIndex}`,
                    )
                  }
                >
                  <PosterImage src={group.pic || latest.pic} alt={group.name} className="w-full h-full object-cover" />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />
                  <div className="absolute left-3.5 right-3.5 bottom-3">
                    <div className="text-[14.5px] font-semibold text-white truncate">{group.name}</div>
                    <div className="text-[12px] text-slate-300/85 mt-0.5 truncate">
                      {[latest.epName, formatDuration(latest.position), formatRelativeTime(latest.updatedAt)]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  <div className="absolute left-0 right-0 bottom-0 h-[3px] bg-white/15">
                    <div className="h-full" style={{ width: `${pct}%`, background: 'var(--accent)' }} />
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Site Library & Category Pills */}
      {activeSite && (
        <section className="px-8 sm:px-12 mt-11">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <h2 className="text-[19px] font-semibold tracking-tight">站点片库</h2>
              <span
                className="px-2.5 py-0.5 rounded-full text-[11.5px] font-medium"
                style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
              >
                {activeSite.name}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleSelectBucket('全部')}
                className={`filter-pill px-3.5 py-1 rounded-full text-[12.5px] font-medium ${activeBucket === '全部' ? 'active' : ''}`}
              >
                全部推荐
              </button>
              {buckets.map((b) => (
                <button
                  key={b.name}
                  type="button"
                  onClick={() => handleSelectBucket(b.name)}
                  className={`filter-pill px-3.5 py-1 rounded-full text-[12.5px] font-medium ${activeBucket === b.name ? 'active' : ''}`}
                >
                  {b.name}
                </button>
              ))}
            </div>
          </div>

          {activeBucketObj && activeBucketObj.subs.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 mb-5">
              <button
                type="button"
                onClick={() => {
                  setActiveSub('');
                  void loadCategory(activeBucket, '', 1, false);
                }}
                className={`px-3 py-1 rounded-full text-[12px] font-medium cursor-pointer ${
                  activeSub === '' ? 'filter-pill active' : 'filter-pill'
                }`}
              >
                全部{activeBucket}
              </button>
              {activeBucketObj.subs.map((sub) => (
                <button
                  key={sub.name}
                  type="button"
                  onClick={() => {
                    setActiveSub(sub.name);
                    void loadCategory(activeBucket, sub.name, 1, false);
                  }}
                  className={`px-3 py-1 rounded-full text-[12px] font-medium cursor-pointer ${
                    activeSub === sub.name ? 'filter-pill active' : 'filter-pill'
                  }`}
                >
                  {sub.name}
                </button>
              ))}
            </div>
          )}

          {loadingHome || (loadingBrowse && displayVods.length === 0) ? (
            <div className="poster-grid-6">
              {Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="poster-frame animate-pulse" />
              ))}
            </div>
          ) : displayVods.length > 0 ? (
            <>
              <div className="poster-grid-6">
                {displayVods.map((vod) => (
                  <VodCard
                    key={`${vod.siteKey}::${vod.vod_id}`}
                    vod={vod}
                    onClick={() => openVodDetail(vod)}
                  />
                ))}
              </div>
              {activeBucket !== '全部' && browseHasMore && (
                <div className="mt-8 flex justify-center">
                  <button
                    type="button"
                    disabled={loadingBrowse}
                    onClick={() => void loadCategory(activeBucket, activeSub, browsePage + 1, true)}
                    className="frosted-btn px-6 py-2 rounded-full text-[13px] font-medium"
                  >
                    {loadingBrowse ? '加载中...' : '加载更多'}
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="py-16 text-center text-[14px]" style={{ color: 'var(--text-secondary)' }}>
              当前分类暂无内容
            </div>
          )}
        </section>
      )}

      <ScrollDock />
    </main>
  );
}

interface AddSourceDialogProps {
  name: string;
  url: string;
  busy: boolean;
  onNameChange: (v: string) => void;
  onUrlChange: (v: string) => void;
  onClose: () => void;
  onConfirm: () => void;
}

function AddSourceDialog({
  name,
  url,
  busy,
  onNameChange,
  onUrlChange,
  onClose,
  onConfirm,
}: AddSourceDialogProps) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-black/55 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[440px] rounded-[20px] glass-strong p-6">
        <h3 className="text-[17px] font-semibold mb-1.5">添加订阅源</h3>
        <p className="text-[12.5px] mb-4" style={{ color: 'var(--text-secondary)' }}>
          支持标准 TVBox JSON 订阅链接或本地配置文件路径
        </p>
        <input
          type="text"
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="订阅名称（可选）"
          className="cinema-input w-full text-[13px] mb-3"
        />
        <input
          type="text"
          value={url}
          onChange={(e) => onUrlChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onConfirm();
          }}
          placeholder="https://example.com/tvbox/config.json"
          className="cinema-input w-full font-mono text-[12.5px] mb-5"
        />
        <div className="flex justify-end gap-2.5">
          <button type="button" onClick={onClose} className="frosted-btn px-4 py-2 rounded-full text-[13px]">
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
