import { useEffect, useRef, useState } from 'react';
import { api } from '@/api/tauri';
import type { DanmakuAnimeOption, DanmakuEpisodeOption, DanmakuLoadResult } from '@/types';

interface DanmakuMatchModalProps {
  open: boolean;
  defaultKeyword: string;
  currentAnimeId?: string;
  currentEpisodeId?: string;
  onClose: () => void;
  onLoaded: (result: DanmakuLoadResult) => void;
  onClear: () => void;
}

export function DanmakuMatchModal({
  open,
  defaultKeyword,
  currentAnimeId,
  currentEpisodeId,
  onClose,
  onLoaded,
  onClear,
}: DanmakuMatchModalProps) {
  const [keyword, setKeyword] = useState(defaultKeyword);
  const [searching, setSearching] = useState(false);
  const [loadingEp, setLoadingEp] = useState(false);
  const [candidates, setCandidates] = useState<DanmakuAnimeOption[]>([]);
  const [selectedAnime, setSelectedAnime] = useState<DanmakuAnimeOption | null>(null);
  const [selectedEp, setSelectedEp] = useState<DanmakuEpisodeOption | null>(null);
  const [manualUrl, setManualUrl] = useState('');
  const [error, setError] = useState('');

  const activeAnimeRef = useRef<HTMLButtonElement>(null);
  const activeEpRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    setKeyword(defaultKeyword);
    setError('');
    void runSearch(defaultKeyword);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, defaultKeyword]);

  useEffect(() => {
    if (!open) return;
    window.setTimeout(() => {
      activeAnimeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      activeEpRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  }, [open, selectedAnime, selectedEp]);

  const runSearch = async (kw: string) => {
    const clean = kw.trim();
    if (!clean) return;
    setSearching(true);
    setError('');
    try {
      const list = await api.danmakuSearch(clean);
      setCandidates(list);
      const matchedAnime =
        list.find((a) => currentAnimeId && a.id === currentAnimeId) || list[0] || null;
      setSelectedAnime(matchedAnime);
      if (matchedAnime) {
        const matchedEp =
          matchedAnime.episodes.find((ep) => currentEpisodeId && ep.id === currentEpisodeId) ||
          matchedAnime.episodes[0] ||
          null;
        setSelectedEp(matchedEp);
      } else {
        setSelectedEp(null);
      }
    } catch (err) {
      setError(`搜索弹幕失败：${String(err)}`);
    } finally {
      setSearching(false);
    }
  };

  const handleConfirmEpisode = async () => {
    if (!selectedAnime || !selectedEp) return;
    setLoadingEp(true);
    setError('');
    try {
      const res = await api.danmakuLoadEpisode({
        source: selectedEp.source,
        episodeId: selectedEp.id,
        title: selectedAnime.title,
        episodeTitle: selectedEp.title,
        animeId: selectedAnime.id,
      });
      if (!res.ok) {
        setError(res.error || '加载弹幕失败');
        return;
      }
      onLoaded(res);
      onClose();
    } catch (err) {
      setError(`加载弹幕失败：${String(err)}`);
    } finally {
      setLoadingEp(false);
    }
  };

  const handleLoadUrl = async () => {
    const url = manualUrl.trim();
    if (!url) return;
    setLoadingEp(true);
    setError('');
    try {
      const res = await api.danmakuLoadUrl(url);
      if (!res.ok) {
        setError(res.error || '远程弹幕解析失败');
        return;
      }
      onLoaded(res);
      onClose();
    } catch (err) {
      setError(`加载远程弹幕失败：${String(err)}`);
    } finally {
      setLoadingEp(false);
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="danmaku-modal-title"
      className="fixed inset-0 z-[75] flex items-center justify-center p-4 modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-[700px] modal-panel surface-glass-strong p-6 relative">
        <button
          type="button"
          aria-label="关闭"
          onClick={onClose}
          className="absolute top-4 right-4 w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--win-btn-hover)] cursor-pointer transition-colors"
          style={{ color: 'var(--text-secondary)' }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
            <path d="M18 6L6 18M6 6l12 12" />
          </svg>
        </button>

        <h3 id="danmaku-modal-title" className="text-[17px] font-semibold mb-1">弹幕手动匹配</h3>
        <p className="text-[12.5px] mb-4" style={{ color: 'var(--text-secondary)' }}>
          自动定位已匹配剧目与集数，支持跨平台检索或直接输入弹幕 URL
        </p>

        <div className="flex items-center gap-2 mb-4">
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void runSearch(keyword);
            }}
            placeholder="输入剧名搜索弹幕库..."
            className="cinema-input flex-1 text-[13px]"
          />
          <button
            type="button"
            disabled={searching}
            onClick={() => void runSearch(keyword)}
            className="frosted-btn primary px-4 py-2 rounded-[10px] text-[13px] font-medium"
          >
            {searching ? '搜索中...' : '搜索'}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 h-[260px]">
          <div className="sm:col-span-5 space-y-1.5 overflow-y-auto pr-1">
            {candidates.map((cand) => {
              const active = selectedAnime?.id === cand.id && selectedAnime?.source === cand.source;
              return (
                <button
                  key={`${cand.source}-${cand.id}`}
                  ref={active ? activeAnimeRef : undefined}
                  type="button"
                  onClick={() => {
                    setSelectedAnime(cand);
                    setSelectedEp(cand.episodes[0] || null);
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-xl transition-all cursor-pointer"
                  style={
                    active
                      ? { background: 'var(--accent-soft)', border: '1px solid var(--accent-border)' }
                      : { background: 'var(--chip-bg)', border: '1px solid var(--border-subtle)' }
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="text-[13px] font-medium truncate"
                      style={{ color: active ? 'var(--accent-text)' : 'var(--text-primary)' }}
                    >
                      {cand.title}
                    </span>
                    <span className="text-[11px] shrink-0 uppercase" style={{ color: 'var(--text-muted)' }}>
                      {cand.source}
                    </span>
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    共 {cand.episodes.length} 集 {cand.type ? `· ${cand.type}` : ''}
                  </div>
                </button>
              );
            })}
            {!searching && candidates.length === 0 && (
              <div className="py-12 text-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                暂无匹配剧目
              </div>
            )}
          </div>

          <div className="sm:col-span-7 flex flex-col overflow-hidden">
            <div className="text-[12px] mb-2" style={{ color: 'var(--text-muted)' }}>
              选择对应集数 {selectedAnime ? `（${selectedAnime.title}）` : ''}
            </div>
            <div className="grid grid-cols-3 gap-1.5 overflow-y-auto pr-1">
              {(selectedAnime?.episodes || []).map((ep) => {
                const isSel = selectedEp?.id === ep.id;
                return (
                  <button
                    key={ep.id}
                    ref={isSel ? activeEpRef : undefined}
                    type="button"
                    title={ep.title}
                    onClick={() => setSelectedEp(ep)}
                    className="h-9 px-2 rounded-lg text-[12px] font-medium truncate transition-all cursor-pointer"
                    style={
                      isSel
                        ? { background: 'var(--accent)', color: '#FFFFFF' }
                        : { background: 'var(--chip-bg)', color: 'var(--text-primary)', border: '1px solid var(--border-subtle)' }
                    }
                  >
                    {ep.title}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Manual URL quick load */}
        <div className="flex items-center gap-2 mt-4">
          <input
            type="text"
            value={manualUrl}
            onChange={(e) => setManualUrl(e.target.value)}
            placeholder="或粘贴 XML / JSON 弹幕直链..."
            className="cinema-input flex-1 font-mono text-[12px]"
          />
          <button
            type="button"
            disabled={loadingEp || !manualUrl.trim()}
            onClick={() => void handleLoadUrl()}
            className="frosted-btn px-3.5 py-1.5 rounded-[10px] text-[12.5px]"
          >
            加载链接
          </button>
        </div>

        {error && <div className="mt-2.5 text-[12px]" style={{ color: 'var(--danger-text)' }}>{error}</div>}

        <div className="flex flex-wrap items-center justify-between gap-2 mt-5 pt-4" style={{ borderTop: '1px solid var(--border-subtle)' }}>
          <button
            type="button"
            onClick={() => {
              onClear();
              onClose();
            }}
            className="frosted-btn danger px-3.5 py-1.5 rounded-full text-[12.5px]"
          >
            清空当前弹幕
          </button>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="frosted-btn px-4 py-1.5 rounded-full text-[12.5px]">
              取消
            </button>
            <button
              type="button"
              disabled={loadingEp || !selectedEp}
              onClick={() => void handleConfirmEpisode()}
              className="frosted-btn primary px-4 py-1.5 rounded-full text-[12.5px] font-medium"
            >
              {loadingEp ? '加载中...' : '加载选中弹幕'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
