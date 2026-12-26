import type { Dispatch, MutableRefObject, PointerEvent, RefObject, SetStateAction } from 'react';
import type { VodDetail } from '@/types';
import { formatDuration } from '@/utils/media';
import {
  AUDIO_BOOST_OPTIONS,
  audioBoostLabel,
  PLAYBACK_RATES,
  type ActivePopover,
  type AudioBoostMode,
  type DanmakuMeta,
  type DrawerTab,
} from './playerHelpers';

export interface PlayerControlsProps {
  controlsVisible: boolean;
  pointerInControlsRef: MutableRefObject<boolean>;
  clearIdleTimer: () => void;
  scheduleAutoHide: () => void;
  progressRef: RefObject<HTMLDivElement | null>;
  duration: number;
  effectiveTime: number;
  dragging: boolean;
  draggingRef: MutableRefObject<boolean>;
  hoverPct: number | null;
  setHoverPct: (pct: number | null) => void;
  hoverTime: number;
  clampedPreviewLeft: number;
  previewUnavailable: boolean;
  streamUrl: string;
  previewThumb: string;
  previewLoading: boolean;
  bufferedPct: number;
  playedPct: number;
  handleProgressPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
  handleProgressPointerMove: (e: PointerEvent<HTMLDivElement>) => void;
  handleProgressPointerUp: (e: PointerEvent<HTMLDivElement>) => void;
  playing: boolean;
  togglePlay: () => void;
  totalEpisodes: number;
  hasPrevEp: boolean;
  hasNextEp: boolean;
  lineIdx: number;
  epIdx: number;
  selectEpisode: (lineIdx: number, epIdx: number) => void;
  muted: boolean;
  volume: number;
  volPct: number;
  toggleMute: () => void;
  volSliderHover: boolean;
  setVolSliderHover: (v: boolean) => void;
  volSliderDragging: boolean;
  setVolSliderDragging: (v: boolean) => void;
  applyVolume: (v: number) => void;
  activePopover: ActivePopover;
  setActivePopover: Dispatch<SetStateAction<ActivePopover>>;
  playbackRate: number;
  applyRate: (r: number) => void;
  drawerTab: DrawerTab | null;
  openDrawer: (tab: DrawerTab) => void;
  danmakuOn: boolean;
  danmakuMeta: DanmakuMeta | null;
  netdiskStreams: { originalUrl: string; transcodeUrl?: string } | null;
  streamMode: 'original' | 'transcode';
  switchNetdiskMode: (mode: 'original' | 'transcode') => void;
  canBoostAudio: boolean;
  audioBoost: AudioBoostMode;
  applyAudioBoost: (mode: AudioBoostMode) => void;
  autoPlayNext: boolean;
  toggleAutoPlayNext: () => void;
  currentLine: VodDetail['lines'][number] | null | undefined;
  canExternalPlay: boolean;
  handleExternalPlay: () => Promise<void>;
  setMatchModalOpen: (open: boolean) => void;
  isFullscreen: boolean;
  toggleFullscreen: () => void;
}

