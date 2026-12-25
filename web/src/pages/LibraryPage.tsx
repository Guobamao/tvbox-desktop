import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '@/api/tauri';
import { PosterImage } from '@/components/PosterImage';
import { ScrollDock } from '@/components/ScrollDock';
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

  const switchTab = (next: 'fav' | 'recent') => {
    setTab(next);
    setSearchParams(next === 'recent' ? { tab: 'recent' } : {}, { replace: true });
  };

  const q = query.trim().toLowerCase();

  const filteredFavorites = useMemo(() => {
    const list = library.favorites || [];
    return q ? list.filter((f) => f.name.toLowerCase().includes(q) || f.siteName.toLowerCase().includes(q)) : list;
  }, [library.favorites, q]);

  const filteredHistory = useMemo(() => {
    const list = library.history || [];
    return q ? list.filter((g) => g.name.toLowerCase().includes(q)) : list;
  }, [library.history, q]);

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
      <section className="flex flex-wrap items-end justify-between gap-4 mb-7">
        <div>
          <h1 className="text-[28px] sm:text-[30px] font-bold tracking-tight">收藏与历史</h1>
          <p className="mt-1 text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
            本地片单收藏与跨源续播进度记录
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-search-box w-56 sm:w-64">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" style={{ color: 'var(--text-muted)' }} className="shrink-0">
              <circle cx="11" cy="11" r="7.5" />
              <path d="M20 20l-3.5-3.5" />
            </svg>
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选片名..."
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

      {tab === 'fav' ? (
        filteredFavorites.length > 0 ? (
          <div className="poster-grid-6">
            {filteredFavorites.map((fav) => (
              <article
                key={`${fav.siteKey}::${fav.vodId}`}
                className="poster-card"
                onClick={() =>
                  navigate(`/detail/${encodeURIComponent(fav.siteKey)}/${encodeURIComponent(fav.vodId)}`)
                }
              >
                <div className="poster-frame">
                  <PosterImage src={fav.pic} alt={fav.name} className="poster-art w-full h-full object-cover transition-transform duration-500" />
                  {fav.remarks && (
                    <div className="absolute top-2.5 right-2.5 max-w-[82%] truncate px-2 py-0.5 rounded-md text-[10.5px] font-medium text-white/95 bg-black/58 backdrop-blur-md">
                      {fav.remarks}
                    </div>
                  )}
                </div>
                <div className="mt-2.5 flex items-center justify-between gap-2 px-0.5">
                  <h3 className="text-[13.5px] font-medium truncate">{fav.name}</h3>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleRemoveFav(fav.siteKey, fav.vodId);
                    }}
                    className="text-[11px] shrink-0 hover:text-red-400 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    移除
                  </button>
                </div>
                <div className="mt-0.5 px-0.5 text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>
                  {fav.siteName}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="py-24 text-center text-[14px]" style={{ color: 'var(--text-secondary)' }}>
            {q ? '未找到匹配的收藏影片' : '暂无收藏影片，可在详情页点击「收藏」添加'}
          </div>
        )
      ) : filteredHistory.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {filteredHistory.map((group) => {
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
                {group.items.length > 1 && (
                  <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-md text-[10.5px] font-medium text-white/95 bg-black/55 backdrop-blur-md">
                    {group.items.length} 个来源
                  </span>
                )}
                <button
                  type="button"
                  title="移除记录"
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRemoveHistoryGroup(group.key);
                  }}
                  className="absolute top-2.5 right-2.5 w-7 h-7 rounded-full bg-black/45 hover:bg-red-500/80 text-white/90 flex items-center justify-center backdrop-blur-md cursor-pointer"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </button>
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
      ) : (
        <div className="py-24 text-center text-[14px]" style={{ color: 'var(--text-secondary)' }}>
          {q ? '未找到匹配的观看记录' : '暂无观看历史'}
        </div>
      )}

      <ScrollDock />
    </main>
  );
}
