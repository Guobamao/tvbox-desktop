import type { RefObject } from 'react';
import { PosterImage } from '@/components/PosterImage';
import type { AppSettings, DanmakuItem, Episode, HistoryItem, VodDetail } from '@/types';
import type { DanmakuMeta, DrawerTab } from './playerHelpers';

interface EpisodeGroup {
  label: string;
  items: Array<{ ep: Episode; origIndex: number }>;
}

export interface PlayerDrawerProps {
  drawerTab: DrawerTab | null;
  setDrawerTab: (tab: DrawerTab | null) => void;
  drawerBodyRef: RefObject<HTMLDivElement | null>;
  activeEpBtnRef: RefObject<HTMLButtonElement | null>;
  pointerInControlsRef: RefObject<boolean>;
  clearIdleTimer: () => void;
  scheduleAutoHide: () => void;
  detail: VodDetail | null;
  currentEp: Episode | null;
  currentLine: VodDetail['lines'][number] | null;
  lineIdx: number;
  epIdx: number;
  openDetailPage: () => void;
  setGroupIdx: (idx: number) => void;
  totalEpisodes: number;
  reversed: boolean;
  setReversed: (fn: (prev: boolean) => boolean) => void;
  groups: EpisodeGroup[];
  safeGroupIdx: number;
  visibleEpisodes: Array<{ ep: Episode; origIndex: number }>;
  hasLongEpNames: boolean;
  currentHistoryItem: HistoryItem | null;
  selectEpisode: (lineIndex: number, epIndex: number, toastMsg?: string) => void;
  danmakuMeta: DanmakuMeta | null;
  setDanmakuMeta: (meta: DanmakuMeta | null) => void;
  danmakuOn: boolean;
  handleToggleDanmaku: () => void;
  dmOpacityPct: number;
  settings: AppSettings;
  patchDanmakuSetting: (patch: Partial<AppSettings['danmaku']>) => void;
  setMatchModalOpen: (open: boolean) => void;
  applyDanmakuToPlayer: (items: DanmakuItem[]) => void;
  showToast: (msg: string) => void;
  showOsd: (msg: string) => void;
  netdiskStreams: { originalUrl: string; transcodeUrl?: string } | null;
  streamMode: 'original' | 'transcode';
  switchNetdiskMode: (mode: 'original' | 'transcode', reason?: string) => void;
}

