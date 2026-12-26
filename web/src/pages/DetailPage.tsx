import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, isTauriRuntime } from '@/api/tauri';
import { EmptyState } from '@/components/EmptyState';
import { PosterImage } from '@/components/PosterImage';
import { useAppStore } from '@/store/appStore';
import type { Line, PlayerInfo, Vod, VodDetail } from '@/types';
import { buildEpisodeGroups } from '@/utils/media';

const NETDISK_LINE_RE = /夸克|quark|uc|阿里|alipan|百度|baidu|天翼|115|网盘|原画|云盘/i;

interface GroupedLine {
  line: Line;
  origIndex: number;
  available: boolean;
  usableCount: number;
}

interface LineGroupSection {
  id: 'netdisk' | 'online';
  label: string;
  items: GroupedLine[];
}

function isNetdiskLine(line: Line): boolean {
  if (line.episodes.some((ep) => Boolean(ep.provider))) return true;
  return NETDISK_LINE_RE.test(line.name);
}

function groupLinesBySource(lines: Line[]): LineGroupSection[] {
  const netdisk: GroupedLine[] = [];
  const online: GroupedLine[] = [];

  lines.forEach((line, origIndex) => {
    const usableCount = line.episodes.filter((ep) => Boolean(ep.url && ep.url.trim())).length;
    const entry: GroupedLine = {
      line,
      origIndex,
      available: usableCount > 0,
      usableCount,
    };
    if (isNetdiskLine(line)) netdisk.push(entry);
    else online.push(entry);
  });

  const sections: LineGroupSection[] = [];
  if (netdisk.length > 0) sections.push({ id: 'netdisk', label: '网盘原画', items: netdisk });
  if (online.length > 0) sections.push({ id: 'online', label: '在线线路', items: online });
  return sections;
}

