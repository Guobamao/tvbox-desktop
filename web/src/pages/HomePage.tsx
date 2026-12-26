import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, isTauriRuntime } from '@/api/tauri';
import { AddSourceModal } from '@/components/AddSourceModal';
import { ContinueCard } from '@/components/ContinueCard';
import { EmptyState } from '@/components/EmptyState';
import { ScrollDock } from '@/components/ScrollDock';
import { VodCard } from '@/components/VodCard';
import { useAppStore } from '@/store/appStore';
import type {
  CategoryBucket,
  HistoryItem,
  HomeSection,
  SourcePresetInfo,
  Vod,
  VodDetail,
} from '@/types';
import { analyzeWatchState } from '@/utils/media';
import { useScrollMemory } from '@/utils/useScrollMemory';
import { HomeHero } from './home/HomeHero';

const HERO_DETAIL_TIMEOUT_MS = 6000;

const detailCache = new Map<string, VodDetail>();
const detailInflight = new Map<string, Promise<VodDetail | null>>();

interface HomeViewSnapshot {
  siteKey: string;
  sections: HomeSection[];
  buckets: CategoryBucket[];
  activeBucket: string;
  activeSub: string;
  browseItems: Vod[];
  browsePage: number;
  browseHasMore: boolean;
  heroIdx: number;
}

let homeViewSnapshot: HomeViewSnapshot | null = null;

function makeVodKey(siteKey: string, vodId: string): string {
  return `${siteKey}::${vodId}`;
}

function fetchDetailCached(siteKey: string, vodId: string): Promise<VodDetail | null> {
  if (!isTauriRuntime() || !siteKey || !vodId) return Promise.resolve(null);
  const key = makeVodKey(siteKey, vodId);
  const cached = detailCache.get(key);
  if (cached) return Promise.resolve(cached);

  const existing = detailInflight.get(key);
  if (existing) return existing;

  const task = new Promise<VodDetail | null>((resolve) => {
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, HERO_DETAIL_TIMEOUT_MS);

    api
      .detailGet(siteKey, vodId)
      .then((detail) => {
        if (detail && detail.vod_id) {
          detailCache.set(key, detail);
        }
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(detail ?? null);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(null);
        }
      })
      .finally(() => {
        detailInflight.delete(key);
      });
  });

  detailInflight.set(key, task);
  return task;
}