export function PlayerDrawer({
  drawerTab,
  setDrawerTab,
  drawerBodyRef,
  activeEpBtnRef,
  pointerInControlsRef,
  clearIdleTimer,
  scheduleAutoHide,
  detail,
  currentEp,
  currentLine,
  lineIdx,
  epIdx,
  openDetailPage,
  setGroupIdx,
  totalEpisodes,
  reversed,
  setReversed,
  groups,
  safeGroupIdx,
  visibleEpisodes,
  hasLongEpNames,
  currentHistoryItem,
  selectEpisode,
  danmakuMeta,
  setDanmakuMeta,
  danmakuOn,
  handleToggleDanmaku,
  dmOpacityPct,
  settings,
  patchDanmakuSetting,
  setMatchModalOpen,
  applyDanmakuToPlayer,
  showToast,
  showOsd,
  netdiskStreams,
  streamMode,
  switchNetdiskMode,
}: PlayerDrawerProps) {
  return (
    <>
      <div
        className={`player-drawer-scrim ${drawerTab !== null ? 'open' : ''}`}
        onClick={() => setDrawerTab(null)}
      />

      <aside
        role="dialog"
        aria-modal={drawerTab !== null}
        aria-label="播放器功能抽屉"
        className={`player-drawer-overlay surface-glass-strong ${drawerTab !== null ? 'open' : ''}`}
        onMouseEnter={() => {
          pointerInControlsRef.current = true;
          clearIdleTimer();
        }}
        onMouseLeave={() => {
          pointerInControlsRef.current = false;
          scheduleAutoHide();
        }}
      >
        {/* Drawer Header: Poster + Title (click to open Detail) + 3 Tabs */}
        <div
          className="px-4 pt-3.5 pb-3 shrink-0"
          style={{ borderBottom: '1px solid var(--divider)' }}
        >
          <div className="flex items-center justify-between gap-2 mb-3">
            <button
              type="button"
              disabled={!detail}
              onClick={openDetailPage}
              title={detail ? `查看「${detail.vod_name}」详情` : undefined}
              className="flex items-center gap-2.5 min-w-0 flex-1 text-left group cursor-pointer disabled:cursor-default"
            >
              <div
                className="w-8 aspect-[2/3] rounded-[6px] overflow-hidden shrink-0"
                style={{ border: '1px solid var(--border-subtle)', background: 'var(--bg-card)' }}
              >
                <PosterImage
                  src={detail?.vod_pic}
                  alt={detail?.vod_name || '海报'}
                  hideFallbackText
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <div
                  className="text-[13.5px] font-semibold truncate group-hover:underline"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {detail?.vod_name || '播放控制'}
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                  {currentEp ? currentEp.name : '等待加载'}
                  {currentLine ? ` · ${currentLine.name}` : ''}
                </div>
              </div>
            </button>
            <button
              type="button"
              aria-label="关闭抽屉"
              onClick={() => setDrawerTab(null)}
              className="frosted-btn w-7 h-7 !p-0 rounded-full shrink-0 flex items-center justify-center"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>

          <div className="seg-control w-full grid grid-cols-3">
            {(
              [
                { id: 'episodes', label: '选集' },
                { id: 'danmaku', label: '弹幕' },
                { id: 'lines', label: '播放线路' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setDrawerTab(t.id)}
                className={`seg-btn !px-2 text-center ${drawerTab === t.id ? 'active' : ''}`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Drawer Body */}
        <div ref={drawerBodyRef} className="flex-1 overflow-y-auto px-4 py-3.5 min-h-0">
          {/* Tab 1: Episodes (>40 Chunks + Sort) */}
          {drawerTab === 'episodes' && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  共 {totalEpisodes} 集
                </span>

                {totalEpisodes > 1 && (
                  <button
                    type="button"
                    onClick={() => setReversed((r) => !r)}
                    className="frosted-btn h-7 px-2.5 rounded-full text-[11.5px] font-medium shrink-0"
                  >
                    {reversed ? '倒序' : '正序'}
                  </button>
                )}
              </div>

              {groups.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {groups.map((g, i) => (
                    <button
                      key={g.label}
                      type="button"
                      onClick={() => setGroupIdx(i)}
                      className={`filter-pill px-2.5 py-0.5 rounded-full text-[11px] font-medium ${
                        i === safeGroupIdx ? 'active' : ''
                      }`}
                    >
                      {g.label}
                    </button>
                  ))}
                </div>
              )}

              {visibleEpisodes.length > 0 ? (
                <div className={`grid ${hasLongEpNames ? 'grid-cols-2' : 'grid-cols-3'} gap-2`}>
                  {visibleEpisodes.map(({ ep, origIndex }) => {
                    const isUnavailable = !ep.url || !ep.url.trim();
                    const isCur = origIndex === epIdx && !isUnavailable;
                    const isWatched =
                      !isCur &&
                      !isUnavailable &&
                      currentHistoryItem !== null &&
                      origIndex < currentHistoryItem.epIndex;
                    const stateClass = isUnavailable
                      ? 'unavailable'
                      : isCur
                        ? 'current'
                        : isWatched
                          ? 'watched'
                          : '';

                    return (
                      <button
                        key={`${ep.url}-${origIndex}`}
                        ref={isCur ? activeEpBtnRef : undefined}
                        type="button"
                        disabled={isUnavailable}
                        title={isUnavailable ? `${ep.name}（暂无可用地址）` : ep.name}
                        onClick={() => selectEpisode(lineIdx, origIndex)}
                        className={`player-ep-btn ${stateClass}`}
                      >
                        {isCur && (
                          <span className="eq-bars" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                          </span>
                        )}
                        <span className="truncate">{ep.name}</span>
                        {isWatched && (
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" className="shrink-0 opacity-60" aria-hidden="true">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                        {isCur && (
                          <span
                            className="absolute left-0 right-0 bottom-0 h-[2px]"
                            style={{ background: 'var(--accent)' }}
                          />
                        )}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="py-12 text-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                  暂无可选剧集
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Danmaku Toggle + Live Settings + Match Entry */}
          {drawerTab === 'danmaku' && (
            <div className="space-y-3.5">
              <div
                className="flex items-center justify-between p-3 rounded-2xl"
                style={{ background: 'var(--bg-subcard)', border: '1px solid var(--border-subtle)' }}
              >
                <div>
                  <div className="text-[13px] font-medium" style={{ color: 'var(--text-primary)' }}>
                    显示弹幕
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    {danmakuMeta
                      ? `${danmakuMeta.source} · ${danmakuMeta.count} 条`
                      : '当前未加载弹幕'}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={danmakuOn}
                  onClick={handleToggleDanmaku}
                  className="apple-switch"
                >
                  <span className="knob" />
                </button>
              </div>

              <div
                className="p-3.5 rounded-2xl space-y-3.5"
                style={{ background: 'var(--bg-subcard)', border: '1px solid var(--border-subtle)' }}
              >
                <div>
                  <div className="flex justify-between text-[12px] mb-1.5">
                    <span style={{ color: 'var(--text-primary)' }}>不透明度</span>
                    <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                      {dmOpacityPct}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={20}
                    max={100}
                    step={5}
                    value={dmOpacityPct}
                    onChange={(e) => patchDanmakuSetting({ opacity: Number(e.target.value) / 100 })}
                    className="cinema-slider w-full"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[12px] mb-1.5">
                    <span style={{ color: 'var(--text-primary)' }}>字体大小</span>
                    <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                      {settings.danmaku.fontSize}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={16}
                    max={36}
                    step={1}
                    value={settings.danmaku.fontSize}
                    onChange={(e) => patchDanmakuSetting({ fontSize: Number(e.target.value) })}
                    className="cinema-slider w-full"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[12px] mb-1.5">
                    <span style={{ color: 'var(--text-primary)' }}>显示区域</span>
                    <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                      {settings.danmaku.area}% 画面
                    </span>
                  </div>
                  <input
                    type="range"
                    min={25}
                    max={100}
                    step={25}
                    value={settings.danmaku.area}
                    onChange={(e) => patchDanmakuSetting({ area: Number(e.target.value) })}
                    className="cinema-slider w-full"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[12px] mb-1.5">
                    <span style={{ color: 'var(--text-primary)' }}>滚动速度</span>
                    <span className="font-mono" style={{ color: 'var(--text-secondary)' }}>
                      {settings.danmaku.speed}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={3}
                    max={12}
                    step={1}
                    value={settings.danmaku.speed}
                    onChange={(e) => patchDanmakuSetting({ speed: Number(e.target.value) })}
                    className="cinema-slider w-full"
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[12px]" style={{ color: 'var(--text-primary)' }}>
                    防重叠轨道
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.danmaku.antiOverlap}
                    onClick={() =>
                      patchDanmakuSetting({ antiOverlap: !settings.danmaku.antiOverlap })
                    }
                    className="apple-switch"
                  >
                    <span className="knob" />
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMatchModalOpen(true)}
                  className="frosted-btn primary flex-1 py-2 rounded-full text-[12.5px] font-medium"
                >
                  {danmakuMeta ? '更换弹幕源' : '手动匹配弹幕'}
                </button>
                {danmakuMeta && (
                  <button
                    type="button"
                    onClick={() => {
                      setDanmakuMeta(null);
                      applyDanmakuToPlayer([]);
                      showToast('已清空当前弹幕');
                    }}
                    className="frosted-btn danger px-3.5 py-2 rounded-full text-[12px]"
                  >
                    清空
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Tab 3: Play Lines + Netdisk Dual-Stream Switch */}
          {drawerTab === 'lines' && (
            <div className="space-y-3">
              {netdiskStreams?.transcodeUrl && (
                <div
                  className="p-3 rounded-2xl"
                  style={{ background: 'var(--bg-subcard)', border: '1px solid var(--border-subtle)' }}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[12px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      网盘播放流
                    </span>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      解码异常时自动回退
                    </span>
                  </div>
                  <div className="seg-control w-full grid grid-cols-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (streamMode !== 'original') switchNetdiskMode('original');
                      }}
                      className={`seg-btn !px-2 text-center ${streamMode === 'original' ? 'active' : ''}`}
                    >
                      原画直连
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (streamMode !== 'transcode') switchNetdiskMode('transcode');
                      }}
                      className={`seg-btn !px-2 text-center ${streamMode === 'transcode' ? 'active' : ''}`}
                    >
                      官方转码流
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-2">
                {(detail?.lines || []).map((line, i) => {
                  const isActive = i === lineIdx;
                  const usableCount = line.episodes.filter((ep) => Boolean(ep.url && ep.url.trim())).length;
                  return (
                    <button
                      key={`${line.name}-${i}`}
                      type="button"
                      onClick={() => {
                        if (i === lineIdx) return;
                        selectEpisode(
                          i,
                          Math.min(epIdx, Math.max(0, line.episodes.length - 1)),
                          `已切换至线路：${line.name}`,
                        );
                        showOsd(`线路：${line.name}`);
                      }}
                      className={`player-line-card ${isActive ? 'active' : ''}`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2 h-2 rounded-full shrink-0"
                            style={{
                              background:
                                usableCount === 0
                                  ? 'var(--text-muted)'
                                  : isActive
                                    ? 'var(--accent)'
                                    : 'var(--success)',
                            }}
                          />
                          <span className="text-[13px] font-medium truncate">{line.name}</span>
                        </div>
                        <div className="text-[11px] mt-0.5 pl-4" style={{ color: 'var(--text-muted)' }}>
                          共 {usableCount} 集可用
                        </div>
                      </div>
                      {isActive && (
                        <span className="text-[11.5px] font-semibold shrink-0">当前使用</span>
                      )}
                    </button>
                  );
                })}
                {(detail?.lines || []).length === 0 && (
                  <div className="py-12 text-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                    暂无可用播放线路
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