function sanitizeText(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/【[^】]+】/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function DetailPage() {
  const { siteKey = '', vodId = '' } = useParams();
  const decodedSiteKey = decodeURIComponent(siteKey);
  const decodedVodId = decodeURIComponent(vodId);
  const navigate = useNavigate();
  const location = useLocation();
  const navState = location.state as { vod?: Vod; detail?: VodDetail } | null;

  const { library, refreshLibrary, showToast } = useAppStore();

  const initialDetail =
    navState?.detail &&
    navState.detail.siteKey === decodedSiteKey &&
    navState.detail.vod_id === decodedVodId
      ? navState.detail
      : null;

  const [detail, setDetail] = useState<VodDetail | null>(initialDetail);
  const [loading, setLoading] = useState(!initialDetail);
  const [error, setError] = useState<string | null>(null);

  const [lineIdx, setLineIdx] = useState(0);
  const [selectedEpIdx, setSelectedEpIdx] = useState<number | null>(null);
  const [reversed, setReversed] = useState(false);
  const [groupIdx, setGroupIdx] = useState(0);
  const [synopsisExpanded, setSynopsisExpanded] = useState(false);

  const [favPending, setFavPending] = useState(false);
  const [optimisticFav, setOptimisticFav] = useState<boolean | null>(null);

  const [players, setPlayers] = useState<PlayerInfo[]>([]);
  const [extMenuOpen, setExtMenuOpen] = useState(false);
  const [extBusy, setExtBusy] = useState(false);
  const [locateTick, setLocateTick] = useState(0);
  const [tmdbBackdrop, setTmdbBackdrop] = useState<string | null>(null);
  const [tmdbReady, setTmdbReady] = useState(false);
  const extWrapRef = useRef<HTMLDivElement>(null);
  const activeEpBtnRef = useRef<HTMLButtonElement>(null);

  // Asynchronously enhance detail backdrop with TMDB 16:9 still (falls back silently to vod_pic)
  useEffect(() => {
    setTmdbBackdrop(null);
    setTmdbReady(false);
    if (!detail?.vod_name || !isTauriRuntime()) return;
    let cancelled = false;
    void api.tmdbBackdrop(detail.vod_name, detail.vod_year).then((url) => {
      if (!cancelled && url) setTmdbBackdrop(url);
    });
    return () => {
      cancelled = true;
    };
  }, [detail?.siteKey, detail?.vod_id, detail?.vod_name, detail?.vod_year]);

  // Always start detail page from the top instead of inheriting the previous page's scrollTop
  useLayoutEffect(() => {
    const scroller = document.getElementById('app-scroll-container');
    if (scroller) scroller.scrollTop = 0;
  }, [decodedSiteKey, decodedVodId]);

  const historyItem = useMemo(() => {
    for (const group of library.history || []) {
      const hit = group.items.find(
        (h) => h.siteKey === decodedSiteKey && h.vodId === decodedVodId,
      );
      if (hit) return hit;
    }
    return null;
  }, [library.history, decodedSiteKey, decodedVodId]);

  const storeFavorited = useMemo(
    () =>
      library.favorites.some(
        (f) => f.siteKey === decodedSiteKey && f.vodId === decodedVodId,
      ),
    [library.favorites, decodedSiteKey, decodedVodId],
  );
  const isFavorited = optimisticFav !== null ? optimisticFav : storeFavorited;

  // Reset optimistic favorite once store syncs
  useEffect(() => {
    setOptimisticFav(null);
  }, [storeFavorited, decodedSiteKey, decodedVodId]);

  // Fetch full detail and detect external players
  useEffect(() => {
    setSynopsisExpanded(false);
    setSelectedEpIdx(null);
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    const preloaded =
      navState?.detail &&
      navState.detail.siteKey === decodedSiteKey &&
      navState.detail.vod_id === decodedVodId
        ? navState.detail
        : null;

    if (preloaded) {
      setDetail(preloaded);
      setLoading(false);
      setError(null);
      const initLine =
        historyItem && historyItem.lineIndex < preloaded.lines.length ? historyItem.lineIndex : 0;
      setLineIdx(initLine);
      const eps = preloaded.lines[initLine]?.episodes || [];
      setGroupIdx(historyItem && eps.length > 40 ? Math.floor(historyItem.epIndex / 40) : 0);
      void api
        .playerDetect()
        .then((detected) => {
          if (!cancelled) setPlayers(detected);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }

    setLoading(true);
    setError(null);
    Promise.all([api.detailGet(decodedSiteKey, decodedVodId), api.playerDetect().catch(() => [])])
      .then(([d, detected]) => {
        if (cancelled) return;
        setDetail(d);
        setPlayers(detected);
        const initLine =
          historyItem && historyItem.lineIndex < d.lines.length ? historyItem.lineIndex : 0;
        setLineIdx(initLine);
        const episodes = d.lines[initLine]?.episodes || [];
        if (historyItem && episodes.length > 40) {
          setGroupIdx(Math.floor(historyItem.epIndex / 40));
        } else {
          setGroupIdx(0);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [decodedSiteKey, decodedVodId]);

  // Close external player dropdown on click outside / Escape
  useEffect(() => {
    if (!extMenuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (extWrapRef.current && !extWrapRef.current.contains(e.target as Node)) {
        setExtMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExtMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [extMenuOpen]);

  // Scroll highlighted continue-watching episode into view only when user clicks "locate"
  useEffect(() => {
    if (locateTick === 0 || loading) return;
    activeEpBtnRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [locateTick, loading, lineIdx, groupIdx]);

  const lineGroups = useMemo(() => groupLinesBySource(detail?.lines || []), [detail?.lines]);
  const currentLine = detail?.lines[lineIdx] || null;
  const groups = useMemo(
    () => buildEpisodeGroups(currentLine?.episodes || [], reversed, 40),
    [currentLine, reversed],
  );
  const safeGroupIdx = Math.min(groupIdx, Math.max(0, groups.length - 1));
  const visibleEpisodes = groups[safeGroupIdx]?.items || [];

  const historyEpCompleted = useMemo(() => {
    if (!historyItem || !Number.isFinite(historyItem.duration) || historyItem.duration <= 0) {
      return false;
    }
    const pos = Math.max(0, Math.min(historyItem.position, historyItem.duration));
    return pos / historyItem.duration >= 0.95 || historyItem.duration - pos <= 60;
  }, [historyItem]);

  const activeEpIndex = useMemo(() => {
    if (selectedEpIdx !== null) return selectedEpIdx;
    if (historyItem && historyItem.lineIndex === lineIdx) return historyItem.epIndex;
    return -1;
  }, [selectedEpIdx, historyItem, lineIdx]);

  const firstUsableEpIndex = useMemo(() => {
    if (!currentLine) return -1;
    return currentLine.episodes.findIndex((ep) => Boolean(ep.url && ep.url.trim()));
  }, [currentLine]);

  const primaryPlayTarget = useMemo(() => {
    if (!currentLine || firstUsableEpIndex < 0) return null;
    if (historyItem && historyItem.lineIndex === lineIdx) {
      const savedEp = currentLine.episodes[historyItem.epIndex];
      if (savedEp && savedEp.url && savedEp.url.trim()) {
        if (historyEpCompleted) {
          const nextEp = currentLine.episodes[historyItem.epIndex + 1];
          if (nextEp && nextEp.url && nextEp.url.trim()) {
            return { epIndex: historyItem.epIndex + 1, ep: nextEp, label: `播放下一集 · ${nextEp.name}` };
          }
        }
        return {
          epIndex: historyItem.epIndex,
          ep: savedEp,
          label: `继续播放 · ${savedEp.name}`,
        };
      }
    }
    const firstEp = currentLine.episodes[firstUsableEpIndex];
    return {
      epIndex: firstUsableEpIndex,
      ep: firstEp,
      label: currentLine.episodes.length > 1 ? `立即播放 · ${firstEp.name}` : '立即播放',
    };
  }, [currentLine, firstUsableEpIndex, historyItem, lineIdx, historyEpCompleted]);

  const handleSelectLine = (nextIdx: number) => {
    if (!detail || nextIdx === lineIdx) return;
    const nextLine = detail.lines[nextIdx];
    setLineIdx(nextIdx);
    setSelectedEpIdx(null);
    if (historyItem && historyItem.lineIndex === nextIdx && nextLine.episodes.length > 40) {
      setGroupIdx(Math.floor(historyItem.epIndex / 40));
    } else {
      setGroupIdx(0);
    }
    showToast(`已切换至线路：${nextLine.name}`);
  };

  const handlePlay = (lIdx: number, eIdx: number) => {
    if (!detail) return;
    const ep = detail.lines[lIdx]?.episodes[eIdx];
    if (!ep || !ep.url || !ep.url.trim()) {
      showToast('该集暂无可用播放地址');
      return;
    }
    setSelectedEpIdx(eIdx);
    navigate(
      `/player/${encodeURIComponent(detail.siteKey)}/${encodeURIComponent(detail.vod_id)}?line=${lIdx}&ep=${eIdx}`,
      { state: { detail } },
    );
  };

  const handleToggleFavorite = async () => {
    if (!detail || favPending) return;
    const nextState = !isFavorited;
    setOptimisticFav(nextState);
    setFavPending(true);
    try {
      const res = await api.favoriteToggle({
        siteKey: detail.siteKey,
        siteName: detail.siteName,
        vodId: detail.vod_id,
        name: detail.vod_name,
        pic: detail.vod_pic || undefined,
        remarks: detail.vod_remarks || undefined,
        score: detail.vod_score || undefined,
      });
      await refreshLibrary();
      showToast(res.favorited ? `已收藏「${detail.vod_name}」` : '已取消收藏');
    } catch (err) {
      setOptimisticFav(null);
      showToast(`收藏操作失败：${String(err)}`);
    } finally {
      setFavPending(false);
    }
  };

  const handleExternalPlay = async (playerPath?: string) => {
    if (!detail || !primaryPlayTarget || extBusy) return;
    setExtMenuOpen(false);
    setExtBusy(true);
    try {
      showToast('正在解析播放地址...');
      const parsed = await api.parseResolve(
        primaryPlayTarget.ep.url,
        detail.siteKey,
        currentLine?.name,
      );
      if (!parsed.ok || !parsed.url) {
        showToast(parsed.message || '地址解析失败');
        return;
      }
      const msg = await api.playerOpen(
        parsed.url,
        `${detail.vod_name} - ${primaryPlayTarget.ep.name}`,
        playerPath,
      );
      showToast(msg || '已拉起外部播放器');
    } catch (err) {
      showToast(`外部播放失败：${String(err)}`);
    } finally {
      setExtBusy(false);
    }
  };

  const handleCopyUrl = async () => {
    if (!detail || !primaryPlayTarget || extBusy) return;
    setExtMenuOpen(false);
    setExtBusy(true);
    try {
      const parsed = await api.parseResolve(
        primaryPlayTarget.ep.url,
        detail.siteKey,
        currentLine?.name,
      );
      const url = parsed.ok && parsed.url ? parsed.url : primaryPlayTarget.ep.url;
      await navigator.clipboard.writeText(url);
      showToast('已复制播放直链');
    } catch (err) {
      showToast(`复制失败：${String(err)}`);
    } finally {
      setExtBusy(false);
    }
  };

  const handleLocateContinue = () => {
    if (!detail || !historyItem) return;
    const targetLine = historyItem.lineIndex < detail.lines.length ? historyItem.lineIndex : 0;
    setLineIdx(targetLine);
    setSelectedEpIdx(null);
    const eps = detail.lines[targetLine]?.episodes || [];
    const nextGroups = buildEpisodeGroups(eps, reversed, 40);
    const foundGroup = nextGroups.findIndex((g) =>
      g.items.some((item) => item.origIndex === historyItem.epIndex),
    );
    if (foundGroup >= 0) setGroupIdx(foundGroup);
    setLocateTick((n) => n + 1);
    showToast(`已定位至：${historyItem.epName}`);
  };

  if (loading) {
    return (
      <main className="relative z-10 max-w-[1280px] mx-auto px-8 lg:px-12 pt-28 pb-24">
        <div className="flex flex-col md:flex-row gap-10 animate-pulse">
          <div className="w-[220px] aspect-[2/3] rounded-[16px] shrink-0" style={{ background: 'var(--bg-card)' }} />
          <div className="flex-1 space-y-4 pt-4">
            <div className="h-11 w-72 rounded-xl" style={{ background: 'var(--bg-card)' }} />
            <div className="h-4 w-80 rounded-lg" style={{ background: 'var(--bg-card)' }} />
            <div className="h-20 w-full max-w-[640px] rounded-xl" style={{ background: 'var(--bg-card)' }} />
            <div className="flex gap-3 pt-2">
              <div className="h-11 w-44 rounded-full" style={{ background: 'var(--bg-card)' }} />
              <div className="h-11 w-28 rounded-full" style={{ background: 'var(--bg-card)' }} />
              <div className="h-11 w-32 rounded-full" style={{ background: 'var(--bg-card)' }} />
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (error || !detail) {
    return (
      <main className="relative z-10 min-h-full flex items-center justify-center px-6">
        <EmptyState
          icon={
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          }
          title="加载影片详情失败"
          description={error || '未找到对应影片信息'}
          actions={[{ label: '返回上一页', primary: true, onClick: () => navigate(-1) }]}
        />
      </main>
    );
  }

  const scoreText =
    detail.vod_score && detail.vod_score !== '0' && detail.vod_score !== '0.0'
      ? detail.vod_score
      : '';
  const metaParts = [detail.vod_year, detail.vod_area, detail.type_name, detail.vod_remarks].filter(Boolean);
  const synopsis = sanitizeText(detail.vod_content);
  const canToggleSynopsis = synopsis.length > 110;
  const totalLinesCount = detail.lines.length;
  const hasMultipleLineGroups = lineGroups.length > 1;

  return (
    <main className="relative z-10 w-full pb-28">
      {/* Full-Width Atmospheric Backdrop with Subtle Detail-Preserving Blur */}
      <div className="detail-backdrop">
        <PosterImage
          src={detail.vod_pic}
          alt={detail.vod_name}
          hideFallbackText
          loading="eager"
          className="detail-backdrop-img"
        />
        {tmdbBackdrop && (
          <PosterImage
            key={tmdbBackdrop}
            src={tmdbBackdrop}
            alt={detail.vod_name}
            hideFallbackText
            loading="eager"
            onImageLoad={() => setTmdbReady(true)}
            onImageError={() => {
              setTmdbBackdrop(null);
              setTmdbReady(false);
            }}
            className={`detail-backdrop-img detail-backdrop-tmdb ${tmdbReady ? 'is-ready' : ''}`}
          />
        )}
        <div className="detail-backdrop-scrim detail-backdrop-scrim-dark" />
        <div className="detail-backdrop-scrim detail-backdrop-scrim-light" />
      </div>

      {/* Main Content Container */}
      <div className="relative z-10 max-w-[1280px] mx-auto px-8 lg:px-12 pt-28">
        {/* Hero Stage: Crisp Foreground 2:3 Poster + Editorial Info */}
        <section className="flex flex-col md:flex-row items-start gap-9 lg:gap-11 pb-12">
          <div className="detail-poster">
            <PosterImage
              src={detail.vod_pic}
              alt={detail.vod_name}
              loading="eager"
              className="w-full h-full object-cover"
            />
          </div>

          <div className="flex-1 min-w-0 pt-1">
            {/* Title */}
            <h1 className="text-[34px] sm:text-[42px] lg:text-[46px] font-bold tracking-tight leading-[1.1] mb-4">
              {detail.vod_name}
            </h1>

            {/* Compact Meta Row: Prominent Score Number + Tight Metadata */}
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5 mb-5 text-[13.5px]">
              {scoreText && (
                <span className="inline-flex items-baseline gap-1 mr-1">
                  <span className="text-[13px]" style={{ color: 'var(--warn)' }}>★</span>
                  <span className="text-[20px] font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                    {scoreText}
                  </span>
                </span>
              )}

              {metaParts.map((part, idx) => (
                <span
                  key={`${part}-${idx}`}
                  className="inline-flex items-center gap-3 font-medium"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {(idx > 0 || scoreText) && <span className="opacity-35">·</span>}
                  <span>{part}</span>
                </span>
              ))}

              {detail.siteName && (
                <span className="inline-flex items-center gap-3 text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                  {(metaParts.length > 0 || scoreText) && <span className="opacity-35">·</span>}
                  <span>{detail.siteName}</span>
                </span>
              )}
            </div>

            {/* Synopsis with Expand / Collapse */}
            {synopsis && (
              <div className="max-w-[660px] mb-4">
                <p
                  className={`text-[14.5px] leading-[1.75] ${synopsisExpanded ? '' : 'line-clamp-3'}`}
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {synopsis}
                </p>
                {canToggleSynopsis && (
                  <button
                    type="button"
                    onClick={() => setSynopsisExpanded((v) => !v)}
                    className="mt-1.5 text-[13px] font-medium hover:opacity-80 transition-opacity cursor-pointer"
                    style={{ color: 'var(--accent-text)' }}
                  >
                    {synopsisExpanded ? '收起简介' : '展开全部'}
                  </button>
                )}
              </div>
            )}

            {/* Cast & Director */}
            {(detail.vod_director || detail.vod_actor) && (
              <div
                className="text-[12.5px] leading-relaxed max-w-[660px] truncate mb-7"
                style={{ color: 'var(--text-muted)' }}
              >
                {[
                  detail.vod_director ? `导演 ${detail.vod_director}` : '',
                  detail.vod_actor ? `主演 ${detail.vod_actor}` : '',
                ]
                  .filter(Boolean)
                  .join('  ·  ')}
              </div>
            )}

            {/* Unified Action Buttons */}
            <div className={`flex flex-wrap items-center gap-3 ${detail.vod_director || detail.vod_actor ? '' : 'mt-7'}`}>
              <button
                type="button"
                disabled={!primaryPlayTarget}
                onClick={() => primaryPlayTarget && handlePlay(lineIdx, primaryPlayTarget.epIndex)}
                className="detail-action-btn primary"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M6 4l15 8-15 8V4z" />
                </svg>
                <span className="max-w-[240px] truncate">
                  {primaryPlayTarget ? primaryPlayTarget.label : '暂无可播剧集'}
                </span>
              </button>

              <button
                type="button"
                disabled={favPending}
                onClick={() => void handleToggleFavorite()}
                aria-pressed={isFavorited}
                className={`detail-action-btn secondary ${isFavorited ? 'favorited' : ''}`}
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill={isFavorited ? 'currentColor' : 'none'}
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                </svg>
                <span>{isFavorited ? '已收藏' : '收藏'}</span>
              </button>

              <div className="relative" ref={extWrapRef}>
                <button
                  type="button"
                  disabled={!primaryPlayTarget || extBusy}
                  onClick={() => setExtMenuOpen((v) => !v)}
                  className="detail-action-btn secondary"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <polyline points="15 3 21 3 21 9" />
                    <line x1="10" y1="14" x2="21" y2="3" />
                  </svg>
                  <span>{extBusy ? '解析中...' : '外部播放'}</span>
                </button>

                {extMenuOpen && (
                  <div className="absolute left-0 top-13 w-56 rounded-2xl glass-strong p-2 z-40">
                    {players.length > 0 ? (
                      players.map((p) => (
                        <button
                          key={p.path || p.name}
                          type="button"
                          onClick={() => void handleExternalPlay(p.path)}
                          className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-[13px] hover:bg-[var(--win-btn-hover)] cursor-pointer"
                        >
                          <span className="truncate">{p.name}</span>
                          <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                            拉起
                          </span>
                        </button>
                      ))
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleExternalPlay()}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-[13px] hover:bg-[var(--win-btn-hover)] cursor-pointer"
                      >
                        <span>默认外部播放器</span>
                        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          拉起
                        </span>
                      </button>
                    )}
                    <div className="my-1 h-[1px]" style={{ background: 'var(--border-subtle)' }} />
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl()}
                      className="w-full text-left px-3 py-2 rounded-xl text-[13px] hover:bg-[var(--win-btn-hover)] cursor-pointer"
                      style={{ color: 'var(--accent-text)' }}
                    >
                      复制播放直链
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Netdisk Login Reminder */}
        {detail.netdiskNotices && detail.netdiskNotices.length > 0 && (
          <div
            className="mb-8 px-4 py-3 rounded-2xl text-[13px] flex flex-wrap items-center justify-between gap-3"
            style={{ background: 'var(--warn-soft)', border: '1px solid var(--warn-border)', color: 'var(--warn-text)' }}
          >
            <span>{detail.netdiskNotices[0]}</span>
            <button
              type="button"
              onClick={() => navigate('/netdisk')}
              className="text-[12.5px] font-medium underline cursor-pointer"
            >
              前往网盘登录 →
            </button>
          </div>
        )}

        {/* Section 1: Play Lines (Open Grouped Layout, No Giant Card) */}
        {totalLinesCount > 0 && (
          <section className="pt-8 pb-8" style={{ borderTop: '1px solid var(--divider)' }}>
            <div className="flex items-baseline justify-between gap-4 mb-4">
              <div className="flex items-baseline gap-2.5">
                <h2 className="text-[18px] font-semibold tracking-tight">播放线路</h2>
                <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                  共 {totalLinesCount} 条 · 当前：{currentLine?.name || '未选择'}
                </span>
              </div>
            </div>

            <div className="space-y-4">
              {lineGroups.map((group) => (
                <div key={group.id}>
                  {hasMultipleLineGroups && (
                    <div
                      className="text-[12px] font-medium mb-2.5 tracking-wide"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {group.label}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2.5">
                    {group.items.map(({ line, origIndex, available, usableCount }) => {
                      const isActive = origIndex === lineIdx;
                      return (
                        <button
                          key={`${line.name}-${origIndex}`}
                          type="button"
                          onClick={() => handleSelectLine(origIndex)}
                          className={`detail-line-card ${isActive ? 'active' : ''} ${!available ? 'empty' : ''}`}
                        >
                          <span
                            className="w-[7px] h-[7px] rounded-full shrink-0"
                            style={{
                              background: !available
                                ? 'var(--text-muted)'
                                : isActive
                                  ? 'var(--accent)'
                                  : 'var(--success)',
                            }}
                          />
                          <span>{line.name}</span>
                          <span
                            className="text-[11.5px] font-normal"
                            style={{ color: isActive ? 'var(--accent-text)' : 'var(--text-muted)' }}
                          >
                            {available ? `${usableCount} 集` : '不可用'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Section 2: Episodes (Open Grid Layout, Multi-State) */}
        <section className="pt-8" style={{ borderTop: '1px solid var(--divider)' }}>
          <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
            <div className="flex items-baseline gap-2.5">
              <h2 className="text-[18px] font-semibold tracking-tight">选集</h2>
              {currentLine && (
                <span className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                  {currentLine.episodes.length} 集
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {historyItem && (
                <button
                  type="button"
                  onClick={handleLocateContinue}
                  className="px-3 py-1.5 rounded-full text-[12.5px] font-medium hover:bg-[var(--win-btn-hover)] transition-colors cursor-pointer"
                  style={{ color: 'var(--accent-text)' }}
                >
                  定位续播 · {historyItem.epName}
                </button>
              )}
              {currentLine && currentLine.episodes.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    setReversed((r) => !r);
                    setGroupIdx(0);
                  }}
                  className="frosted-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[12.5px] font-medium"
                >
                  <span>{reversed ? '倒序' : '正序'}</span>
                </button>
              )}
            </div>
          </div>

          {/* Episode Range Groups (for > 40 episodes) */}
          {groups.length > 1 && (
            <div className="flex flex-wrap items-center gap-2 mb-5">
              {groups.map((g, i) => (
                <button
                  key={g.label}
                  type="button"
                  onClick={() => setGroupIdx(i)}
                  className={`filter-pill px-3.5 py-1 rounded-full text-[12.5px] font-medium ${
                    i === safeGroupIdx ? 'active' : ''
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          )}

          {visibleEpisodes.length > 0 ? (
            <div className="detail-ep-grid">
              {visibleEpisodes.map(({ ep, origIndex }) => {
                const isUnavailable = !ep.url || !ep.url.trim();
                const isCurrent = origIndex === activeEpIndex && !isUnavailable;
                const isSameHistoryLine = historyItem?.lineIndex === lineIdx;
                const isWatched =
                  !isCurrent &&
                  !isUnavailable &&
                  isSameHistoryLine &&
                  historyItem !== null &&
                  (origIndex < historyItem.epIndex ||
                    (origIndex === historyItem.epIndex && historyEpCompleted));

                const stateClass = isUnavailable
                  ? 'unavailable'
                  : isCurrent
                    ? 'current'
                    : isWatched
                      ? 'watched'
                      : '';

                return (
                  <button
                    key={`${ep.url}-${origIndex}`}
                    ref={isCurrent ? activeEpBtnRef : undefined}
                    type="button"
                    disabled={isUnavailable}
                    onClick={() => handlePlay(lineIdx, origIndex)}
                    title={isUnavailable ? `${ep.name}（暂无可用地址）` : ep.name}
                    className={`detail-ep-btn ${stateClass}`}
                  >
                    {isCurrent && (
                      <span className="eq-bars">
                        <span />
                        <span />
                        <span />
                      </span>
                    )}
                    <span className="truncate">{ep.name}</span>
                    {isWatched && (
                      <svg
                        width="11"
                        height="11"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="shrink-0 opacity-60"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                    {isCurrent && (
                      <span
                        className="absolute left-0 right-0 bottom-0 h-[2.5px]"
                        style={{ background: 'var(--accent)' }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <EmptyState
              compact
              icon={
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="3" y="4" width="18" height="16" rx="2" />
                  <path d="M10 9l5 3-5 3V9z" />
                </svg>
              }
              title="当前线路暂无可播剧集"
              description="可尝试切换上方其他播放线路"
            />
          )}
        </section>
      </div>
    </main>
  );
}