function sanitizeSynopsis(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/【[^】]+】/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function HomePage() {
  const navigate = useNavigate();
  const {
    settings,
    library,
    sources,
    sites,
    updateSettings,
    refreshSourcesAndSites,
    refreshLibrary,
    showToast,
  } = useAppStore();

  const enabledSites = useMemo(() => sites.filter((s) => s.enabled && !s.unsupported), [sites]);
  const activeSiteKey = settings.homeSites[0] || '';
  const activeSite = useMemo(
    () => enabledSites.find((s) => s.key === activeSiteKey) || null,
    [enabledSites, activeSiteKey],
  );

  const initialSnap =
    homeViewSnapshot && homeViewSnapshot.siteKey === activeSiteKey ? homeViewSnapshot : null;

  const [sections, setSections] = useState<HomeSection[]>(() => initialSnap?.sections ?? []);
  const [buckets, setBuckets] = useState<CategoryBucket[]>(() => initialSnap?.buckets ?? []);
  const [activeBucket, setActiveBucket] = useState<string>(() => initialSnap?.activeBucket ?? '全部');
  const [activeSub, setActiveSub] = useState<string>(() => initialSnap?.activeSub ?? '');
  const [browseItems, setBrowseItems] = useState<Vod[]>(() => initialSnap?.browseItems ?? []);
  const [browsePage, setBrowsePage] = useState(() => initialSnap?.browsePage ?? 1);
  const [browseHasMore, setBrowseHasMore] = useState(() => initialSnap?.browseHasMore ?? false);
  const [loadingHome, setLoadingHome] = useState(false);
  const [loadingBrowse, setLoadingBrowse] = useState(false);

  const [heroIdx, setHeroIdx] = useState(() => initialSnap?.heroIdx ?? 0);
  const [heroPaused, setHeroPaused] = useState(false);
  const [heroDetails, setHeroDetails] = useState<Record<string, VodDetail>>({});
  const [heroBackdrops, setHeroBackdrops] = useState<Record<string, string>>({});
  const [heroBackdropsReady, setHeroBackdropsReady] = useState<Record<string, boolean>>({});
  const heroBackdropRequestedRef = useRef<Set<string>>(new Set());
  const [heroMedia, setHeroMedia] = useState<
    Record<string, { mode: 'landscape-hd' | 'card' | 'failed'; ratio?: number }>
  >({});

  const [siteMenuOpen, setSiteMenuOpen] = useState(false);
  const siteMenuRef = useRef<HTMLDivElement>(null);
  const loadedSiteKeyRef = useRef<string>(initialSnap ? initialSnap.siteKey : '');

  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newSubName, setNewSubName] = useState('');
  const [newSubUrl, setNewSubUrl] = useState('');
  const [addingSub, setAddingSub] = useState(false);
  const [presets, setPresets] = useState<SourcePresetInfo[]>([]);

  const homeContentReady =
    sources.length === 0 || !activeSiteKey || (!loadingHome && !loadingBrowse && (sections.length > 0 || browseItems.length > 0));
  useScrollMemory('home', homeContentReady);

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

  // Fetch home sections and category tree whenever active home site changes (reuse snapshot when returning)
  useEffect(() => {
    if (!isTauriRuntime() || !activeSiteKey) {
      loadedSiteKeyRef.current = '';
      setSections([]);
      setBuckets([]);
      return;
    }
    if (homeViewSnapshot && homeViewSnapshot.siteKey === activeSiteKey && homeViewSnapshot.sections.length > 0) {
      loadedSiteKeyRef.current = activeSiteKey;
      setSections(homeViewSnapshot.sections);
      setBuckets(homeViewSnapshot.buckets);
      setActiveBucket(homeViewSnapshot.activeBucket);
      setActiveSub(homeViewSnapshot.activeSub);
      setBrowseItems(homeViewSnapshot.browseItems);
      setBrowsePage(homeViewSnapshot.browsePage);
      setBrowseHasMore(homeViewSnapshot.browseHasMore);
      setHeroIdx(homeViewSnapshot.heroIdx);
      return;
    }
    let cancelled = false;
    loadedSiteKeyRef.current = '';
    homeViewSnapshot = null;
    setLoadingHome(true);
    setSections([]);
    setBuckets([]);
    setActiveBucket('全部');
    setActiveSub('');
    setBrowseItems([]);
    setBrowseHasMore(false);
    setHeroIdx(0);
    Promise.all([api.homeList(false), api.categoryList()])
      .then(([sec, cats]) => {
        if (cancelled) return;
        loadedSiteKeyRef.current = activeSiteKey;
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

  // Keep in-memory snapshot synced only for the site whose data is actually loaded
  useEffect(() => {
    if (!activeSiteKey || loadedSiteKeyRef.current !== activeSiteKey) return;
    homeViewSnapshot = {
      siteKey: activeSiteKey,
      sections,
      buckets,
      activeBucket,
      activeSub,
      browseItems,
      browsePage,
      browseHasMore,
      heroIdx,
    };
  }, [
    activeSiteKey,
    sections,
    buckets,
    activeBucket,
    activeSub,
    browseItems,
    browsePage,
    browseHasMore,
    heroIdx,
  ]);

  const homeVods = useMemo(() => {
    const seen = new Set<string>();
    const list: Vod[] = [];
    for (const sec of sections) {
      for (const item of sec.items) {
        const key = makeVodKey(item.siteKey, item.vod_id);
        if (!seen.has(key)) {
          seen.add(key);
          list.push(item);
        }
      }
    }
    return list;
  }, [sections]);

  // Prefer items with distinct non-empty artwork for Hero carousel
  const heroItems = useMemo(() => {
    const picked: Vod[] = [];
    const seenPics = new Set<string>();
    for (const vod of homeVods) {
      if (picked.length >= 5) break;
      const pic = (vod.vod_pic || '').trim();
      if (!pic || seenPics.has(pic)) continue;
      seenPics.add(pic);
      picked.push(vod);
    }
    return picked.length > 0 ? picked : homeVods.slice(0, 5);
  }, [homeVods]);

  const continueList = useMemo(() => (library.history || []).slice(0, 4), [library.history]);

  // Background enrich: fetch vodDetail for Hero items & completed continue-watching items without blocking UI
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;

    const targets: Array<{ siteKey: string; vodId: string }> = [];
    const seen = new Set<string>();

    for (const vod of heroItems) {
      const k = makeVodKey(vod.siteKey, vod.vod_id);
      if (!seen.has(k)) {
        seen.add(k);
        targets.push({ siteKey: vod.siteKey, vodId: vod.vod_id });
      }
    }

    for (const group of continueList) {
      const latest = group.items[0];
      if (!latest) continue;
      const state = analyzeWatchState(latest);
      if (state.epCompleted) {
        const k = makeVodKey(latest.siteKey, latest.vodId);
        if (!seen.has(k)) {
          seen.add(k);
          targets.push({ siteKey: latest.siteKey, vodId: latest.vodId });
        }
      }
    }

    if (targets.length === 0) return;

    // Seed immediately from cache if available
    const cachedUpdates: Record<string, VodDetail> = {};
    let hasCached = false;
    for (const t of targets) {
      const k = makeVodKey(t.siteKey, t.vodId);
      const hit = detailCache.get(k);
      if (hit) {
        cachedUpdates[k] = hit;
        hasCached = true;
      }
    }
    if (hasCached) {
      setHeroDetails((prev) => ({ ...prev, ...cachedUpdates }));
    }

    for (const t of targets) {
      const k = makeVodKey(t.siteKey, t.vodId);
      if (detailCache.has(k)) continue;
      void fetchDetailCached(t.siteKey, t.vodId).then((detail) => {
        if (cancelled || !detail) return;
        setHeroDetails((prev) => (prev[k] ? prev : { ...prev, [k]: detail }));
      });
    }

    return () => {
      cancelled = true;
    };
  }, [heroItems, continueList]);

  // Auto-advance Hero carousel (paused while hovered or menu open)
  useEffect(() => {
    if (heroItems.length <= 1 || heroPaused || siteMenuOpen) return;
    const timer = window.setInterval(() => {
      setHeroIdx((i) => (i + 1) % heroItems.length);
    }, 7000);
    return () => window.clearInterval(timer);
  }, [heroItems.length, heroPaused, siteMenuOpen]);

  const findLatestHistory = useCallback(
    (siteKey: string, vodId: string): HistoryItem | null => {
      for (const group of library.history || []) {
        const hit = group.items.find((it) => it.siteKey === siteKey && it.vodId === vodId);
        if (hit) return hit;
      }
      return null;
    },
    [library.history],
  );

  const openVodDetail = useCallback(
    (vod: Vod) => {
      const cached = detailCache.get(makeVodKey(vod.siteKey, vod.vod_id));
      navigate(`/detail/${encodeURIComponent(vod.siteKey)}/${encodeURIComponent(vod.vod_id)}`, {
        state: cached ? { vod, detail: cached } : { vod },
      });
    },
    [navigate],
  );

  const launchPlay = useCallback(
    async (
      siteKey: string,
      vodId: string,
      opts?: {
        historyItem?: HistoryItem | null;
        detail?: VodDetail | null;
      },
    ) => {
      const key = makeVodKey(siteKey, vodId);
      const cachedDetail = opts?.detail ?? heroDetails[key] ?? detailCache.get(key) ?? null;
      const latest = opts?.historyItem !== undefined ? opts.historyItem : findLatestHistory(siteKey, vodId);

      let targetLine = 0;
      let targetEp = 0;
      let shouldRestart = false;

      if (latest) {
        const state = analyzeWatchState(latest, cachedDetail);
        if (state.nextEp) {
          targetLine = state.nextEp.lineIndex;
          targetEp = state.nextEp.epIndex;
        } else if (state.epCompleted) {
          targetLine = Math.max(0, latest.lineIndex);
          targetEp = Math.max(0, latest.epIndex);
          shouldRestart = true;
        } else {
          targetLine = Math.max(0, latest.lineIndex);
          targetEp = Math.max(0, latest.epIndex);
        }

        // Fallback to first line if cached detail confirms saved line index is out of range
        if (cachedDetail && cachedDetail.lines.length > 0 && targetLine >= cachedDetail.lines.length) {
          targetLine = 0;
          if (targetEp >= (cachedDetail.lines[0]?.episodes.length || 0)) {
            targetEp = 0;
          }
        }
      }

      // Reset saved position so PlayerPage starts cleanly from 00:00 when rewatching a completed item
      if (shouldRestart && latest && isTauriRuntime()) {
        try {
          await api.historyRecord({
            siteKey: latest.siteKey,
            siteName: latest.siteName,
            vodId: latest.vodId,
            name: latest.name,
            pic: latest.pic,
            lineIndex: targetLine,
            epIndex: targetEp,
            epName: latest.epName,
            position: 0,
            duration: latest.duration,
          });
          await refreshLibrary();
        } catch {
          // Ignore persistence error and still navigate to player
        }
      }

      navigate(
        `/player/${encodeURIComponent(siteKey)}/${encodeURIComponent(vodId)}?line=${targetLine}&ep=${targetEp}`,
        cachedDetail ? { state: { detail: cachedDetail } } : undefined,
      );
    },
    [heroDetails, findLatestHistory, navigate, refreshLibrary],
  );

  const selectHomeSite = async (siteKey: string) => {
    setSiteMenuOpen(false);
    if (siteKey === activeSiteKey) return;
    loadedSiteKeyRef.current = '';
    homeViewSnapshot = null;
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

  const handleHeroImageLoad = useCallback((key: string, info: { width: number; height: number }) => {
    const ratio = info.width / Math.max(1, info.height);
    const mode: 'landscape-hd' | 'card' = info.width >= 600 && ratio > 1.15 ? 'landscape-hd' : 'card';
    setHeroMedia((prev) => {
      const cur = prev[key];
      if (cur && cur.mode === mode && cur.ratio === ratio) return prev;
      return { ...prev, [key]: { mode, ratio } };
    });
  }, []);

  // Resolve TMDB 16:9 backdrops for hero slides in background (cached in Rust data/tmdb_cache.json)
  useEffect(() => {
    if (!isTauriRuntime() || heroItems.length === 0) return;
    heroItems.forEach((item) => {
      const key = makeVodKey(item.siteKey, item.vod_id);
      if (heroBackdropRequestedRef.current.has(key)) return;
      heroBackdropRequestedRef.current.add(key);
      const year = heroDetails[key]?.vod_year || item.vod_year;
      void api.tmdbBackdrop(item.vod_name, year).then((url) => {
        if (url) {
          setHeroBackdrops((prev) => (prev[key] === url ? prev : { ...prev, [key]: url }));
        }
      });
    });
  }, [heroItems, heroDetails]);

  const handleHeroImageError = useCallback((key: string) => {
    setHeroMedia((prev) => (prev[key]?.mode === 'failed' ? prev : { ...prev, [key]: { mode: 'failed' } }));
  }, []);

  const displayVods = activeBucket === '全部' ? homeVods : browseItems;
  const activeBucketObj = buckets.find((b) => b.name === activeBucket);
  const safeHeroIdx = heroItems.length > 0 ? heroIdx % heroItems.length : 0;

  // Empty state: no subscription sources configured
  if (sources.length === 0) {
    return (
      <main className="relative z-10 min-h-full flex items-center justify-center px-6 pt-20 pb-14 page-enter">
        <div className="w-full max-w-[520px] rounded-[24px] surface-solid p-11 text-center relative overflow-hidden">
          <div
            className="w-16 h-16 mx-auto mb-6 rounded-[20px] flex items-center justify-center"
            style={{
              background: 'var(--accent-soft)',
              border: '1px solid var(--accent-border)',
              color: 'var(--accent-text)',
              boxShadow: '0 10px 30px -10px var(--accent-glow)',
            }}
          >
            <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2.5" y="4.5" width="19" height="13" rx="3" />
              <path d="M8 21h8" />
              <path d="M10.5 8.5l4.5 2.5-4.5 2.5v-5z" fill="currentColor" stroke="none" />
            </svg>
          </div>
          <h2 className="text-[24px] font-semibold tracking-tight mb-2.5">开启私人影院</h2>
          <p className="text-[14px] leading-relaxed max-w-[360px] mx-auto mb-8" style={{ color: 'var(--text-secondary)' }}>
            尚未配置影视源。添加标准 TVBox 订阅链接或导入推荐模板，即可呈现精选片单与 4K 原画播放。
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="frosted-btn primary px-6 py-2.5 rounded-full text-[14px] font-medium"
            >
              添加影视源
            </button>
            {presets.length > 0 && (
              <button
                type="button"
                disabled={addingSub}
                onClick={() => void handleUsePreset(presets[0].id)}
                className="frosted-btn px-6 py-2.5 rounded-full text-[14px] font-medium"
              >
                {addingSub ? '导入中...' : `导入「${presets[0].name}」`}
              </button>
            )}
          </div>
        </div>
        <AddSourceModal
          open={addModalOpen}
          name={newSubName}
          url={newSubUrl}
          busy={addingSub}
          presets={presets}
          onNameChange={setNewSubName}
          onUrlChange={setNewSubUrl}
          onSelectPreset={(id) => void handleUsePreset(id)}
          onClose={() => setAddModalOpen(false)}
          onConfirm={() => void handleAddSource()}
        />
      </main>
    );
  }

  // Full-page centered empty state when no home site is selected and no Continue Watching items exist
  if (!activeSite && continueList.length === 0) {
    return (
      <main className="home-empty-viewport page-enter">
        <div className="home-empty-glow" aria-hidden="true" />
        <div className="home-empty-card">
          <div
            className="w-[52px] h-[52px] mx-auto mb-5 rounded-[16px] flex items-center justify-center"
            style={{
              background: 'rgba(59, 130, 246, 0.12)',
              border: '1px solid rgba(59, 130, 246, 0.24)',
              color: '#60A5FA',
            }}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="3" />
              <path d="M8 2h8" />
              <path d="M10.5 9.5l4.5 2.5-4.5 2.5v-5z" />
            </svg>
          </div>
          <h2 className="text-[22px] font-semibold tracking-tight mb-2" style={{ color: 'var(--text-primary)' }}>
            未选择首页来源
          </h2>
          <p className="text-[13.5px] leading-relaxed mb-7" style={{ color: 'var(--text-secondary)' }}>
            请选择一个已启用站点作为首页片库
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 relative" ref={siteMenuRef}>
            {enabledSites.length > 0 && (
              <button
                type="button"
                onClick={() => setSiteMenuOpen((v) => !v)}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[13.5px] font-medium transition-all active:scale-[0.98] cursor-pointer"
                style={{ boxShadow: '0 6px 18px rgba(59, 130, 246, 0.28)' }}
              >
                <span>选择首页来源</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => navigate('/sources')}
              className="frosted-btn px-5 py-2.5 rounded-full text-[13.5px] font-medium"
            >
              管理影视源
            </button>

            {siteMenuOpen && enabledSites.length > 0 && (
              <div className="absolute left-1/2 -translate-x-1/2 top-full mt-3 w-64 max-h-72 overflow-y-auto rounded-2xl surface-glass-strong p-2.5 z-40 text-left">
                <div className="flex items-center justify-between px-2 py-1 mb-1">
                  <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                    切换首页来源
                  </span>
                  <span className="text-[11px] opacity-60" style={{ color: 'var(--text-secondary)' }}>
                    Esc
                  </span>
                </div>
                <div className="space-y-0.5">
                  {enabledSites.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      onClick={() => void selectHomeSite(s.key)}
                      className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[13px] hover:bg-[var(--chip-hover)] cursor-pointer transition-colors"
                      style={{ color: 'var(--text-primary)' }}
                    >
                      <span className="truncate">{s.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="relative z-10 w-full pb-20">
      {/* Apple TV Style Full-Width Immersive Hero Carousel */}
      <HomeHero
        heroItems={heroItems}
        safeHeroIdx={safeHeroIdx}
        setHeroIdx={setHeroIdx}
        setHeroPaused={setHeroPaused}
        heroDetails={heroDetails}
        heroMedia={heroMedia}
        heroBackdrops={heroBackdrops}
        heroBackdropsReady={heroBackdropsReady}
        setHeroBackdrops={setHeroBackdrops}
        setHeroBackdropsReady={setHeroBackdropsReady}
        handleHeroImageLoad={handleHeroImageLoad}
        handleHeroImageError={handleHeroImageError}
        makeVodKey={makeVodKey}
        sanitizeSynopsis={sanitizeSynopsis}
        findLatestHistory={findLatestHistory}
        launchPlay={launchPlay}
        openVodDetail={openVodDetail}
        activeSite={activeSite}
        activeSiteKey={activeSiteKey}
        enabledSites={enabledSites}
        loadingHome={loadingHome}
        siteMenuOpen={siteMenuOpen}
        setSiteMenuOpen={setSiteMenuOpen}
        siteMenuRef={siteMenuRef}
        selectHomeSite={selectHomeSite}
        onManageSources={() => navigate('/sources')}
      />

      {/* Continue Watching */}
      {continueList.length > 0 && (
        <section className="px-6 lg:px-12 mt-10">
          <div className="flex items-baseline justify-between mb-5">
            <h2 className="text-[21px] font-semibold tracking-tight">继续观看</h2>
            <button
              type="button"
              onClick={() => navigate('/library?tab=recent')}
              className="text-[13px] font-medium hover:opacity-80 transition-opacity cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              全部记录 →
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {continueList.map((group) => (
              <ContinueCard
                key={group.key}
                group={group}
                detail={heroDetails[makeVodKey(group.items[0]?.siteKey || '', group.items[0]?.vodId || '')]}
                onPlay={(latest, detail) =>
                  void launchPlay(latest.siteKey, latest.vodId, { historyItem: latest, detail })
                }
              />
            ))}
          </div>
        </section>
      )}

      {/* Popular Recommendations / Site Library */}
      {activeSite && (
        <section className="px-6 lg:px-12 mt-12">
          <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
            <div className="flex items-baseline gap-3">
              <h2 className="text-[21px] font-semibold tracking-tight">
                {activeBucket === '全部' ? '热门推荐' : activeBucket}
              </h2>
              <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                {activeSite.name}
              </span>
            </div>

            {buckets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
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
            )}
          </div>

          {activeBucketObj && activeBucketObj.subs.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 mb-6 -mt-2">
              <button
                type="button"
                onClick={() => {
                  setActiveSub('');
                  void loadCategory(activeBucket, '', 1, false);
                }}
                className={`px-3 py-1 rounded-full text-[12px] font-medium cursor-pointer filter-pill ${
                  activeSub === '' ? 'active' : ''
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
                  className={`px-3 py-1 rounded-full text-[12px] font-medium cursor-pointer filter-pill ${
                    activeSub === sub.name ? 'active' : ''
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
                    key={makeVodKey(vod.siteKey, vod.vod_id)}
                    pic={vod.vod_pic}
                    title={vod.vod_name}
                    remarks={vod.vod_remarks}
                    score={vod.vod_score}
                    subtitle={[vod.vod_year, vod.type_name].filter(Boolean).join(' · ')}
                    detailLabel="详情"
                    onPlay={() => void launchPlay(vod.siteKey, vod.vod_id)}
                    onClick={() => openVodDetail(vod)}
                  />
                ))}
              </div>
              {activeBucket !== '全部' && browseHasMore && (
                <div className="mt-10 flex justify-center">
                  <button
                    type="button"
                    disabled={loadingBrowse}
                    onClick={() => void loadCategory(activeBucket, activeSub, browsePage + 1, true)}
                    className="frosted-btn px-7 py-2.5 rounded-full text-[13px] font-medium"
                  >
                    {loadingBrowse ? '加载中...' : '加载更多'}
                  </button>
                </div>
              )}
            </>
          ) : (
            <EmptyState
              compact
              icon={
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <line x1="8" y1="20" x2="16" y2="20" />
                  <path d="M7 9h10M7 13h6" />
                </svg>
              }
              title="当前分类暂无内容"
              description="可切换其他分类标签或首页来源"
            />
          )}
        </section>
      )}

      <ScrollDock subtle />
    </main>
  );
}
