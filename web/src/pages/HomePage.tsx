import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, isTauriRuntime } from '@/api/tauri';
import { AddSourceModal } from '@/components/AddSourceModal';
import { PosterImage } from '@/components/PosterImage';
import { ScrollDock } from '@/components/ScrollDock';
import { useAppStore } from '@/store/appStore';
import type {
  CategoryBucket,
  HistoryGroup,
  HistoryItem,
  HomeSection,
  SourcePresetInfo,
  Vod,
  VodDetail,
} from '@/types';
import { formatDuration, formatRelativeTime } from '@/utils/media';
import { useScrollMemory } from '@/utils/useScrollMemory';

const HERO_DETAIL_TIMEOUT_MS = 6000;
const COMPLETED_RATIO_THRESHOLD = 0.95;
const COMPLETED_REMAINING_SEC = 60;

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

interface WatchState {
  validDuration: boolean;
  progressPct: number;
  remainingSec: number;
  epCompleted: boolean;
  seriesCompleted: boolean;
  nextEp: { lineIndex: number; epIndex: number; epName: string } | null;
}

function analyzeWatchState(item: HistoryItem, detail?: VodDetail | null): WatchState {
  const duration = Number.isFinite(item.duration) && item.duration > 0 ? item.duration : 0;
  const rawPos = Number.isFinite(item.position) ? item.position : 0;
  const validDuration = duration > 0;
  const clampedPos = validDuration ? Math.max(0, Math.min(rawPos, duration)) : Math.max(0, rawPos);
  const remainingSec = validDuration ? Math.max(0, duration - clampedPos) : 0;
  const progressPct = validDuration ? Math.min(100, Math.round((clampedPos / duration) * 100)) : 0;

  const epCompleted =
    validDuration &&
    (clampedPos / duration >= COMPLETED_RATIO_THRESHOLD || remainingSec <= COMPLETED_REMAINING_SEC);

  let nextEp: WatchState['nextEp'] = null;
  let seriesCompleted = epCompleted;

  if (epCompleted && detail && detail.lines.length > 0) {
    const lineIdx = item.lineIndex >= 0 && item.lineIndex < detail.lines.length ? item.lineIndex : 0;
    const eps = detail.lines[lineIdx]?.episodes || [];
    if (item.epIndex >= 0 && item.epIndex + 1 < eps.length) {
      const next = eps[item.epIndex + 1];
      nextEp = { lineIndex: lineIdx, epIndex: item.epIndex + 1, epName: next.name };
      seriesCompleted = false;
    } else if (eps.length > 0 && item.epIndex < eps.length - 1) {
      seriesCompleted = false;
    }
  }

  return {
    validDuration,
    progressPct,
    remainingSec,
    epCompleted,
    seriesCompleted,
    nextEp,
  };
}

function formatRemainingMinutes(remainingSec: number): string {
  const mins = Math.max(1, Math.ceil(remainingSec / 60));
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `剩余 ${h} 小时 ${m} 分钟` : `剩余 ${h} 小时`;
  }
  return `剩余 ${mins} 分钟`;
}