export function PlayerControls({
  controlsVisible,
  pointerInControlsRef,
  clearIdleTimer,
  scheduleAutoHide,
  progressRef,
  duration,
  effectiveTime,
  dragging,
  draggingRef,
  hoverPct,
  setHoverPct,
  hoverTime,
  clampedPreviewLeft,
  previewUnavailable,
  streamUrl,
  previewThumb,
  previewLoading,
  bufferedPct,
  playedPct,
  handleProgressPointerDown,
  handleProgressPointerMove,
  handleProgressPointerUp,
  playing,
  togglePlay,
  totalEpisodes,
  hasPrevEp,
  hasNextEp,
  lineIdx,
  epIdx,
  selectEpisode,
  muted,
  volume,
  volPct,
  toggleMute,
  volSliderHover,
  setVolSliderHover,
  volSliderDragging,
  setVolSliderDragging,
  applyVolume,
  activePopover,
  setActivePopover,
  playbackRate,
  applyRate,
  drawerTab,
  openDrawer,
  danmakuOn,
  danmakuMeta,
  netdiskStreams,
  streamMode,
  switchNetdiskMode,
  canBoostAudio,
  audioBoost,
  applyAudioBoost,
  autoPlayNext,
  toggleAutoPlayNext,
  currentLine,
  canExternalPlay,
  handleExternalPlay,
  setMatchModalOpen,
  isFullscreen,
  toggleFullscreen,
}: PlayerControlsProps) {
  return (
    <footer
      className={`player-bottom-bar player-glass-bar ${controlsVisible ? '' : 'is-hidden'}`}
      onMouseEnter={() => {
        pointerInControlsRef.current = true;
        clearIdleTimer();
      }}
      onMouseLeave={() => {
        pointerInControlsRef.current = false;
        scheduleAutoHide();
      }}
    >
      {/* Interactive Progress Bar */}
      <div
        ref={progressRef}
        role="slider"
        aria-label="播放进度"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(effectiveTime)}
        className={`player-progress-wrap ${dragging ? 'is-dragging' : ''}`}
        onPointerDown={handleProgressPointerDown}
        onPointerMove={handleProgressPointerMove}
        onPointerUp={handleProgressPointerUp}
        onPointerLeave={() => {
          if (!draggingRef.current) setHoverPct(null);
        }}
      >
        {hoverPct !== null && (
          <div className="player-progress-preview" style={{ left: `${clampedPreviewLeft}%` }}>
            {!previewUnavailable && Boolean(streamUrl) && duration > 0 && (
              <div className="player-thumb-slot">
                {previewThumb ? (
                  <img src={previewThumb} alt="" className="w-full h-full object-cover" />
                ) : (
                  <div
                    className="w-5 h-5 rounded-full border-2 border-white/15 animate-spin"
                    style={{ borderTopColor: 'var(--accent)' }}
                  />
                )}
                {previewThumb && previewLoading && (
                  <div className="absolute right-1.5 top-1.5 w-3.5 h-3.5 rounded-full border-[1.5px] border-white/25 border-t-white animate-spin" />
                )}
              </div>
            )}
            <span className="px-2 py-0.5 rounded-md bg-black/85 border border-white/15 font-mono text-[11px] text-white">
              {formatDuration(hoverTime)}
            </span>
          </div>
        )}

        <div className="player-progress-track">
          <div className="player-progress-buffered" style={{ width: `${bufferedPct}%` }} />
          <div
            className="player-progress-played"
            style={{
              width: `${playedPct}%`,
              transition: dragging ? 'none' : 'width 100ms linear',
            }}
          />
          <div className="player-progress-thumb" style={{ left: `${playedPct}%` }} />
        </div>
      </div>

      {/* Bottom Controls Row */}
      <div className="flex items-center justify-between gap-2">
        {/* Left: Play/Pause -> Prev/Next -> Volume -> Time */}
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            title={playing ? '暂停 (Space)' : '播放 (Space)'}
            aria-label={playing ? '暂停' : '播放'}
            onClick={togglePlay}
            className="player-hud-icon-btn !bg-white/10 hover:!bg-white/20"
          >
            {playing ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="6" y="5" width="4" height="14" rx="1.2" />
                <rect x="14" y="5" width="4" height="14" rx="1.2" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M7 4.8l12.5 7.2L7 19.2V4.8z" />
              </svg>
            )}
          </button>

          {totalEpisodes > 1 && (
            <>
              <button
                type="button"
                disabled={!hasPrevEp}
                title="上一集"
                aria-label="上一集"
                onClick={() => selectEpisode(lineIdx, epIdx - 1)}
                className="player-hud-icon-btn"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polygon points="19 20 9 12 19 4 19 20" />
                  <line x1="5" y1="19" x2="5" y2="5" />
                </svg>
              </button>
              <button
                type="button"
                disabled={!hasNextEp}
                title="下一集"
                aria-label="下一集"
                onClick={() => selectEpisode(lineIdx, epIdx + 1)}
                className="player-hud-icon-btn"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polygon points="5 4 15 12 5 20 5 4" />
                  <line x1="19" y1="5" x2="19" y2="19" />
                </svg>
              </button>
            </>
          )}

          {/* Volume Control */}
          <div className="flex items-center gap-1 ml-0.5">
            <button
              type="button"
              title={muted ? '取消静音' : '静音'}
              aria-label={muted ? '取消静音' : '静音'}
              onClick={toggleMute}
              className="player-hud-icon-btn"
            >
              {muted || volume === 0 ? (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <line x1="23" y1="9" x2="17" y2="15" />
                  <line x1="17" y1="9" x2="23" y2="15" />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                  <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                  {volume > 0.5 && <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />}
                </svg>
              )}
            </button>
            <div
              className="relative hidden sm:flex items-center py-1"
              onMouseEnter={() => setVolSliderHover(true)}
              onMouseLeave={() => setVolSliderHover(false)}
            >
              {(volSliderHover || volSliderDragging) && (
                <div
                  className="player-vol-tooltip font-mono"
                  style={{ left: `calc(${volPct}% + ${(50 - volPct) * 0.12}px)` }}
                  aria-hidden="true"
                >
                  {volPct}%
                </div>
              )}
              <input
                type="range"
                aria-label="音量"
                min={0}
                max={100}
                step={1}
                value={volPct}
                onPointerDown={() => setVolSliderDragging(true)}
                onChange={(e) => applyVolume(Number(e.target.value) / 100)}
                className="player-vol-slider"
                style={{
                  background: `linear-gradient(to right, var(--accent) ${volPct}%, rgba(255, 255, 255, 0.22) ${volPct}%)`,
                }}
              />
            </div>
          </div>

          <div className="ml-1.5 font-mono text-[12px] text-white/88 tabular-nums whitespace-nowrap">
            <span>{formatDuration(effectiveTime)}</span>
            <span className="mx-1.5 text-white/35">/</span>
            <span className="text-white/55">{formatDuration(duration)}</span>
          </div>
        </div>

        {/* Right: Speed -> Danmaku -> Episodes -> Playback Settings -> Fullscreen */}
        <div className="flex items-center gap-1.5 shrink-0">
          {/* 1. Playback Rate */}
          <div className="relative">
            <button
              type="button"
              aria-expanded={activePopover === 'speed'}
              onClick={() => setActivePopover((cur) => (cur === 'speed' ? null : 'speed'))}
              className={`player-hud-btn min-w-[50px] font-mono ${
                activePopover === 'speed' || playbackRate !== 1 ? 'active' : ''
              }`}
            >
              {playbackRate === 1 ? '倍速' : `${playbackRate}x`}
            </button>
            {activePopover === 'speed' && (
              <div className="absolute right-0 bottom-10 w-28 rounded-2xl player-glass-panel p-1.5 z-50 flex flex-col gap-0.5">
                {PLAYBACK_RATES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => applyRate(r)}
                    className="w-full px-3 py-1.5 rounded-xl text-[12px] font-mono flex items-center justify-between cursor-pointer transition-colors hover:bg-white/10"
                    style={
                      playbackRate === r
                        ? { background: 'var(--accent-soft)', color: '#FFFFFF', fontWeight: 600 }
                        : { color: 'rgba(248, 250, 252, 0.88)' }
                    }
                  >
                    <span>{r.toFixed(r % 1 === 0 ? 1 : 2).replace(/\.00$/, '.0')}x</span>
                    {playbackRate === r && <span>✓</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 2. Danmaku */}
          <button
            type="button"
            onClick={() => openDrawer('danmaku')}
            className={`player-hud-btn ${drawerTab === 'danmaku' || danmakuOn ? 'active' : ''}`}
          >
            <span>弹幕</span>
            {danmakuMeta && (
              <span className="hidden lg:inline text-[11px] font-mono opacity-80">
                {danmakuMeta.count}
              </span>
            )}
          </button>

          {/* 3. Episodes */}
          <button
            type="button"
            onClick={() => openDrawer('episodes')}
            className={`player-hud-btn ${drawerTab === 'episodes' ? 'active' : ''}`}
          >
            <span>选集</span>
            {totalEpisodes > 0 && (
              <span className="hidden lg:inline text-[11px] font-mono opacity-75">
                {epIdx + 1}/{totalEpisodes}
              </span>
            )}
          </button>

          {/* 4. Playback Settings */}
          <div className="relative">
            <button
              type="button"
              title="播放设置"
              aria-label="播放设置"
              aria-expanded={activePopover === 'settings'}
              onClick={() =>
                setActivePopover((cur) => (cur === 'settings' ? null : 'settings'))
              }
              className={`player-hud-icon-btn ${
                activePopover === 'settings' ? '!bg-[var(--accent-soft)] !text-white' : ''
              }`}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>

            {activePopover === 'settings' && (
              <div className="absolute right-0 bottom-10 w-64 rounded-2xl player-glass-panel p-3 z-50 space-y-2">
                {netdiskStreams?.transcodeUrl && (
                  <div className="p-2 rounded-xl bg-white/[0.05] border border-white/10">
                    <div className="text-[11px] text-white/55 mb-1.5">网盘流模式</div>
                    <div className="grid grid-cols-2 gap-1 p-0.5 rounded-full bg-black/35">
                      <button
                        type="button"
                        onClick={() => {
                          setActivePopover(null);
                          if (streamMode !== 'original') switchNetdiskMode('original');
                        }}
                        className="py-1 rounded-full text-[11.5px] font-medium cursor-pointer transition-colors"
                        style={
                          streamMode === 'original'
                            ? { background: 'var(--accent)', color: '#FFFFFF' }
                            : { color: 'rgba(248, 250, 252, 0.72)' }
                        }
                      >
                        原画直连
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActivePopover(null);
                          if (streamMode !== 'transcode') switchNetdiskMode('transcode');
                        }}
                        className="py-1 rounded-full text-[11.5px] font-medium cursor-pointer transition-colors"
                        style={
                          streamMode === 'transcode'
                            ? { background: 'var(--accent)', color: '#FFFFFF' }
                            : { color: 'rgba(248, 250, 252, 0.72)' }
                        }
                      >
                        官方转码
                      </button>
                    </div>
                  </div>
                )}

                <div className="p-2 rounded-xl bg-white/[0.05] border border-white/10">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] text-white/65">音量增强</span>
                    <span className="text-[11px] font-mono" style={{ color: canBoostAudio ? 'var(--accent-text)' : 'rgba(248, 250, 252, 0.4)' }}>
                      {canBoostAudio ? audioBoostLabel(audioBoost) : '当前流不支持'}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {AUDIO_BOOST_OPTIONS.map((opt) => {
                      const active = audioBoost === opt.value;
                      return (
                        <button
                          key={String(opt.value)}
                          type="button"
                          disabled={!canBoostAudio}
                          onClick={() => applyAudioBoost(opt.value)}
                          className="py-1 rounded-lg text-[11.5px] font-medium cursor-pointer transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                          style={
                            active
                              ? { background: 'var(--accent)', color: '#FFFFFF' }
                              : { background: 'rgba(0, 0, 0, 0.28)', color: 'rgba(248, 250, 252, 0.78)' }
                          }
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between px-2 py-1.5 rounded-xl bg-white/[0.04]">
                  <span className="text-[12.5px] text-white/90">播完自动连播</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoPlayNext}
                    onClick={toggleAutoPlayNext}
                    className="apple-switch"
                  >
                    <span className="knob" />
                  </button>
                </div>

                <div className="h-[1px] bg-white/10 my-1" />

                <button
                  type="button"
                  onClick={() => openDrawer('lines')}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[12.5px] text-white/90 hover:bg-white/10 cursor-pointer transition-colors"
                >
                  <span>切换播放线路</span>
                  <span className="text-[11px] text-white/45 truncate max-w-[100px]">
                    {currentLine?.name || '线路列表'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={!canExternalPlay}
                  onClick={() => {
                    setActivePopover(null);
                    void handleExternalPlay();
                  }}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[12.5px] text-white/90 hover:bg-white/10 disabled:opacity-40 cursor-pointer transition-colors"
                >
                  <span>外部播放器打开</span>
                  <span className="text-[11px] text-white/45">PotPlayer / mpv</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActivePopover(null);
                    setMatchModalOpen(true);
                  }}
                  className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-[12.5px] text-white/90 hover:bg-white/10 cursor-pointer transition-colors"
                >
                  <span>手动匹配弹幕</span>
                  <span className="text-[11px] text-white/45">跨平台检索</span>
                </button>
              </div>
            )}
          </div>

          {/* 5. Fullscreen */}
          <button
            type="button"
            title={isFullscreen ? '退出全屏 (Esc)' : '全屏 (双击画面)'}
            aria-label={isFullscreen ? '退出全屏' : '全屏'}
            onClick={toggleFullscreen}
            className="player-hud-icon-btn"
          >
            {isFullscreen ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 3v3a2 2 0 0 1-2 2H3" />
                <path d="M21 8h-3a2 2 0 0 1-2-2V3" />
                <path d="M3 16h3a2 2 0 0 1 2 2v3" />
                <path d="M16 21v-3a2 2 0 0 1 2-2h3" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 3H5a2 2 0 0 0-2 2v3" />
                <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
                <path d="M3 16v3a2 2 0 0 0 2 2h3" />
                <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
              </svg>
            )}
          </button>
        </div>
      </div>
    </footer>
  );
}
