import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '@/api/tauri';
import { EmptyState } from '@/components/EmptyState';
import { PosterImage } from '@/components/PosterImage';
import { ScrollDock } from '@/components/ScrollDock';
import { SearchInput } from '@/components/SearchInput';
import { useAppStore } from '@/store/appStore';
import { formatDuration, formatRelativeTime } from '@/utils/media';
import { useScrollMemory } from '@/utils/useScrollMemory';

export function LibraryPage() {
  useScrollMemory('library');
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get('tab') === 'recent' ? 'recent' : 'fav';

  const { library, refreshLibrary, openConfirm, showToast } = useAppStore();
  const [tab, setTab] = useState<'fav' | 'recent'>(initialTab);
  const [query, setQuery] = useState('');
  const [favSiteFilter, setFavSiteFilter] = useState<string>('全部');
  const [favSort, setFavSort] = useState<'newest' | 'oldest'>('newest');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'watching' | 'completed'>('all');

  const switchTab = (next: 'fav' | 'recent') => {
    setTab(next);
    setSearchParams(next === 'recent' ? { tab: 'recent' } : {}, { replace: true });
  };

  const q = query.trim().toLowerCase();

  const favSites = useMemo(() => {
    const names = new Set<string>();
    for (const f of library.favorites || []) {
      if (f.siteName) names.add(f.siteName);
    }
    return Array.from(names);
  }, [library.favorites]);

  const filteredFavorites = useMemo(() => {
    let list = [...(library.favorites || [])];
    if (favSiteFilter !== '全部') {
      list = list.filter((f) => f.siteName === favSiteFilter);
    }
    if (q) {
      list = list.filter(
        (f) => f.name.toLowerCase().includes(q) || f.siteName.toLowerCase().includes(q),
      );
    }
    list.sort((a, b) => (favSort === 'newest' ? b.addedAt - a.addedAt : a.addedAt - b.addedAt));
    return list;
  }, [library.favorites, favSiteFilter, favSort, q]);

  const analyzeHistory = (position: number, duration: number) => {
    const validDur = Number.isFinite(duration) && duration > 0;
    const clampedPos = validDur ? Math.max(0, Math.min(position, duration)) : Math.max(0, position);
    const remainingSec = validDur ? Math.max(0, duration - clampedPos) : 0;
    const pct = validDur ? Math.min(100, Math.round((clampedPos / duration) * 100)) : 0;
    const completed = validDur && (clampedPos / duration >= 0.95 || remainingSec <= 60);
    return { validDur, clampedPos, remainingSec, pct, completed };
  };

  const formatRemaining = (sec: number) => {
    const mins = Math.max(1, Math.ceil(sec / 60));
    if (mins >= 60) {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      return m > 0 ? `剩余 ${h} 小时 ${m} 分钟` : `剩余 ${h} 小时`;
    }
    return `剩余 ${mins} 分钟`;
  };

  const historyCounts = useMemo(() => {
    let completed = 0;
    for (const g of library.history || []) {
      const latest = g.items[0];
      if (latest && analyzeHistory(latest.position, latest.duration).completed) completed++;
    }
    const total = (library.history || []).length;
    return { total, completed, watching: total - completed };
  }, [library.history]);

  const filteredHistory = useMemo(() => {
    let list = library.history || [];
    if (historyFilter !== 'all') {
      list = list.filter((g) => {
        const latest = g.items[0];
        if (!latest) return false;
        const done = analyzeHistory(latest.position, latest.duration).completed;
        return historyFilter === 'completed' ? done : !done;
      });
    }
    return q ? list.filter((g) => g.name.toLowerCase().includes(q)) : list;
  }, [library.history, historyFilter, q]);

  const handleRemoveFav = async (siteKey: string, vodId: string) => {
    try {
      await api.favoriteRemove(`${siteKey}::${vodId}`);
      await refreshLibrary();
      showToast('已取消收藏');
    } catch (err) {
      showToast(`移除失败：${String(err)}`);
    }
  };

  const handleRemoveHistoryGroup = async (key: string) => {
    try {
      await api.historyRemoveGroup(key);
      await refreshLibrary();
      showToast('已移除该条观看记录');
    } catch (err) {
      showToast(`移除失败：${String(err)}`);
    }
  };

  const handleClearAll = () => {
    if (tab === 'fav') {
      if ((library.favorites || []).length === 0) return showToast('收藏列表已为空');
      openConfirm({
        title: '清空全部收藏',
        desc: `确定清空全部 ${library.favorites.length} 部收藏影片吗？此操作不可恢复。`,
        confirmLabel: '清空收藏',
        danger: true,
        onConfirm: async () => {
          await api.favoritesClear();
          await refreshLibrary();
          showToast('已清空全部收藏');
        },
      });
    } else {
      if ((library.history || []).length === 0) return showToast('观看历史已为空');
      openConfirm({
        title: '清空观看历史',
        desc: `确定清空全部 ${library.history.length} 组观看历史记录吗？此操作不可恢复。`,
        confirmLabel: '清空历史',
        danger: true,
        onConfirm: async () => {
          await api.historyClear();
          await refreshLibrary();
          showToast('已清空观看历史');
        },
      });
    }
  };

  return (
    <main className="relative z-10 max-w-[1440px] mx-auto px-6 sm:px-10 pt-8 pb-24">
      <section className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-[28px] sm:text-[30px] font-bold tracking-tight">收藏与历史</h1>
          <p className="mt-1 text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
            本地片单收藏与跨源续播进度记录
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <SearchInput
            value={query}
            onChange={setQuery}
            placeholder="筛选片名..."
            className="w-56 sm:w-64"
          />

          <div className="seg-control">
            <button
              type="button"
              onClick={() => switchTab('fav')}
              className={`seg-btn ${tab === 'fav' ? 'active' : ''}`}
            >
              我的收藏 ({library.favorites.length})
            </button>
            <button
              type="button"
              onClick={() => switchTab('recent')}
              className={`seg-btn ${tab === 'recent' ? 'active' : ''}`}
            >
              最近观看 ({library.history.length})
            </button>
          </div>

          <button
            type="button"
            onClick={handleClearAll}
            className="frosted-btn danger px-3.5 py-1.5 rounded-full text-[12.5px] font-medium"
          >
            {tab === 'fav' ? '清空收藏' : '清空历史'}
          </button>
        </div>
      </section>

      {/* Favorites Filter & Time Sort Bar */}
      {tab === 'fav' && library.favorites.length > 0 && (
        <section className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFavSiteFilter('全部')}
              className={`filter-pill px-3.5 py-1 rounded-full text-[12.5px] font-medium ${favSiteFilter === '全部' ? 'active' : ''}`}
            >
              全部来源 ({library.favorites.length})
            </button>
            {favSites.map((site) => (
              <button
                key={site}
                type="button"
                onClick={() => setFavSiteFilter(site)}
                className={`filter-pill px-3.5 py-1 rounded-full text-[12.5px] font-medium ${favSiteFilter === site ? 'active' : ''}`}
              >
                {site}
              </button>
            ))}
          </div>

          <div className="seg-control">
            <button
              type="button"
              onClick={() => setFavSort('newest')}
              className={`seg-btn ${favSort === 'newest' ? 'active' : ''}`}
            >
              最近收藏
            </button>
            <button
              type="button"
              onClick={() => setFavSort('oldest')}
              className={`seg-btn ${favSort === 'oldest' ? 'active' : ''}`}
            >
              最早收藏
            </button>
          </div>
        </section>
      )}

      {/* History Status Filter Bar */}
      {tab === 'recent' && library.history.length > 0 && (
        <section className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setHistoryFilter('all')}
              className={`filter-pill px-3.5 py-1 rounded-full text-[12.5px] font-medium ${historyFilter === 'all' ? 'active' : ''}`}
            >
              全部 ({historyCounts.total})
            </button>
            <button
              type="button"
              onClick={() => setHistoryFilter('watching')}
              className={`filter-pill px-3.5 py-1 rounded-full text-[12.5px] font-medium ${historyFilter === 'watching' ? 'active' : ''}`}
            >
              未看完 ({historyCounts.watching})
            </button>
            <button
              type="button"
              onClick={() => setHistoryFilter('completed')}
              className={`filter-pill px-3.5 py-1 rounded-full text-[12.5px] font-medium ${historyFilter === 'completed' ? 'active' : ''}`}
            >
              已看完 ({historyCounts.completed})
            </button>
          </div>
          <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
            按最近观看时间排序
          </span>
        </section>
      )}

      {tab === 'fav' ? (
        filteredFavorites.length > 0 ? (
          <div className="poster-grid-6">
            {filteredFavorites.map((fav) => {
              const openDetail = () =>
                navigate(`/detail/${encodeURIComponent(fav.siteKey)}/${encodeURIComponent(fav.vodId)}`);
              return (
                <article key={`${fav.siteKey}::${fav.vodId}`} className="home-poster-card">
                  <div
                    role="button"
                    tabIndex={0}
                    className="home-poster-frame focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    onClick={openDetail}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openDetail();
                      }
                    }}
                  >
                    <PosterImage src={fav.pic} alt={fav.name} className="home-poster-art" />
                    {fav.remarks && (
                      <div className="absolute top-2.5 left-2.5 max-w-[68%] truncate px-2 py-0.5 rounded-md text-[10.5px] font-medium text-white/95 bg-black/58 backdrop-blur-md pointer-events-none">
                        {fav.remarks}
                      </div>
                    )}
                    <button
                      type="button"
                      title="取消收藏"
                      aria-label={`取消收藏 ${fav.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveFav(fav.siteKey, fav.vodId);
                      }}
                      className="absolute top-2.5 right-2.5 w-7 h-7 rounded-full bg-black/50 hover:bg-red-500/85 text-white/90 flex items-center justify-center backdrop-blur-md transition-colors cursor-pointer"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                        <path d="M18 6L6 18M6 6l12 12" />
                      </svg>
                    </button>

                    {/* Hover Detail Entry */}
                    <div className="home-poster-actions">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDetail();
                        }}
                        className="flex-1 inline-flex items-center justify-center h-8 rounded-full bg-white text-[#0B0D12] hover:bg-white/90 text-[12px] font-semibold transition-colors cursor-pointer"
                      >
                        查看详情
                      </button>
                    </div>
                  </div>
                  <h3
                    className="mt-2.5 text-[13.5px] font-medium truncate px-0.5 cursor-pointer"
                    style={{ color: 'var(--text-primary)' }}
                    onClick={openDetail}
                  >
                    {fav.name}
                  </h3>
                  <div className="mt-0.5 flex items-center justify-between gap-2 px-0.5 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                    <span className="truncate">{fav.siteName}</span>
                    <span className="shrink-0">{formatRelativeTime(fav.addedAt)}</span>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyState
            icon={
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
              </svg>
            }
            title={q || favSiteFilter !== '全部' ? '未找到匹配的收藏影片' : '还没有收藏任何影片'}
            description={
              q || favSiteFilter !== '全部'
                ? '可清空筛选条件查看全部收藏片单'
                : '在影片详情页点击「收藏」，即可把想看的电影和剧集收入本地片单'
            }
            actions={
              q || favSiteFilter !== '全部'
                ? [
                    {
                      label: '重置筛选',
                      primary: true,
                      onClick: () => {
                        setQuery('');
                        setFavSiteFilter('全部');
                      },
                    },
                  ]
                : [
                    { label: '前往首页逛逛', primary: true, onClick: () => navigate('/') },
                    { label: '去搜索影片', onClick: () => navigate('/search') },
                  ]
            }
          />
        )
      ) : filteredHistory.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {filteredHistory.map((group) => {
            const latest = group.items[0];
            if (!latest) return null;
            const st = analyzeHistory(latest.position, latest.duration);
            const subline = st.completed
              ? [latest.epName, '已看完', formatRelativeTime(latest.updatedAt)].filter(Boolean).join(' · ')
              : st.validDur
                ? [latest.epName, formatRemaining(st.remainingSec), formatRelativeTime(latest.updatedAt)]
                    .filter(Boolean)
                    .join(' · ')
                : [
                    latest.epName,
                    latest.position > 0 ? `已看 ${formatDuration(latest.position)}` : '',
                    formatRelativeTime(latest.updatedAt),
                  ]
                    .filter(Boolean)
                    .join(' · ');

            const handleOpenPlay = async () => {
              if (st.completed) {
                try {
                  await api.historyRecord({
                    siteKey: latest.siteKey,
                    siteName: latest.siteName,
                    vodId: latest.vodId,
                    name: latest.name,
                    pic: latest.pic,
                    lineIndex: latest.lineIndex,
                    epIndex: latest.epIndex,
                    epName: latest.epName,
                    position: 0,
                    duration: latest.duration,
                  });
                  await refreshLibrary();
                } catch {
                  // ignore persistence error and proceed to playback
                }
              }
              navigate(
                `/player/${encodeURIComponent(latest.siteKey)}/${encodeURIComponent(latest.vodId)}?line=${latest.lineIndex}&ep=${latest.epIndex}`,
              );
            };

            return (
              <article
                key={group.key}
                role="button"
                tabIndex={0}
                className="continue-card group aspect-video focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                onClick={() => void handleOpenPlay()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    void handleOpenPlay();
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

                {/* Top-Left Badges */}
                <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 pointer-events-none">
                  {st.completed && (
                    <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium text-white/95 bg-white/18 backdrop-blur-md border border-white/18">
                      已看完
                    </span>
                  )}
                  {group.items.length > 1 && (
                    <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium text-white/90 bg-black/50 backdrop-blur-md border border-white/12">
                      {group.items.length} 个来源
                    </span>
                  )}
                </div>

                {/* Top-Right Remove Button */}
                <button
                  type="button"
                  title="移除记录"
                  aria-label={`移除 ${group.name} 观看记录`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRemoveHistoryGroup(group.key);
                  }}
                  className="absolute top-2.5 right-2.5 z-10 w-7 h-7 rounded-full bg-black/45 hover:bg-red-500/85 text-white/85 hover:text-white flex items-center justify-center backdrop-blur-md opacity-70 group-hover:opacity-100 transition-all cursor-pointer"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </button>

                {/* Hover Play Entry */}
                <div className="continue-play-overlay absolute inset-0 flex items-center justify-center pointer-events-none">
                  <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/92 text-[#0B0D12] text-[12.5px] font-semibold shadow-[0_8px_24px_rgba(0,0,0,0.42)]">
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M6 4l15 8-15 8V4z" />
                    </svg>
                    <span>{st.completed ? '重新观看' : '继续播放'}</span>
                  </div>
                </div>

                {/* Bottom Info & Progress */}
                <div className="absolute left-3.5 right-3.5 bottom-3.5">
                  <div className="text-[14.5px] font-semibold text-white truncate drop-shadow-sm">
                    {group.name}
                  </div>
                  <div className="text-[12px] text-white/75 mt-0.5 truncate">{subline}</div>
                </div>
                {st.validDur && (
                  <div className="absolute left-0 right-0 bottom-0 h-[3px] bg-white/18">
                    <div
                      className="h-full transition-all duration-300"
                      style={{
                        width: st.completed ? '100%' : `${st.pct}%`,
                        background: st.completed ? 'rgba(255, 255, 255, 0.45)' : 'var(--accent)',
                      }}
                    />
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <EmptyState
          icon={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="9" />
              <polyline points="12 7 12 12 15.5 14" />
            </svg>
          }
          title={q || historyFilter !== 'all' ? '未找到匹配的观看记录' : '暂无观看历史'}
          description={
            q || historyFilter !== 'all'
              ? '可切换筛选条件或清空关键词查看全部记录'
              : '播放影片后，系统会自动记录您的观看进度以便跨源续播'
          }
          actions={
            q || historyFilter !== 'all'
              ? [
                  {
                    label: '重置筛选',
                    primary: true,
                    onClick: () => {
                      setQuery('');
                      setHistoryFilter('all');
                    },
                  },
                ]
              : [
                  { label: '前往首页观影', primary: true, onClick: () => navigate('/') },
                  { label: '去搜索影片', onClick: () => navigate('/search') },
                ]
          }
        />
      )}

      <ScrollDock subtle />
    </main>
  );
}