function sanitizeSynopsis(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/【[^】]+】/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanEpisodeLabel(raw?: string): string {
  if (!raw) return '正片';
  const s = raw.trim();
  if (!s) return '正片';
  const epMatch = s.match(/(?:第\s*(\d+)\s*[集话期]|[Ee][Pp]?\.?\s*(\d{1,4})\b)/);
  if (epMatch) {
    const num = epMatch[1] || epMatch[2];
    return `第${num.padStart(2, '0')}集`;
  }
  const cleaned = s
    .replace(/\[[^\]]*?\b(?:GB|MB|KB|TB|4K|1080P|720P|HDR|BD|WEB|H\.?26[45]|HEVC)[^\]]*?\]/gi, '')
    .replace(/\b(?:\d{4}|IMAX|BluRay|BD|BDRip|WEB-DL|WEBRip|HDTV|1080p|2160p|720p|x264|x265|HEVC|HDR10?|DV|AAC|DDP\d\.\d|Atmos)\b/gi, '')
    .replace(/\.(?:mkv|mp4|avi|ts|rmvb|mov)$/i, '')
    .replace(/[\[\]()（）._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /原声|正片|国语|粤语|中字|特效|未删减/i.test(cleaned)) {
    return '正片';
  }
  return cleaned.length > 10 ? '正片' : cleaned;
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
      <section
        className="hero-wrapper"
        onMouseEnter={() => setHeroPaused(true)}
        onMouseLeave={() => setHeroPaused(false)}
      >
        <div className="hero-container">
          {heroItems.length > 0 ? (
            <>
              {heroItems.map((item, idx) => {
                const key = makeVodKey(item.siteKey, item.vod_id);
                const isActive = idx === safeHeroIdx;
                const detail = heroDetails[key];
                const media = heroMedia[key];
                const isLandscapeHd = media?.mode === 'landscape-hd';
                const isFailed = media?.mode === 'failed';
                const cardAspect =
                  media?.ratio && media.ratio > 0.45 && media.ratio < 1.85 ? media.ratio : 2 / 3;

                const year = detail?.vod_year || item.vod_year;
                const typeName = detail?.type_name || item.type_name;
                const rawScore = detail?.vod_score || item.vod_score;
                const score = rawScore && rawScore !== '0' && rawScore !== '0.0' ? rawScore : '';
                const remarks = detail?.vod_remarks || item.vod_remarks;
                const synopsis = sanitizeSynopsis(detail?.vod_content);
                const posterPic = detail?.vod_pic || item.vod_pic;
                const backdropPic = heroBackdrops[key] || posterPic;
                const hasTmdbBackdrop = Boolean(heroBackdrops[key]);

                const metaParts = [year, typeName, remarks].filter(Boolean);
                const latestHistory = findLatestHistory(item.siteKey, item.vod_id);
                const watchState = latestHistory ? analyzeWatchState(latestHistory, detail) : null;
                const playLabel = watchState?.nextEp
                  ? '播放下一集'
                  : watchState && !watchState.epCompleted && latestHistory
                    ? '继续播放'
                    : '立即播放';

                return (
                  <div
                    key={key}
                    aria-hidden={!isActive}
                    className={`hero-slide ${isActive ? 'active' : ''}`}
                  >
                    {/* Artwork Layer: HD Landscape Full-Bleed (or TMDB 16:9) vs Portrait/Low-Res Editorial Stage */}
                    {isLandscapeHd || hasTmdbBackdrop ? (
                      <div className="absolute inset-0 overflow-hidden bg-[#0B0D12]">
                        <PosterImage
                          src={backdropPic}
                          alt={item.vod_name}
                          hideFallbackText
                          loading={idx === 0 ? 'eager' : 'lazy'}
                          className={`w-full h-full object-cover object-[center_22%] ${isActive ? 'hero-bg-drift' : ''}`}
                          onImageLoad={(info) => handleHeroImageLoad(key, info)}
                          onImageError={() => {
                            if (hasTmdbBackdrop) {
                              setHeroBackdrops((prev) => {
                                const next = { ...prev };
                                delete next[key];
                                return next;
                              });
                            } else {
                              handleHeroImageError(key);
                            }
                          }}
                        />
                      </div>
                    ) : (
                      <div className="hero-portrait-backdrop">
                        <div className="hero-portrait-ambient">
                          <PosterImage
                            src={posterPic}
                            alt={item.vod_name}
                            hideFallbackText
                            className="w-full h-full object-cover"
                            loading={idx === 0 ? 'eager' : 'lazy'}
                          />
                        </div>
                        <div className="hero-portrait-vignette" />
                        {!isFailed && (
                          <div
                            className={`hero-portrait-poster-wrap ${isActive ? 'hero-bg-drift' : ''}`}
                            style={{ aspectRatio: `${cardAspect}` }}
                          >
                            <PosterImage
                              src={posterPic}
                              alt={item.vod_name}
                              hideFallbackText
                              loading={idx === 0 ? 'eager' : 'lazy'}
                              className="w-full h-full object-cover"
                              onImageLoad={(info) => handleHeroImageLoad(key, info)}
                              onImageError={() => handleHeroImageError(key)}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {/* Dual Stacked Gradient Fade Layers (smooth opacity crossfade on theme switch) */}
                    <div className="hero-fade hero-fade-dark" />
                    <div className="hero-fade hero-fade-light" />

                    {/* Editorial Foreground Content */}
                    <div className="absolute inset-0 z-10 flex flex-col justify-end px-6 lg:px-12 pb-10 lg:pb-12 pointer-events-none">
                      <div className="max-w-[560px] pointer-events-auto">
                        {/* Meta Row: Score + Year / Type / Quality */}
                        {(score || metaParts.length > 0) && (
                          <div className="flex flex-wrap items-center gap-2.5 mb-3 text-[13px] font-medium text-white/85">
                            {score && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-400/20 border border-amber-300/30 text-amber-200 text-[12px] font-semibold">
                                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                                </svg>
                                <span>{score}</span>
                              </span>
                            )}
                            {metaParts.map((part, i) => (
                              <span key={`${part}-${i}`} className="inline-flex items-center gap-2.5">
                                {i > 0 && <span className="opacity-45">·</span>}
                                <span className="truncate max-w-[200px]">{part}</span>
                              </span>
                            ))}
                          </div>
                        )}

                        <h1 className="text-[36px] sm:text-[46px] lg:text-[52px] font-bold tracking-tight text-white leading-[1.08] mb-3.5 line-clamp-2 drop-shadow-[0_4px_24px_rgba(0,0,0,0.45)]">
                          {item.vod_name}
                        </h1>

                        {synopsis && (
                          <p className="text-[14px] leading-[1.6] text-white/78 line-clamp-2 mb-6 max-w-[500px]">
                            {synopsis}
                          </p>
                        )}

                        <div className={`flex items-center gap-3 ${synopsis ? '' : 'mt-6'}`}>
                          <button
                            type="button"
                            onClick={() => void launchPlay(item.siteKey, item.vod_id, { historyItem: latestHistory, detail })}
                            className="inline-flex items-center gap-2.5 px-7 py-3 rounded-full bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[14.5px] font-semibold shadow-[0_8px_24px_rgba(59,130,246,0.38)] transition-all active:scale-[0.98] cursor-pointer"
                          >
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                              <path d="M6 4l15 8-15 8V4z" />
                            </svg>
                            <span>{playLabel}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openVodDetail(item)}
                            className="inline-flex items-center gap-1.5 px-6 py-3 rounded-full bg-white/14 hover:bg-white/22 text-white text-[14.5px] font-medium backdrop-blur-xl border border-white/18 transition-all active:scale-[0.98] cursor-pointer"
                          >
                            <span>详情</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </>
          ) : (
            <div
              className="relative w-full h-full flex flex-col items-center justify-center text-center px-6 pt-12"
              style={{ background: 'linear-gradient(135deg, #0F172A 0%, #1E293B 58%, #0B0D12 100%)' }}
            >
              <div className="home-hero-empty-fade" aria-hidden="true" />
              <div className="relative z-10 flex flex-col items-center">
                <h2 className="text-[24px] font-semibold text-white mb-2">
                  {activeSite ? (loadingHome ? `正在加载「${activeSite.name}」...` : '暂无推荐影片') : '未选择首页来源'}
                </h2>
                <p className="text-[14px] text-slate-300/80 mb-6">
                  {activeSite ? '可尝试切换其他首页来源或直接搜索影片' : '请选择一个已启用站点作为首页片库'}
                </p>
                {!activeSite && (
                  <div className="flex flex-wrap items-center justify-center gap-3 relative" ref={siteMenuRef}>
                    {enabledSites.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSiteMenuOpen((v) => !v)}
                        className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full bg-[#3B82F6] hover:bg-[#2563EB] text-white text-[13.5px] font-medium transition-all active:scale-[0.98] cursor-pointer"
                        style={{ boxShadow: '0 6px 18px rgba(59, 130, 246, 0.28)' }}
                      >
                        选择首页来源
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => navigate('/sources')}
                      className="px-5 py-2.5 rounded-full bg-white/14 hover:bg-white/22 text-white text-[13.5px] font-medium backdrop-blur-xl border border-white/18 transition-all cursor-pointer"
                    >
                      管理影视源
                    </button>

                    {siteMenuOpen && enabledSites.length > 0 && (
                      <div className="absolute left-1/2 -translate-x-1/2 top-full mt-2.5 w-64 max-h-60 overflow-y-auto rounded-2xl surface-glass-strong p-2.5 z-40 text-left">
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
                )}
              </div>
            </div>
          )}

          {/* Subtle Bottom-Center Carousel Dots */}
          {heroItems.length > 1 && (
            <div className="absolute left-1/2 -translate-x-1/2 bottom-5 flex items-center gap-2 z-20">
              {heroItems.map((item, i) => (
                <button
                  key={`dot-${item.siteKey}-${item.vod_id}`}
                  type="button"
                  aria-label={`切换到第 ${i + 1} 部推荐：${item.vod_name}`}
                  onClick={() => setHeroIdx(i)}
                  className={`h-[5px] rounded-full transition-all duration-300 cursor-pointer ${
                    i === safeHeroIdx
                      ? 'w-7 bg-white/90'
                      : 'w-[5px] bg-white/35 hover:bg-white/60'
                  }`}
                />
              ))}
            </div>
          )}

          {/* Bottom-Right Home Site Switcher (hidden when no site selected to avoid duplicating empty-state button) */}
          {activeSite && (
            <div className="absolute right-6 lg:right-9 bottom-5 z-20" ref={siteMenuRef}>
              <button
                type="button"
                onClick={() => setSiteMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium text-white/90 hover:text-white bg-black/38 hover:bg-black/56 backdrop-blur-xl border border-white/14 transition-all cursor-pointer"
              >
                <span>来源：{activeSite.name}</span>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>

              {siteMenuOpen && (
                <div className="absolute right-0 bottom-10 w-64 max-h-72 overflow-y-auto rounded-2xl surface-glass-strong p-2.5 z-40">
                  <div className="flex items-center justify-between px-2 py-1 mb-1">
                    <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      切换首页来源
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
                          className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[13px] hover:bg-[var(--chip-hover)] cursor-pointer transition-colors"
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
          )}
        </div>
      </section>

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
              <ContinueWatchingCard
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
                <div key={i} className="home-poster-frame animate-pulse" />
              ))}
            </div>
          ) : displayVods.length > 0 ? (
            <>
              <div className="poster-grid-6">
                {displayVods.map((vod) => (
                  <HomePosterCard
                    key={makeVodKey(vod.siteKey, vod.vod_id)}
                    vod={vod}
                    onPlay={() => void launchPlay(vod.siteKey, vod.vod_id)}
                    onDetail={() => openVodDetail(vod)}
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
            <div className="py-16 text-center text-[14px]" style={{ color: 'var(--text-secondary)' }}>
              当前分类暂无内容
            </div>
          )}
        </section>
      )}

      <ScrollDock subtle />
    </main>
  );
}

interface ContinueWatchingCardProps {
  group: HistoryGroup;
  detail?: VodDetail;
  onPlay: (latest: HistoryItem, detail?: VodDetail) => void;
}

function ContinueWatchingCard({ group, detail, onPlay }: ContinueWatchingCardProps) {
  const latest = group.items[0];
  if (!latest) return null;

  const state = analyzeWatchState(latest, detail);
  const isCompletedCard = state.seriesCompleted;
  const hasNextEp = state.nextEp !== null;

  const hoverLabel = hasNextEp ? '播放下一集' : isCompletedCard ? '重新观看' : '继续播放';

  const relTime = formatRelativeTime(latest.updatedAt);

  const cleanEp = cleanEpisodeLabel(latest.epName);
  const cleanNextEp = state.nextEp ? cleanEpisodeLabel(state.nextEp.epName) : '';
  const statusText = hasNextEp
    ? [`下一集 · ${cleanNextEp}`, relTime].filter(Boolean).join(' · ')
    : isCompletedCard
      ? [cleanEp, '已看完', relTime].filter(Boolean).join(' · ')
      : state.validDuration
        ? [cleanEp, formatRemainingMinutes(state.remainingSec), relTime].filter(Boolean).join(' · ')
        : [cleanEp, latest.position > 0 ? `已看 ${formatDuration(latest.position)}` : '', relTime]
            .filter(Boolean)
            .join(' · ');

  return (
    <article
      role="button"
      tabIndex={0}
      className="continue-card aspect-video focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      onClick={() => onPlay(latest, detail)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onPlay(latest, detail);
        }
      }}
    >
      <PosterImage
        src={group.pic || latest.pic}
        alt={group.name}
        hideFallbackText
        className="continue-art w-full h-full object-cover object-[center_24%]"
      />
      <div className="absolute inset-0 bg-gradient-to-t from-black/88 via-black/32 to-black/10" />

      {/* Top-Right Status Badge */}
      {isCompletedCard && (
        <div className="absolute top-3 right-3 px-2.5 py-0.5 rounded-full text-[11px] font-medium text-white/90 bg-white/16 backdrop-blur-md border border-white/18">
          已看完
        </div>
      )}
      {hasNextEp && (
        <div className="absolute top-3 right-3 px-2.5 py-0.5 rounded-full text-[11px] font-medium text-white/95 bg-black/50 backdrop-blur-md border border-white/18">
          上集已看完
        </div>
      )}

      {/* Hover Play Entry */}
      <div className="continue-play-overlay absolute inset-0 flex items-center justify-center pointer-events-none">
        <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/92 text-[#0B0D12] text-[12.5px] font-semibold shadow-[0_8px_24px_rgba(0,0,0,0.42)]">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
            <path d="M6 4l15 8-15 8V4z" />
          </svg>
          <span>{hoverLabel}</span>
        </div>
      </div>

      {/* Bottom Info & Progress */}
      <div className="absolute left-3.5 right-3.5 bottom-3.5">
        <div className="text-[14.5px] font-semibold text-white truncate drop-shadow-sm">
          {group.name}
        </div>
        <div className="text-[12px] text-white/75 mt-0.5 truncate">{statusText}</div>
      </div>

      {state.validDuration && (
        <div className="absolute left-0 right-0 bottom-0 h-[3px] bg-white/18">
          <div
            className="h-full transition-all duration-300"
            style={{
              width: isCompletedCard ? '100%' : hasNextEp ? '100%' : `${state.progressPct}%`,
              background: isCompletedCard ? 'rgba(255, 255, 255, 0.45)' : 'var(--accent)',
            }}
          />
        </div>
      )}
    </article>
  );
}

interface HomePosterCardProps {
  vod: Vod;
  onPlay: () => void;
  onDetail: () => void;
}

function HomePosterCard({ vod, onPlay, onDetail }: HomePosterCardProps) {
  const hasScore = vod.vod_score && vod.vod_score !== '0' && vod.vod_score !== '0.0';
  const subtitle = [vod.vod_year, vod.type_name].filter(Boolean).join(' · ');

  return (
    <article className="home-poster-card">
      <div
        role="button"
        tabIndex={0}
        className="home-poster-frame focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
        onClick={onDetail}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onDetail();
          }
        }}
      >
        <PosterImage src={vod.vod_pic} alt={vod.vod_name} className="home-poster-art" />

        {vod.vod_remarks && (
          <div className="absolute top-2.5 right-2.5 max-w-[78%] truncate px-2 py-0.5 rounded-md text-[10.5px] font-medium text-white/95 bg-black/55 backdrop-blur-md border border-white/12 pointer-events-none">
            {vod.vod_remarks}
          </div>
        )}

        {hasScore && (
          <div className="absolute top-2.5 left-2.5 px-1.5 py-0.5 rounded-md text-[10.5px] font-semibold text-amber-200 bg-black/58 backdrop-blur-md pointer-events-none">
            {vod.vod_score}
          </div>
        )}

        {/* Hover Actions: Play & Detail */}
        <div className="home-poster-actions">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
            className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 rounded-full bg-white text-[#0B0D12] hover:bg-white/90 text-[12px] font-semibold transition-colors cursor-pointer"
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor">
              <path d="M6 4l15 8-15 8V4z" />
            </svg>
            <span>播放</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDetail();
            }}
            className="flex-1 inline-flex items-center justify-center h-8 rounded-full bg-white/16 hover:bg-white/26 text-white text-[12px] font-medium backdrop-blur-md border border-white/18 transition-colors cursor-pointer"
          >
            详情
          </button>
        </div>
      </div>

      <h3
        className="mt-2.5 text-[13.5px] font-medium truncate px-0.5 cursor-pointer"
        style={{ color: 'var(--text-primary)' }}
        onClick={onDetail}
      >
        {vod.vod_name}
      </h3>
      <div className="mt-0.5 text-[12px] truncate px-0.5 min-h-[18px]" style={{ color: 'var(--text-muted)' }}>
        {subtitle || '\u00A0'}
      </div>
    </article>
  );
}
