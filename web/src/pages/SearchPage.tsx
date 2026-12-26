import { useEffect, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, isTauriRuntime } from '@/api/tauri';
import { EmptyState } from '@/components/EmptyState';
import { ScrollDock } from '@/components/ScrollDock';
import { VodCard } from '@/components/VodCard';
import { useAppStore } from '@/store/appStore';
import type { SiteSearchResult, Vod } from '@/types';
import { useScrollMemory } from '@/utils/useScrollMemory';

export function SearchPage() {
  useScrollMemory('search');
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const { searchState, setSearchState, addSearchHistory, clearSearchHistory, showToast } =
    useAppStore();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Subscribe to real-time search:progress events from Rust backend
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlisten: (() => void) | null = null;
    void api
      .onSearchProgress((payload) => {
        const cur = useAppStore.getState().searchState;
        if (payload.wd !== cur.keyword.trim()) return;
        const map = new Map<string, SiteSearchResult>();
        for (const r of cur.results) map.set(r.siteKey, r);
        map.set(payload.result.siteKey, payload.result);
        setSearchState({
          done: payload.done,
          total: payload.total,
          results: Array.from(map.values()),
        });
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      if (unlisten) unlisten();
    };
  }, [setSearchState]);

  const runSearch = async (rawKeyword?: string) => {
    const kw = (rawKeyword ?? searchState.keyword).trim();
    if (!kw) return;
    addSearchHistory(kw);
    setSearchState({
      keyword: kw,
      siteFilter: '全部',
      searching: true,
      done: 0,
      total: 0,
      results: [],
    });
    if (!isTauriRuntime()) {
      setSearchState({ searching: false });
      return;
    }
    try {
      const resp = await api.searchAll(kw);
      setSearchState({
        searching: false,
        done: resp.results.length,
        total: resp.results.length,
        results: resp.results,
      });
    } catch (err) {
      setSearchState({ searching: false });
      showToast(`搜索失败：${String(err)}`);
    }
  };

  const handleCancelSearch = async () => {
    if (searchState.searching && isTauriRuntime()) {
      await api.searchCancel().catch(() => {});
      setSearchState({ searching: false });
    }
  };

  const hitSites = useMemo(
    () => searchState.results.filter((r) => r.ok && r.list.length > 0),
    [searchState.results],
  );

  const flatVods = useMemo(() => {
    const source =
      searchState.siteFilter === '全部'
        ? hitSites
        : hitSites.filter((r) => r.siteKey === searchState.siteFilter);
    const list: Vod[] = source.flatMap((r) => r.list);
    if (searchState.sortBy === '4k') {
      return [...list].sort((a, b) => {
        const a4k = /4k|2160|hdr|原画/i.test(`${a.vod_remarks} ${a.siteName}`) ? 1 : 0;
        const b4k = /4k|2160|hdr|原画/i.test(`${b.vod_remarks} ${b.siteName}`) ? 1 : 0;
        return b4k - a4k;
      });
    }
    if (searchState.sortBy === 'latest') {
      return [...list].sort((a, b) => (parseInt(b.vod_year, 10) || 0) - (parseInt(a.vod_year, 10) || 0));
    }
    return list;
  }, [hitSites, searchState.siteFilter, searchState.sortBy]);

  const progressPct =
    searchState.total > 0 ? Math.min(100, Math.round((searchState.done / searchState.total) * 100)) : 0;

  return (
    <main className="relative z-10 max-w-[1440px] mx-auto px-6 sm:px-10 pt-8 pb-24">
      {/* Wide Frosted Search Capsule */}
      <section className="flex flex-col items-center">
        <div className="search-capsule w-full flex items-center px-5 gap-3">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="shrink-0"
            style={{ color: 'var(--accent)' }}
          >
            <circle cx="11" cy="11" r="7.5" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={searchState.keyword}
            onChange={(e) => setSearchState({ keyword: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void runSearch();
            }}
            placeholder="搜索片名、导演、演员或网盘资源..."
            className="w-full bg-transparent outline-none text-[15px]"
            style={{ color: 'var(--text-primary)' }}
          />
          {searchState.keyword && (
            <button
              type="button"
              title="清空"
              onClick={() => {
                setSearchState({ keyword: '' });
                inputRef.current?.focus();
              }}
              className="w-6 h-6 rounded-full flex items-center justify-center shrink-0 hover:bg-[var(--win-btn-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          )}
          <div className="h-4 w-[1px] shrink-0" style={{ background: 'var(--border-subtle)' }} />
          {searchState.searching ? (
            <button
              type="button"
              onClick={() => void handleCancelSearch()}
              className="text-[13.5px] font-medium shrink-0 px-1.5 hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--danger-text)' }}
            >
              停止
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void runSearch()}
              className="text-[13.5px] font-medium shrink-0 px-1.5 hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--accent-text)' }}
            >
              搜索
            </button>
          )}
        </div>

        {/* Search History Pills */}
        {searchState.history.length > 0 && (
          <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2 max-w-[780px]">
            {searchState.history.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => void runSearch(term)}
                className="filter-pill px-3 py-1 rounded-full text-[12px] font-medium"
              >
                {term}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                clearSearchHistory();
                showToast('已清空搜索历史');
              }}
              className="text-[12px] px-2 py-1 hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              清空历史
            </button>
          </div>
        )}
      </section>

      {/* Progress & Site Filter */}
      {(searchState.searching || searchState.results.length > 0) && (
        <section className="mt-9">
          <div className="flex items-center justify-between gap-4 mb-2.5">
            <div className="flex items-center gap-2.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
              {searchState.searching ? (
                <span className="w-2 h-2 rounded-full animate-pulse" style={{ background: 'var(--accent)' }} />
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" style={{ color: 'var(--accent)' }}>
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              )}
              <span className="font-medium tracking-wide">
                {searchState.searching
                  ? `正在搜索 ${searchState.done} / ${searchState.total || '...'} 个站点 · 命中 ${flatVods.length} 条`
                  : `已完成 ${searchState.done} / ${searchState.total} 个站点 · 命中 ${flatVods.length} 条`}
              </span>
            </div>
            {!searchState.searching && searchState.keyword.trim() && (
              <button
                type="button"
                onClick={() => void runSearch()}
                className="inline-flex items-center gap-1.5 text-[12.5px] font-medium px-2.5 py-1 rounded-full hover:bg-[var(--win-btn-hover)] cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                重搜
              </button>
            )}
          </div>

          <div className="w-full h-[2px] rounded-full overflow-hidden mb-5" style={{ background: 'var(--progress-track)' }}>
            <div
              className={`progress-bar-fill h-full rounded-full ${searchState.searching ? 'scanning' : ''}`}
              style={{ width: `${searchState.searching ? Math.max(8, progressPct) : 100}%`, background: 'var(--accent)' }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setSearchState({ siteFilter: '全部' })}
                className={`filter-pill px-3.5 py-1.5 rounded-full text-[12.5px] font-medium ${searchState.siteFilter === '全部' ? 'active' : ''}`}
              >
                全部 ({hitSites.reduce((s, r) => s + r.list.length, 0)})
              </button>
              {hitSites.map((r) => (
                <button
                  key={r.siteKey}
                  type="button"
                  onClick={() => setSearchState({ siteFilter: r.siteKey })}
                  className={`filter-pill px-3.5 py-1.5 rounded-full text-[12.5px] font-medium ${searchState.siteFilter === r.siteKey ? 'active' : ''}`}
                >
                  {r.siteName} ({r.list.length})
                </button>
              ))}
            </div>

            <div className="seg-control">
              {([
                { id: 'match', label: '综合匹配' },
                { id: '4k', label: '4K 优先' },
                { id: 'latest', label: '最新更新' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSearchState({ sortBy: opt.id })}
                  className={`seg-btn ${searchState.sortBy === opt.id ? 'active' : ''}`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Results Grid */}
      <section className="mt-6">
        {searchState.searching && flatVods.length === 0 ? (
          <div className="poster-grid-6">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="poster-frame animate-pulse" />
            ))}
          </div>
        ) : flatVods.length > 0 ? (
          <div className="poster-grid-6">
            {flatVods.map((vod, idx) => (
              <VodCard
                key={`${vod.siteKey}::${vod.vod_id}::${idx}`}
                pic={vod.vod_pic}
                title={vod.vod_name}
                remarks={vod.vod_remarks}
                score={vod.vod_score}
                meta={
                  <div className="mt-1 flex items-center justify-between gap-2 px-0.5">
                    <span
                      className="px-2 py-0.5 rounded-md text-[11px] truncate max-w-[75%]"
                      style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
                    >
                      {vod.siteName}
                    </span>
                    {vod.vod_year && (
                      <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {vod.vod_year}
                      </span>
                    )}
                  </div>
                }
                onClick={() =>
                  navigate(`/detail/${encodeURIComponent(vod.siteKey)}/${encodeURIComponent(vod.vod_id)}`, {
                    state: { vod },
                  })
                }
              />
            ))}
          </div>
        ) : (
          !searchState.searching && (
            <EmptyState
              icon={
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="7.5" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
              }
              title={searchState.results.length > 0 ? '未找到相关影片' : '聚合搜索全站影视资源'}
              description={
                searchState.results.length > 0
                  ? '可尝试精简关键词，或前往「影视源」启用更多站点后重试'
                  : '输入片名、导演或演员后按回车，即可并发检索全部已启用站点；按 Ctrl+K 可随时唤起全局命令面板'
              }
              actions={
                searchState.results.length > 0
                  ? [
                      {
                        label: '清空关键词',
                        onClick: () => {
                          setSearchState({ keyword: '', results: [], siteFilter: '全部' });
                          inputRef.current?.focus();
                        },
                      },
                      { label: '管理影视源', primary: true, onClick: () => navigate('/sources') },
                    ]
                  : undefined
              }
            />
          )
        )}
      </section>

      <ScrollDock subtle />
    </main>
  );
}
