import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api, isTauriRuntime } from '@/api/tauri';
import { PosterImage } from '@/components/PosterImage';
import { useAppStore } from '@/store/appStore';
import type { PlayerInfo, VodDetail } from '@/types';
import { buildEpisodeGroups } from '@/utils/media';

export function DetailPage() {
  const { siteKey = '', vodId = '' } = useParams();
  const decodedSiteKey = decodeURIComponent(siteKey);
  const decodedVodId = decodeURIComponent(vodId);
  const navigate = useNavigate();

  const { library, refreshLibrary, showToast } = useAppStore();

  const [detail, setDetail] = useState<VodDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [lineIdx, setLineIdx] = useState(0);
  const [reversed, setReversed] = useState(false);
  const [groupIdx, setGroupIdx] = useState(0);

  const [players, setPlayers] = useState<PlayerInfo[]>([]);
  const [extMenuOpen, setExtMenuOpen] = useState(false);
  const extWrapRef = useRef<HTMLDivElement>(null);
  const activeEpBtnRef = useRef<HTMLButtonElement>(null);

  const historyItem = useMemo(() => {
    for (const group of library.history || []) {
      const hit = group.items.find(
        (h) => h.siteKey === decodedSiteKey && h.vodId === decodedVodId,
      );
      if (hit) return hit;
    }
    return null;
  }, [library.history, decodedSiteKey, decodedVodId]);

  const isFavorited = useMemo(
    () =>
      library.favorites.some(
        (f) => f.siteKey === decodedSiteKey && f.vodId === decodedVodId,
      ),
    [library.favorites, decodedSiteKey, decodedVodId],
  );

  useEffect(() => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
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

  // Scroll highlighted continue-watching episode into view
  useEffect(() => {
    if (!loading && activeEpBtnRef.current) {
      activeEpBtnRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [loading, lineIdx, groupIdx]);

  const currentLine = detail?.lines[lineIdx] || null;
  const groups = useMemo(
    () => buildEpisodeGroups(currentLine?.episodes || [], reversed, 40),
    [currentLine, reversed],
  );
  const safeGroupIdx = Math.min(groupIdx, Math.max(0, groups.length - 1));
  const visibleEpisodes = groups[safeGroupIdx]?.items || [];

  const targetEpIndex =
    historyItem && historyItem.lineIndex === lineIdx ? historyItem.epIndex : 0;
  const targetEp = currentLine?.episodes[targetEpIndex] || currentLine?.episodes[0];

  const handlePlay = (lIdx: number, eIdx: number) => {
    if (!detail) return;
    navigate(
      `/player/${encodeURIComponent(detail.siteKey)}/${encodeURIComponent(detail.vod_id)}?line=${lIdx}&ep=${eIdx}`,
      { state: { detail } },
    );
  };

  const handleToggleFavorite = async () => {
    if (!detail) return;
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
      showToast(`收藏操作失败：${String(err)}`);
    }
  };

  const handleExternalPlay = async () => {
    if (!detail || !targetEp) return;
    setExtMenuOpen(false);
    try {
      showToast('正在解析播放地址...');
      const parsed = await api.parseResolve(targetEp.url, detail.siteKey, currentLine?.name);
      if (!parsed.ok || !parsed.url) {
        showToast(parsed.message || '地址解析失败');
        return;
      }
      const msg = await api.playerOpen(parsed.url, `${detail.vod_name} - ${targetEp.name}`);
      showToast(msg || '已拉起外部播放器');
    } catch (err) {
      showToast(`外部播放失败：${String(err)}`);
    }
  };

  const handleCopyUrl = async () => {
    if (!detail || !targetEp) return;
    setExtMenuOpen(false);
    try {
      const parsed = await api.parseResolve(targetEp.url, detail.siteKey, currentLine?.name);
      const url = parsed.ok && parsed.url ? parsed.url : targetEp.url;
      await navigator.clipboard.writeText(url);
      showToast('已复制播放直链');
    } catch (err) {
      showToast(`复制失败：${String(err)}`);
    }
  };

  const handleLocateContinue = () => {
    if (!detail || !historyItem) return;
    const targetLine = historyItem.lineIndex < detail.lines.length ? historyItem.lineIndex : 0;
    setLineIdx(targetLine);
    const eps = detail.lines[targetLine]?.episodes || [];
    const nextGroups = buildEpisodeGroups(eps, reversed, 40);
    const foundGroup = nextGroups.findIndex((g) =>
      g.items.some((item) => item.origIndex === historyItem.epIndex),
    );
    if (foundGroup >= 0) setGroupIdx(foundGroup);
    showToast(`已定位至：${historyItem.epName}`);
  };

  if (loading) {
    return (
      <main className="relative z-10 max-w-[1360px] mx-auto px-6 sm:px-10 pt-24 pb-24">
        <div className="flex gap-8 animate-pulse">
          <div className="w-[210px] aspect-[2/3] rounded-[16px]" style={{ background: 'var(--bg-card)' }} />
          <div className="flex-1 space-y-4 pt-6">
            <div className="h-10 w-64 rounded-xl" style={{ background: 'var(--bg-card)' }} />
            <div className="h-4 w-96 rounded-lg" style={{ background: 'var(--bg-card)' }} />
            <div className="h-16 w-full max-w-xl rounded-xl" style={{ background: 'var(--bg-card)' }} />
          </div>
        </div>
      </main>
    );
  }

  if (error || !detail) {
    return (
      <main className="relative z-10 min-h-full flex flex-col items-center justify-center px-6 py-12 text-center">
        <div className="text-[16px] font-medium mb-2">加载影片详情失败</div>
        <p className="text-[13px] mb-5 max-w-md" style={{ color: 'var(--text-secondary)' }}>
          {error || '未找到对应影片信息'}
        </p>
        <button type="button" onClick={() => navigate(-1)} className="frosted-btn primary px-5 py-2 rounded-full text-[13px]">
          返回上一页
        </button>
      </main>
    );
  }

  const tags = [detail.vod_year, detail.type_name, detail.vod_area, detail.vod_remarks].filter(Boolean);

  return (
    <main className="relative z-10 w-full pb-28">
      {/* Atmospheric Blurred Backdrop */}
      <div className="absolute top-0 left-0 right-0 h-[500px] overflow-hidden pointer-events-none z-0">
        <div className="w-full h-full scale-110 blur-[32px] opacity-65">
          <PosterImage src={detail.vod_pic} alt={detail.vod_name} className="w-full h-full object-cover" />
        </div>
        <div
          className="absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, var(--hero-fade-top) 0%, var(--hero-fade-mid) 52%, var(--hero-fade-bot) 100%)',
          }}
        />
      </div>

      <div className="relative z-10 max-w-[1360px] mx-auto px-6 sm:px-10 pt-24">
        <section className="flex flex-col md:flex-row items-start md:items-end gap-8 lg:gap-10 pb-10">
          <div className="w-[180px] sm:w-[224px] aspect-[2/3] rounded-[16px] overflow-hidden border border-white/15 shadow-2xl shrink-0 bg-[#141821]">
            <PosterImage src={detail.vod_pic} alt={detail.vod_name} />
          </div>

          <div className="flex-1 min-w-0 pb-1">
            <h1 className="text-3xl sm:text-[42px] font-bold tracking-tight leading-[1.14] mb-3.5">
              {detail.vod_name}
            </h1>

            <div className="flex flex-wrap items-center gap-2 mb-4">
              {tags.map((t, idx) => (
                <span
                  key={`${t}-${idx}`}
                  className="px-2.5 py-0.5 rounded-full text-[12px] font-medium"
                  style={
                    idx === tags.length - 1
                      ? { background: 'var(--accent-soft)', color: 'var(--accent-text)', border: '1px solid var(--accent-border)' }
                      : { background: 'var(--chip-bg)', color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }
                  }
                >
                  {t}
                </span>
              ))}
              {detail.vod_score && detail.vod_score !== '0' && (
                <span className="inline-flex items-center gap-1 ml-1 text-[14px] font-semibold text-amber-400">
                  ★ {detail.vod_score}
                </span>
              )}
              <span className="text-[12px] ml-1" style={{ color: 'var(--text-muted)' }}>
                来源：{detail.siteName}
              </span>
            </div>

            {detail.vod_content && (
              <p className="line-clamp-3 max-w-2xl text-[14px] leading-[1.68] mb-3" style={{ color: 'var(--text-secondary)' }}>
                {detail.vod_content.replace(/<[^>]+>/g, '').trim()}
              </p>
            )}

            {(detail.vod_director || detail.vod_actor) && (
              <div className="text-[12.5px] mb-7 truncate max-w-2xl" style={{ color: 'var(--text-muted)' }}>
                {[
                  detail.vod_director ? `导演：${detail.vod_director}` : '',
                  detail.vod_actor ? `主演：${detail.vod_actor}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={!targetEp}
                onClick={() => handlePlay(lineIdx, targetEpIndex)}
                className="frosted-btn primary inline-flex items-center gap-2 px-6 py-2.5 rounded-full text-[14px] font-medium"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M6 4l15 8-15 8V4z" />
                </svg>
                <span>
                  {historyItem ? `继续播放 ${historyItem.epName}` : targetEp ? `立即播放 ${targetEp.name}` : '暂无可播剧集'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleToggleFavorite()}
                className="frosted-btn inline-flex items-center gap-2 px-5 py-2.5 rounded-full text-[14px] font-medium"
                style={
                  isFavorited
                    ? { background: 'var(--accent-soft)', borderColor: 'var(--accent-border)', color: 'var(--accent-text)' }
                    : undefined
                }
              >
                <span>{isFavorited ? '★ 已收藏' : '☆ 收藏'}</span>
              </button>

              <div className="relative" ref={extWrapRef}>
                <button
                  type="button"
                  disabled={!targetEp}
                  onClick={() => setExtMenuOpen((v) => !v)}
                  className="frosted-btn inline-flex items-center gap-1.5 px-4 py-2.5 rounded-full text-[13.5px] font-medium"
                >
                  <span>外部播放</span>
                </button>
                {extMenuOpen && (
                  <div className="absolute left-0 top-12 w-52 rounded-2xl glass-strong p-2 z-40">
                    <button
                      type="button"
                      onClick={() => void handleExternalPlay()}
                      className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-[13px] hover:bg-white/10 cursor-pointer"
                    >
                      <span>{players[0]?.name || '默认外部播放器'}</span>
                      <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        拉起
                      </span>
                    </button>
                    <div className="my-1 h-[1px]" style={{ background: 'var(--border-subtle)' }} />
                    <button
                      type="button"
                      onClick={() => void handleCopyUrl()}
                      className="w-full text-left px-3 py-2 rounded-xl text-[13px] hover:bg-white/10 cursor-pointer"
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

        {/* Netdisk notices if any */}
        {detail.netdiskNotices && detail.netdiskNotices.length > 0 && (
          <div
            className="mb-5 px-4 py-3 rounded-2xl text-[13px] flex flex-wrap items-center justify-between gap-3"
            style={{ background: 'rgba(245, 158, 11, 0.12)', border: '1px solid rgba(245, 158, 11, 0.28)', color: '#FBBF24' }}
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

        {/* Lines & Episodes Panel */}
        <section className="glass-surface rounded-[16px] p-6 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-4 pb-5" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
            <div className="flex flex-wrap items-center gap-2">
              {detail.lines.map((line, i) => (
                <button
                  key={`${line.name}-${i}`}
                  type="button"
                  onClick={() => {
                    setLineIdx(i);
                    setGroupIdx(0);
                  }}
                  className={`filter-pill px-4 py-1.5 rounded-full text-[13px] font-medium ${i === lineIdx ? 'active' : ''}`}
                >
                  {line.name} ({line.episodes.length})
                </button>
              ))}
            </div>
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
          </div>

          {(groups.length > 1 || historyItem) && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 pb-1">
              <div className="flex flex-wrap items-center gap-2">
                {groups.length > 1 &&
                  groups.map((g, i) => (
                    <button
                      key={g.label}
                      type="button"
                      onClick={() => setGroupIdx(i)}
                      className="px-3.5 py-1 rounded-full text-[12.5px] font-medium transition-all cursor-pointer"
                      style={
                        i === safeGroupIdx
                          ? { background: 'var(--accent-soft)', color: 'var(--accent-text)', border: '1px solid var(--accent-border)' }
                          : { color: 'var(--text-secondary)' }
                      }
                    >
                      {g.label}
                    </button>
                  ))}
              </div>
              {historyItem && (
                <button
                  type="button"
                  onClick={handleLocateContinue}
                  className="text-[12px] font-medium px-3 py-1 rounded-full hover:bg-white/10 cursor-pointer"
                  style={{ color: 'var(--accent-text)' }}
                >
                  定位续播 ({historyItem.epName})
                </button>
              )}
            </div>
          )}

          {visibleEpisodes.length > 0 ? (
            <div className="episode-grid mt-4">
              {visibleEpisodes.map(({ ep, origIndex }) => {
                const isCur = historyItem?.lineIndex === lineIdx && historyItem?.epIndex === origIndex;
                return (
                  <button
                    key={`${ep.url}-${origIndex}`}
                    ref={isCur ? activeEpBtnRef : undefined}
                    type="button"
                    onClick={() => handlePlay(lineIdx, origIndex)}
                    title={ep.name}
                    className={`ep-btn ${isCur ? 'current' : ''}`}
                  >
                    {isCur && (
                      <span className="eq-bars">
                        <span />
                        <span />
                        <span />
                      </span>
                    )}
                    <span className="truncate">{ep.name}</span>
                    {isCur && (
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
            <div className="py-12 text-center text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
              当前线路暂无可播剧集
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
