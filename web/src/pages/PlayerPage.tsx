import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Artplayer from 'artplayer';
import artplayerPluginDanmuku from 'artplayer-plugin-danmuku';
import Hls from 'hls.js';
import { api, isTauriRuntime } from '@/api/tauri';
import { DanmakuMatchModal } from '@/components/DanmakuMatchModal';
import { PosterImage } from '@/components/PosterImage';
import { useAppStore } from '@/store/appStore';
import type { DanmakuItem, DanmakuLoadResult, Episode, VodDetail } from '@/types';
import { buildEpisodeGroups, formatDuration } from '@/utils/media';

interface DanmakuMeta {
  source: string;
  title?: string;
  episodeTitle?: string;
  animeId?: string;
  episodeId?: string;
  count: number;
}

type DrawerTab = 'episodes' | 'danmaku' | 'lines';
type ActivePopover = 'settings' | 'speed' | null;
type AudioBoostMode = 'auto' | 1 | 2 | 4 | 6 | 8;

const AUDIO_BOOST_STORAGE_KEY = 'tvbox_audio_boost';
const AUDIO_BOOST_OPTIONS: Array<{ value: AudioBoostMode; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 1, label: '关闭' },
  { value: 2, label: '2×' },
  { value: 4, label: '4×' },
  { value: 6, label: '6×' },
  { value: 8, label: '8×' },
];

function readSavedAudioBoost(): AudioBoostMode {
  try {
    const raw = localStorage.getItem(AUDIO_BOOST_STORAGE_KEY);
    if (!raw || raw === 'auto') return 'auto';
    const n = Number(raw);
    return n === 1 || n === 2 || n === 4 || n === 6 || n === 8 ? n : 'auto';
  } catch {
    return 'auto';
  }
}

function audioBoostLabel(mode: AudioBoostMode): string {
  if (mode === 'auto') return '自动';
  if (mode === 1) return '关闭';
  if (mode === 4) return '电影 4×';
  return `${mode}×`;
}

interface SeasonBucket {
  id: string;
  label: string;
  items: Array<{ ep: Episode; origIndex: number }>;
}

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
const IDLE_HIDE_MS = 3000;
const SEEK_STEP_SEC = 5;
const VOL_STEP = 0.05;
const LONG_PRESS_MS = 300;
const TEMP_BOOST_RATE = 3;
const SEASON_RE = /(第[一二三四五六七八九十\d]+季|S0?\d+)/i;

function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 KB/s';
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return '0 KB/s';
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}

function buildSeasonBuckets(episodes: Episode[]): SeasonBucket[] {
  if (episodes.length === 0) return [];
  const map = new Map<string, Array<{ ep: Episode; origIndex: number }>>();
  let matchedSeasons = 0;

  episodes.forEach((ep, origIndex) => {
    const m = ep.name.match(SEASON_RE);
    const key = m ? m[1].toUpperCase() : '第 1 季';
    if (m) matchedSeasons += 1;
    const list = map.get(key);
    if (list) list.push({ ep, origIndex });
    else map.set(key, [{ ep, origIndex }]);
  });

  if (matchedSeasons > 0 && map.size >= 2) {
    return Array.from(map.entries()).map(([label, items], idx) => ({
      id: `season-${idx}`,
      label,
      items,
    }));
  }

  return [
    {
      id: 'season-0',
      label: '第 1 季',
      items: episodes.map((ep, origIndex) => ({ ep, origIndex })),
    },
  ];
}

export interface PlayerPageProps {
  siteKey: string;
  vodId: string;
  lineIndex: number;
  epIndex: number;
  initialDetail?: VodDetail;
  visible: boolean;
}

export function PlayerPage({
  siteKey: decodedSiteKey,
  vodId: decodedVodId,
  lineIndex: propLineIdx,
  epIndex: propEpIdx,
  initialDetail,
  visible,
}: PlayerPageProps) {
  const navigate = useNavigate();
  const { settings, library, commandPaletteOpen, updateSettings, refreshLibrary, setPlayerHeader, showToast } = useAppStore();

  // Playback target & catalog state
  const [detail, setDetail] = useState<VodDetail | null>(initialDetail ?? null);
  const [lineIdx, setLineIdx] = useState(propLineIdx);
  const [epIdx, setEpIdx] = useState(propEpIdx);
  const [reversed, setReversed] = useState(false);
  const [seasonIdx, setSeasonIdx] = useState(0);
  const [groupIdx, setGroupIdx] = useState(0);

  // Stream resolution & playback state
  const [resolving, setResolving] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [streamUrl, setStreamUrl] = useState<string>('');
  const [netdiskStreams, setNetdiskStreams] = useState<{
    originalUrl: string;
    transcodeUrl?: string;
  } | null>(null);
  const [streamMode, setStreamMode] = useState<'original' | 'transcode'>('original');
  const [speedText, setSpeedText] = useState<string>('');
  const [resolveNonce, setResolveNonce] = useState(0);

  // Custom player HUD state
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [audioBoost, setAudioBoost] = useState<AudioBoostMode>(() => readSavedAudioBoost());
  const [volSliderHover, setVolSliderHover] = useState(false);
  const [volSliderDragging, setVolSliderDragging] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [resolution, setResolution] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  // Progress bar scrub & hover state
  const [dragging, setDragging] = useState(false);
  const [dragTime, setDragTime] = useState(0);
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [previewThumb, setPreviewThumb] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewUnavailable, setPreviewUnavailable] = useState(false);

  // Overlay visibility, drawer, popovers & OSD
  const [controlsVisible, setControlsVisible] = useState(true);
  const [drawerTab, setDrawerTab] = useState<DrawerTab | null>(null);
  const [activePopover, setActivePopover] = useState<ActivePopover>(null);
  const [osd, setOsd] = useState<{ text: string; visible: boolean } | null>(null);
  const [tempBoostActive, setTempBoostActive] = useState(false);

  // Danmaku state
  const [danmakuOn, setDanmakuOn] = useState(settings.danmaku.enabled);
  const [danmakuMeta, setDanmakuMeta] = useState<DanmakuMeta | null>(null);
  const [matchModalOpen, setMatchModalOpen] = useState(false);

  // Refs
  const stageRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const drawerBodyRef = useRef<HTMLDivElement>(null);
  const activeEpBtnRef = useRef<HTMLButtonElement>(null);
  const artRef = useRef<Artplayer | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const allDanmakuRef = useRef<DanmakuItem[]>([]);
  const lockedAnimeRef = useRef<{ animeId?: string; source?: string }>({});
  const wasPlayingBeforeHideRef = useRef(false);
  const autoFallbackUsedRef = useRef(false);
  const switchResumeSecRef = useRef<number | null>(null);
  const netdiskStreamsRef = useRef<{ originalUrl: string; transcodeUrl?: string } | null>(null);
  const streamModeRef = useRef<'original' | 'transcode'>('original');
  const idleTimerRef = useRef<number | null>(null);
  const pointerInControlsRef = useRef(false);
  const clickTimerRef = useRef<number | null>(null);
  const osdTimerRef = useRef<number | null>(null);
  const osdUnmountTimerRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const dragTimeRef = useRef(0);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewHlsRef = useRef<Hls | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const thumbCacheRef = useRef<Map<number, string>>(new Map());
  const previewTimerRef = useRef<number | null>(null);
  const previewTargetBucketRef = useRef<number | null>(null);
  const previewHlsReadyRef = useRef(false);
  const currentTimeRef = useRef(0);
  const volumeRef = useRef(1);
  const mutedRef = useRef(false);
  const audioBoostRef = useRef<AudioBoostMode>(audioBoost);
  const audioBoostApplyRef = useRef<((mode: AudioBoostMode) => void) | null>(null);
  const wheelAccumRef = useRef(0);
  const wheelResetTimerRef = useRef<number | null>(null);
  const playbackRateRef = useRef(1);
  const resolvingRef = useRef(false);
  const playErrorRef = useRef<string | null>(null);
  const rightHoldTimerRef = useRef<number | null>(null);
  const rightPressedRef = useRef(false);
  const tempBoostRef = useRef<{ active: boolean; prevRate: number; wasPaused: boolean }>({
    active: false,
    prevRate: 1,
    wasPaused: false,
  });

  netdiskStreamsRef.current = netdiskStreams;
  streamModeRef.current = streamMode;
  draggingRef.current = dragging;
  dragTimeRef.current = dragTime;
  currentTimeRef.current = currentTime;
  volumeRef.current = volume;
  mutedRef.current = muted;
  audioBoostRef.current = audioBoost;
  playbackRateRef.current = playbackRate;
  resolvingRef.current = resolving;
  playErrorRef.current = playError;

  const showOsd = useCallback((text: string) => {
    if (osdUnmountTimerRef.current !== null) {
      window.clearTimeout(osdUnmountTimerRef.current);
      osdUnmountTimerRef.current = null;
    }
    if (osdTimerRef.current !== null) {
      window.clearTimeout(osdTimerRef.current);
      osdTimerRef.current = null;
    }
    setOsd({ text, visible: true });
    osdTimerRef.current = window.setTimeout(() => {
      osdTimerRef.current = null;
      setOsd((prev) => (prev ? { ...prev, visible: false } : null));
      osdUnmountTimerRef.current = window.setTimeout(() => {
        osdUnmountTimerRef.current = null;
        setOsd(null);
      }, 180);
    }, 900);
  }, []);

  useEffect(() => {
    return () => {
      if (osdTimerRef.current !== null) window.clearTimeout(osdTimerRef.current);
      if (osdUnmountTimerRef.current !== null) window.clearTimeout(osdUnmountTimerRef.current);
    };
  }, []);

  // Auto-hide controls lock condition
  const keepControlsLocked =
    drawerTab !== null ||
    activePopover !== null ||
    matchModalOpen ||
    dragging ||
    volSliderDragging ||
    !playing ||
    resolving ||
    Boolean(playError);

  const keepControlsLockedRef = useRef(keepControlsLocked);
  keepControlsLockedRef.current = keepControlsLocked;

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const scheduleAutoHide = useCallback(() => {
    clearIdleTimer();
    if (pointerInControlsRef.current || keepControlsLockedRef.current) return;
    idleTimerRef.current = window.setTimeout(() => {
      if (!pointerInControlsRef.current && !keepControlsLockedRef.current) {
        setControlsVisible(false);
      }
    }, IDLE_HIDE_MS);
  }, [clearIdleTimer]);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    scheduleAutoHide();
  }, [scheduleAutoHide]);

  useEffect(() => {
    if (keepControlsLocked) {
      clearIdleTimer();
      setControlsVisible(true);
    } else if (controlsVisible) {
      scheduleAutoHide();
    }
  }, [keepControlsLocked, controlsVisible, clearIdleTimer, scheduleAutoHide]);

  useEffect(() => () => clearIdleTimer(), [clearIdleTimer]);

  // Sync props when route changes
  useEffect(() => {
    setLineIdx(propLineIdx);
    setEpIdx(propEpIdx);
  }, [propLineIdx, propEpIdx]);

  useEffect(() => {
    setDetail(initialDetail ?? null);
    lockedAnimeRef.current = {};
    setSeasonIdx(0);
    setGroupIdx(0);
  }, [decodedSiteKey, decodedVodId, initialDetail]);

  // Toggle player-mode body class & keep-alive pause/resume
  useEffect(() => {
    document.body.classList.toggle('player-mode', visible);
    const art = artRef.current;
    if (!visible) {
      setPlayerHeader(null);
      if (art && art.playing) {
        wasPlayingBeforeHideRef.current = true;
        art.pause();
      } else {
        wasPlayingBeforeHideRef.current = false;
      }
    } else if (art && wasPlayingBeforeHideRef.current) {
      wasPlayingBeforeHideRef.current = false;
      void art.play().catch(() => {});
    }
    return () => {
      document.body.classList.remove('player-mode');
    };
  }, [visible, setPlayerHeader]);

  // Track native fullscreen changes
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      revealControls();
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [revealControls]);

  // Live-update danmaku style when settings change
  useEffect(() => {
    const art = artRef.current;
    const dmPlugin = (art?.plugins as Record<string, unknown> | undefined)?.artplayerPluginDanmuku as
      | { config: (opt: Record<string, unknown>) => void }
      | undefined;
    if (!dmPlugin) return;
    dmPlugin.config({
      speed: Math.max(3, Math.min(12, settings.danmaku.speed || 7)),
      opacity: settings.danmaku.opacity ?? 0.8,
      fontSize: settings.danmaku.fontSize || 22,
      margin: [12, `${Math.max(10, 100 - (settings.danmaku.area || 50))}%`],
      antiOverlap: settings.danmaku.antiOverlap !== false,
    });
  }, [
    settings.danmaku.speed,
    settings.danmaku.opacity,
    settings.danmaku.fontSize,
    settings.danmaku.area,
    settings.danmaku.antiOverlap,
  ]);

  // Fetch detail if not passed via route state
  useEffect(() => {
    if (detail || !isTauriRuntime()) return;
    let cancelled = false;
    api
      .detailGet(decodedSiteKey, decodedVodId)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((err) => {
        if (!cancelled) setPlayError(`获取影片信息失败：${String(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [detail, decodedSiteKey, decodedVodId]);

  const currentLine = detail?.lines[lineIdx] || null;
  const currentEp = currentLine?.episodes[epIdx] || null;

  // Keep global TopNav header synced
  useEffect(() => {
    if (visible && detail && currentEp) {
      setPlayerHeader({
        title: `${detail.vod_name} · ${currentEp.name}`,
        lineName: currentLine?.name || '',
      });
    }
  }, [visible, detail, currentLine, currentEp, setPlayerHeader]);

  // Season & episode grouping
  const seasonBuckets = useMemo(
    () => buildSeasonBuckets(currentLine?.episodes || []),
    [currentLine],
  );
  const safeSeasonIdx = Math.min(seasonIdx, Math.max(0, seasonBuckets.length - 1));
  const activeSeasonItems = seasonBuckets[safeSeasonIdx]?.items || [];

  const groups = useMemo(() => {
    const rawGroups = buildEpisodeGroups(
      activeSeasonItems.map((x) => x.ep),
      reversed,
      40,
    );
    return rawGroups.map((g) => ({
      label: g.label,
      items: g.items.map((it) => activeSeasonItems[it.origIndex]).filter(Boolean),
    }));
  }, [activeSeasonItems, reversed]);

  const safeGroupIdx = Math.min(groupIdx, Math.max(0, groups.length - 1));
  const visibleEpisodes = groups[safeGroupIdx]?.items || [];
  const totalEpisodes = currentLine?.episodes.length || 0;
  const hasPrevEp = epIdx > 0;
  const hasNextEp = epIdx + 1 < totalEpisodes;
  const hasLongEpNames = useMemo(
    () => (currentLine?.episodes || []).some((ep) => ep.name.trim().length > 8),
    [currentLine],
  );

  const currentHistoryItem = useMemo(() => {
    for (const group of library.history || []) {
      const hit = group.items.find(
        (h) => h.siteKey === decodedSiteKey && h.vodId === decodedVodId && h.lineIndex === lineIdx,
      );
      if (hit) return hit;
    }
    return null;
  }, [library.history, decodedSiteKey, decodedVodId, lineIdx]);

  // Keep active episode's season & 40-ep group synced
  useEffect(() => {
    const sIdx = seasonBuckets.findIndex((s) => s.items.some((it) => it.origIndex === epIdx));
    if (sIdx >= 0 && sIdx !== seasonIdx) setSeasonIdx(sIdx);
  }, [epIdx, lineIdx, seasonBuckets]);

  useEffect(() => {
    const gIdx = groups.findIndex((g) => g.items.some((it) => it.origIndex === epIdx));
    if (gIdx >= 0) setGroupIdx(gIdx);
  }, [epIdx, lineIdx, reversed, groups]);

  // Scroll only inside the drawer body (never use scrollIntoView, which scrolls .player-stage horizontally mid-slide)
  useEffect(() => {
    if (!visible || drawerTab !== 'episodes') return;
    const raf = window.requestAnimationFrame(() => {
      const container = drawerBodyRef.current;
      const btn = activeEpBtnRef.current;
      if (!container || !btn) return;
      const cRect = container.getBoundingClientRect();
      const bRect = btn.getBoundingClientRect();
      if (bRect.top < cRect.top + 8 || bRect.bottom > cRect.bottom - 8) {
        const targetTop =
          container.scrollTop + (bRect.top - cRect.top) - (cRect.height - bRect.height) / 2;
        container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [epIdx, lineIdx, safeGroupIdx, visible, drawerTab]);

  // URL synced episode/line switcher
  const selectEpisode = useCallback(
    (nextLine: number, nextEp: number, toastLabel?: string) => {
      setLineIdx(nextLine);
      setEpIdx(nextEp);
      if (toastLabel) showToast(toastLabel);
      navigate(
        `/player/${encodeURIComponent(decodedSiteKey)}/${encodeURIComponent(decodedVodId)}?line=${nextLine}&ep=${nextEp}`,
        { replace: true },
      );
    },
    [navigate, decodedSiteKey, decodedVodId, showToast],
  );

  // Resolve stream URL (preserved business logic)
  useEffect(() => {
    if (!detail || !currentEp || !isTauriRuntime()) return;
    let cancelled = false;
    setResolving(true);
    setPlayError(null);
    setStreamUrl('');
    setSpeedText('');
    setNetdiskStreams(null);
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    setResolution({ width: 0, height: 0 });
    autoFallbackUsedRef.current = false;
    switchResumeSecRef.current = null;

    const run = async () => {
      try {
        if (currentEp.url.startsWith('netdisk://')) {
          const res = await api.netdiskResolvePlay(currentEp.url);
          if (cancelled) return;
          const streams = {
            originalUrl: res.url,
            transcodeUrl: res.transcodeUrl && res.transcodeUrl !== res.url ? res.transcodeUrl : undefined,
          };
          setNetdiskStreams(streams);
          const preferTrans = Boolean(settings.netdisk.preferTranscodeEmbedded && streams.transcodeUrl);
          const mode: 'original' | 'transcode' = preferTrans ? 'transcode' : 'original';
          setStreamMode(mode);
          setStreamUrl(mode === 'transcode' ? streams.transcodeUrl! : streams.originalUrl);
        } else {
          const parsed = await api.parseResolve(currentEp.url, detail.siteKey, currentLine?.name);
          if (cancelled) return;
          if (!parsed.ok || !parsed.url) {
            setPlayError(parsed.message || '未能解析出可播放地址');
            return;
          }
          setStreamUrl(parsed.url);
        }
      } catch (err) {
        if (!cancelled) setPlayError(String(err));
      } finally {
        if (!cancelled) setResolving(false);
      }
    };
    void run();

    return () => {
      cancelled = true;
    };
  }, [detail, currentLine, currentEp, resolveNonce]);

  // Poll local proxy /stats/{token} for real-time transfer rate (Netdisk /stream/ streams)
  useEffect(() => {
    setSpeedText('');
    const m = streamUrl.match(/^(http:\/\/127\.0\.0\.1:\d+)\/stream\/([a-f0-9]+)\//i);
    if (!m) return;
    const statsUrl = `${m[1]}/stats/${m[2]}`;
    let active = true;
    let prevBytes: number | null = null;
    let prevTime = performance.now();

    const poll = async () => {
      try {
        const res = await fetch(statsUrl, { cache: 'no-store' });
        if (!active || !res.ok) return;
        const data = (await res.json()) as { bytes?: number };
        const now = performance.now();
        const bytes = Number(data.bytes || 0);
        if (prevBytes === null) {
          prevBytes = bytes;
          prevTime = now;
          setSpeedText('0 KB/s');
          return;
        }
        const dt = Math.max(0.2, (now - prevTime) / 1000);
        const delta = Math.max(0, bytes - prevBytes);
        prevBytes = bytes;
        prevTime = now;
        setSpeedText(formatSpeed(delta / dt));
      } catch {
        // ignore transient polling error
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), 1000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [streamUrl]);

  // Tear down off-screen thumbnail preview engine whenever stream changes or unmounts
  const destroyPreviewEngine = useCallback(() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (previewHlsRef.current) {
      previewHlsRef.current.destroy();
      previewHlsRef.current = null;
    }
    if (previewVideoRef.current) {
      previewVideoRef.current.onseeked = null;
      previewVideoRef.current.onloadedmetadata = null;
      previewVideoRef.current.onerror = null;
      previewVideoRef.current.pause();
      previewVideoRef.current.removeAttribute('src');
      previewVideoRef.current.load();
      previewVideoRef.current = null;
    }
    previewHlsReadyRef.current = false;
    previewTargetBucketRef.current = null;
    thumbCacheRef.current.clear();
    setPreviewThumb('');
    setPreviewLoading(false);
    setPreviewUnavailable(false);
  }, []);

  useEffect(() => {
    destroyPreviewEngine();
    return () => destroyPreviewEngine();
  }, [streamUrl, destroyPreviewEngine]);

  const requestThumbnail = useCallback(
    (targetSec: number) => {
      if (!streamUrl || duration <= 0 || previewUnavailable) return;
      const bucket = Math.max(0, Math.min(Math.floor(duration), Math.floor(targetSec / 2) * 2));
      const cached = thumbCacheRef.current.get(bucket);
      if (cached) {
        if (previewTimerRef.current !== null) {
          window.clearTimeout(previewTimerRef.current);
          previewTimerRef.current = null;
        }
        setPreviewThumb(cached);
        setPreviewLoading(false);
        return;
      }

      previewTargetBucketRef.current = bucket;
      setPreviewLoading(true);

      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
      }

      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = null;
        const target = previewTargetBucketRef.current;
        if (target === null) return;

        if (!previewCanvasRef.current) {
          const canvas = document.createElement('canvas');
          canvas.width = 160;
          canvas.height = 90;
          previewCanvasRef.current = canvas;
        }

        const isHlsStream = /\.m3u8(\?|$)|\/hls\//i.test(streamUrl);

        if (!previewVideoRef.current) {
          const video = document.createElement('video');
          video.muted = true;
          video.playsInline = true;
          video.preload = 'auto';
          video.crossOrigin = 'anonymous';

          video.onseeked = () => {
            const canvas = previewCanvasRef.current;
            if (!canvas || video.readyState < 2 || video.videoWidth === 0) return;
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            try {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
              const actualKey = Math.max(0, Math.floor(video.currentTime / 2) * 2);
              if (thumbCacheRef.current.size >= 50) {
                const oldest = thumbCacheRef.current.keys().next().value;
                if (oldest !== undefined) thumbCacheRef.current.delete(oldest);
              }
              thumbCacheRef.current.set(actualKey, dataUrl);
              setPreviewThumb(dataUrl);
              setPreviewLoading(false);
            } catch {
              setPreviewUnavailable(true);
              setPreviewLoading(false);
            }
          };

          video.onerror = () => {
            setPreviewUnavailable(true);
            setPreviewLoading(false);
          };

          previewVideoRef.current = video;

          if (isHlsStream && Hls.isSupported()) {
            const previewHls = new Hls({
              autoStartLoad: false,
              maxBufferLength: 2,
              maxMaxBufferLength: 4,
              startLevel: 0,
              enableWorker: true,
            });
            previewHls.on(Hls.Events.MANIFEST_PARSED, () => {
              previewHlsReadyRef.current = true;
              const pending = previewTargetBucketRef.current;
              if (pending !== null) {
                previewHls.startLoad(pending);
                video.currentTime = pending;
              }
            });
            previewHls.on(Hls.Events.ERROR, (_ev, data) => {
              if (data.fatal) {
                setPreviewUnavailable(true);
                setPreviewLoading(false);
              }
            });
            previewHls.loadSource(streamUrl);
            previewHls.attachMedia(video);
            previewHlsRef.current = previewHls;
          } else {
            video.onloadedmetadata = () => {
              const pending = previewTargetBucketRef.current;
              if (pending !== null) {
                video.currentTime = pending;
              }
            };
            video.src = streamUrl;
            video.load();
          }
          return;
        }

        const video = previewVideoRef.current;
        if (isHlsStream && previewHlsRef.current) {
          if (previewHlsReadyRef.current) {
            previewHlsRef.current.startLoad(target);
            video.currentTime = target;
          }
        } else if (video.readyState >= 1) {
          video.currentTime = target;
        }
      }, 120);
    },
    [streamUrl, duration, previewUnavailable],
  );

  const switchNetdiskMode = useCallback(
    (nextMode: 'original' | 'transcode', reason?: string) => {
      const streams = netdiskStreamsRef.current;
      if (!streams) return;
      const targetUrl = nextMode === 'transcode' ? streams.transcodeUrl : streams.originalUrl;
      if (!targetUrl) return;
      const curPos = artRef.current?.currentTime || 0;
      if (curPos > 2) switchResumeSecRef.current = curPos;
      setPlayError(null);
      setStreamMode(nextMode);
      setStreamUrl(targetUrl);
      const modeName = nextMode === 'transcode' ? '官方转码流' : '原画直连';
      showToast(reason ? `${reason}，已切换至${modeName}` : `已切换至${modeName}`);
      showOsd(modeName);
    },
    [showToast, showOsd],
  );

  // Apply danmaku to ArtPlayer plugin
  const applyDanmakuToPlayer = useCallback(
    (items: DanmakuItem[]) => {
      allDanmakuRef.current = items;
      const art = artRef.current;
      if (!art) return;
      const dmPlugin = (art.plugins as Record<string, unknown>).artplayerPluginDanmuku as
        | { config: (opt: Record<string, unknown>) => void; load: () => void; show: () => void; hide: () => void }
        | undefined;
      if (!dmPlugin) return;
      const step = items.length > 4000 ? Math.ceil(items.length / 4000) : 1;
      const formatted = [];
      for (let i = 0; i < items.length; i += step) {
        const d = items[i];
        formatted.push({
          text: d.text,
          time: d.time,
          mode: d.mode === 1 ? 1 : 0,
          color: d.color || '#FFFFFF',
        });
      }
      dmPlugin.config({ danmuku: formatted });
      dmPlugin.load();
      if (danmakuOn) dmPlugin.show();
      else dmPlugin.hide();
    },
    [danmakuOn],
  );

  // Auto-match danmaku on episode change
  useEffect(() => {
    if (!detail || !currentEp || !settings.danmaku.enabled || !isTauriRuntime()) return;
    let cancelled = false;
    api
      .danmakuMatch({
        title: detail.vod_name,
        epName: currentEp.name,
        epIndex: epIdx + 1,
        animeId: lockedAnimeRef.current.animeId,
      })
      .then((res) => {
        if (cancelled) return;
        if (res.ok && res.items.length > 0) {
          lockedAnimeRef.current = { animeId: res.animeId, source: res.source };
          setDanmakuMeta({
            source: res.source,
            title: res.title,
            episodeTitle: res.episodeTitle,
            animeId: res.animeId,
            episodeId: res.episodeId,
            count: res.items.length,
          });
          applyDanmakuToPlayer(res.items);
        } else {
          setDanmakuMeta(null);
          applyDanmakuToPlayer([]);
        }
      })
      .catch(() => {
        if (!cancelled) setDanmakuMeta(null);
      });
    return () => {
      cancelled = true;
    };
  }, [detail, currentEp, epIdx, settings.danmaku.enabled, applyDanmakuToPlayer]);

  // Mount ArtPlayer engine (headless controls — custom HUD drives everything)
  useEffect(() => {
    if (!containerRef.current || !streamUrl || !detail || !currentEp) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (artRef.current) {
      artRef.current.destroy(false);
      artRef.current = null;
    }

    const saved =
      (library.history || [])
        .flatMap((g) => g.items)
        .find(
          (h) =>
            h.siteKey === detail.siteKey &&
            h.vodId === detail.vod_id &&
            h.lineIndex === lineIdx &&
            h.epIndex === epIdx,
        ) || null;

    let mountedAlive = true;
    let noFrameTimer: number | null = null;
    let hlsIdleTimer: number | null = null;
    let boostCleanup: (() => void) | null = null;

    const tryAutoFallback = (reason: string): boolean => {
      if (!mountedAlive || autoFallbackUsedRef.current) return false;
      const streams = netdiskStreamsRef.current;
      if (!streams || !streams.transcodeUrl) return false;
      const nextMode: 'original' | 'transcode' =
        streamModeRef.current === 'original' ? 'transcode' : 'original';
      autoFallbackUsedRef.current = true;
      switchNetdiskMode(nextMode, reason);
      return true;
    };

    const isHls = /\.m3u8(\?|$)|\/hls\//i.test(streamUrl);
    const isProxyStream =
      /^(http:\/\/127\.0\.0\.1:\d+)\/stream\/([a-f0-9]{16,64})(?:\/|$)/i.test(streamUrl);
    const art = new Artplayer({
      container: containerRef.current,
      url: streamUrl,
      type: isHls ? 'm3u8' : '',
      autoplay: true,
      hotkey: false,
      pip: false,
      autoSize: false,
      autoMini: false,
      setting: false,
      playbackRate: false,
      aspectRatio: false,
      fullscreen: false,
      fullscreenWeb: false,
      miniProgressBar: false,
      backdrop: false,
      mutex: true,
      theme: 'var(--accent)',
      lang: 'zh-cn',
      // Required so Web Audio createMediaElementSource isn't silenced on cross-origin 127.0.0.1 proxy streams
      moreVideoAttr: isProxyStream ? { crossOrigin: 'anonymous' } : {},
      customType: {
        m3u8(video: HTMLMediaElement, url: string) {
          if (Hls.isSupported()) {
            if (hlsRef.current) hlsRef.current.destroy();
            const hls = new Hls({ maxBufferLength: 30, enableWorker: true });
            let networkRetries = 0;
            let lastFragAt = 0;
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              if (mountedAlive) setSpeedText('0 KB/s');
            });
            hls.on(Hls.Events.FRAG_LOADED, (_ev, data) => {
              if (!mountedAlive) return;
              const stats = data.frag?.stats;
              const loaded = stats?.loaded || stats?.total || 0;
              const tStart = stats?.loading?.first || stats?.loading?.start || 0;
              const tEnd = stats?.loading?.end || 0;
              const durSec = Math.max(0.02, (tEnd - tStart) / 1000);
              const bps = loaded > 0 ? loaded / durSec : (hls.bandwidthEstimate || 0) / 8;
              lastFragAt = Date.now();
              setSpeedText(formatSpeed(bps));
            });
            if (hlsIdleTimer) window.clearInterval(hlsIdleTimer);
            hlsIdleTimer = window.setInterval(() => {
              if (mountedAlive && lastFragAt > 0 && Date.now() - lastFragAt > 4000) {
                setSpeedText('0 KB/s');
              }
            }, 1500);
            hls.on(Hls.Events.ERROR, (_ev, data) => {
              if (!mountedAlive || !data.fatal) return;
              if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 1) {
                networkRetries += 1;
                hls.startLoad();
                return;
              }
              if (!tryAutoFallback('HLS 流加载失败')) {
                setPlayError(`视频流加载失败（${data.details || '网络或格式异常'}），可尝试切换线路或外部播放`);
              }
            });
            hls.loadSource(url);
            hls.attachMedia(video);
            hlsRef.current = hls;
          } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            video.src = url;
          }
        },
      },
      plugins: [
        artplayerPluginDanmuku({
          danmuku: [],
          speed: Math.max(3, Math.min(12, settings.danmaku.speed || 7)),
          opacity: settings.danmaku.opacity ?? 0.8,
          fontSize: settings.danmaku.fontSize || 22,
          margin: [12, `${Math.max(10, 100 - (settings.danmaku.area || 50))}%`],
          antiOverlap: settings.danmaku.antiOverlap !== false,
          synchronousPlayback: true,
        }),
      ],
    });

    artRef.current = art;

    const syncVideoState = () => {
      if (!mountedAlive || !art.video) return;
      const v = art.video;
      if (!draggingRef.current) {
        setCurrentTime(Number.isFinite(v.currentTime) ? v.currentTime : 0);
      }
      setDuration(Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0);
      setPlaying(!v.paused && !v.ended);
      setVolume(v.volume);
      setMuted(v.muted);
      if (!tempBoostRef.current.active) {
        setPlaybackRate(v.playbackRate || 1);
      }

      let bufEnd = 0;
      const cur = v.currentTime || 0;
      for (let i = 0; i < v.buffered.length; i += 1) {
        const start = v.buffered.start(i);
        const end = v.buffered.end(i);
        if (cur >= start - 1 && end > bufEnd) bufEnd = end;
      }
      if (bufEnd === 0 && v.buffered.length > 0) {
        bufEnd = v.buffered.end(v.buffered.length - 1);
      }
      setBufferedEnd(bufEnd);

      if (v.videoWidth > 0 && v.videoHeight > 0) {
        setResolution((prev) =>
          prev.width === v.videoWidth && prev.height === v.videoHeight
            ? prev
            : { width: v.videoWidth, height: v.videoHeight },
        );
      }
    };

    art.on('ready', () => {
      art.volume = volume;
      art.muted = muted;
      art.playbackRate = playbackRate;
      const resumeAt = switchResumeSecRef.current;
      if (resumeAt !== null && resumeAt > 2) {
        switchResumeSecRef.current = null;
        art.seek = resumeAt;
      } else if (saved && saved.position > 5 && (!saved.duration || saved.position < saved.duration - 15)) {
        art.seek = saved.position;
        showToast('已恢复上次进度');
      }
      if (allDanmakuRef.current.length > 0) {
        applyDanmakuToPlayer(allDanmakuRef.current);
      }
      syncVideoState();
    });

    art.on('video:loadedmetadata', syncVideoState);
    art.on('video:timeupdate', syncVideoState);
    art.on('video:progress', syncVideoState);
    art.on('video:play', syncVideoState);
    art.on('video:pause', syncVideoState);
    art.on('video:volumechange', syncVideoState);
    art.on('video:ratechange', syncVideoState);

    art.on('video:playing', () => {
      if (!mountedAlive) return;
      setPlayError(null);
      syncVideoState();
      if (noFrameTimer) window.clearTimeout(noFrameTimer);
      if (streamModeRef.current === 'original' && netdiskStreamsRef.current?.transcodeUrl) {
        noFrameTimer = window.setTimeout(() => {
          if (!mountedAlive || artRef.current !== art) return;
          if (art.video && art.video.readyState >= 2 && art.video.videoWidth === 0) {
            tryAutoFallback('原画编码暂不支持内嵌解码');
          }
        }, 1200);
      }
    });

    art.on('video:error', () => {
      if (!mountedAlive || artRef.current !== art) return;
      const code = art.video?.error?.code;
      if (!code || code === 1) return;
      if (!tryAutoFallback(streamModeRef.current === 'original' ? '原画播放失败' : '转码流播放失败')) {
        setPlayError('视频加载失败，可能是原画编码暂不支持内嵌解码或链接已失效，可尝试外部播放或切换线路');
      }
    });

    const saveProgress = () => {
      if (!isTauriRuntime()) return;
      const pos = art.currentTime || 0;
      const dur = art.duration || 0;
      if (pos < 2) return;
      void api
        .historyRecord({
          siteKey: detail.siteKey,
          siteName: detail.siteName,
          vodId: detail.vod_id,
          name: detail.vod_name,
          pic: detail.vod_pic || undefined,
          lineIndex: lineIdx,
          epIndex: epIdx,
          epName: currentEp.name,
          position: pos,
          duration: dur,
        })
        .then(() => refreshLibrary())
        .catch(() => {});
    };

    const progressTimer = window.setInterval(saveProgress, 8000);

    art.on('video:ended', () => {
      saveProgress();
      syncVideoState();
      if (settings.autoPlayNext && currentLine && epIdx + 1 < currentLine.episodes.length) {
        selectEpisode(lineIdx, epIdx + 1);
        showToast('自动连播下一集');
      }
    });

    // Loudness-adaptive Web Audio boost chain for CORS-safe streams (local proxy / MSE HLS)
    const canBoostAudio = (isProxyStream || isHls) && typeof AudioContext !== 'undefined';

    if (canBoostAudio && art.video) {
      let audioCtx: AudioContext | null = null;
      let analyserNode: AnalyserNode | null = null;
      let gainNode: GainNode | null = null;
      let limiterNode: DynamicsCompressorNode | null = null;
      let boostTimer: number | null = null;
      let currentMode: AudioBoostMode = audioBoostRef.current;
      let autoGain = 1;
      let sampleBuf: Float32Array<ArrayBuffer> | null = null;

      const updateAutoGain = () => {
        if (currentMode !== 'auto' || !audioCtx || !analyserNode || !gainNode || !art.video || art.video.paused) {
          return;
        }
        if (!sampleBuf || sampleBuf.length !== analyserNode.fftSize) {
          sampleBuf = new Float32Array(new ArrayBuffer(analyserNode.fftSize * 4));
        }
        analyserNode.getFloatTimeDomainData(sampleBuf);
        let sumSq = 0;
        let peak = 0;
        for (let i = 0; i < sampleBuf.length; i += 1) {
          const v = sampleBuf[i];
          sumSq += v * v;
          const av = v < 0 ? -v : v;
          if (av > peak) peak = av;
        }
        const rms = Math.sqrt(sumSq / sampleBuf.length);
        // Below -48 dBFS is silence/noise floor; keep current gain so we don't amplify hiss
        if (rms < 0.004) return;

        const targetRms = 0.085;
        let desired = Math.max(1, Math.min(4.5, targetRms / rms));
        if (peak * desired > 0.95) {
          desired = Math.max(1, Math.min(desired, 0.95 / Math.max(peak, 0.01)));
        }
        // Fast drop / slow rise envelope prevents clipping spikes and pumping
        const alpha = desired < autoGain ? 0.35 : 0.08;
        autoGain += (desired - autoGain) * alpha;
        gainNode.gain.setTargetAtTime(autoGain, audioCtx.currentTime, 0.08);
        limiterNode?.ratio.setTargetAtTime(autoGain > 1.05 ? 20 : 1, audioCtx.currentTime, 0.04);
      };

      const applyBoostNode = (val: AudioBoostMode) => {
        currentMode = val;
        if (!audioCtx || !gainNode || !limiterNode) return;
        const t = audioCtx.currentTime;
        if (val === 'auto') {
          gainNode.gain.setTargetAtTime(autoGain, t, 0.05);
          limiterNode.ratio.setValueAtTime(20, t);
        } else {
          gainNode.gain.setValueAtTime(val, t);
          limiterNode.ratio.setValueAtTime(val > 1 ? 20 : 1, t);
        }
      };

      const ensureAudioGraph = () => {
        if (!mountedAlive || !art.video) return;
        if (!audioCtx) {
          try {
            audioCtx = new AudioContext();
            const src = audioCtx.createMediaElementSource(art.video);
            analyserNode = audioCtx.createAnalyser();
            analyserNode.fftSize = 1024;
            gainNode = audioCtx.createGain();
            limiterNode = audioCtx.createDynamicsCompressor();
            limiterNode.threshold.setValueAtTime(-1.5, audioCtx.currentTime);
            limiterNode.knee.setValueAtTime(2, audioCtx.currentTime);
            limiterNode.attack.setValueAtTime(0.002, audioCtx.currentTime);
            limiterNode.release.setValueAtTime(0.15, audioCtx.currentTime);
            src.connect(analyserNode);
            analyserNode.connect(gainNode);
            gainNode.connect(limiterNode);
            limiterNode.connect(audioCtx.destination);
            applyBoostNode(currentMode);
            boostTimer = window.setInterval(updateAutoGain, 120);
          } catch {
            audioCtx = null;
          }
        }
        if (audioCtx && audioCtx.state === 'suspended') {
          void audioCtx.resume().catch(() => {});
        }
      };

      audioBoostApplyRef.current = (mode: AudioBoostMode) => {
        ensureAudioGraph();
        applyBoostNode(mode);
      };

      art.on('play', ensureAudioGraph);
      art.on('video:play', ensureAudioGraph);

      boostCleanup = () => {
        audioBoostApplyRef.current = null;
        if (boostTimer !== null) {
          window.clearInterval(boostTimer);
          boostTimer = null;
        }
        if (audioCtx) {
          void audioCtx.close().catch(() => {});
          audioCtx = null;
        }
      };
    } else {
      audioBoostApplyRef.current = null;
    }

    return () => {
      mountedAlive = false;
      if (noFrameTimer) window.clearTimeout(noFrameTimer);
      if (hlsIdleTimer) window.clearInterval(hlsIdleTimer);
      boostCleanup?.();
      window.clearInterval(progressTimer);
      saveProgress();
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      art.destroy(false);
      artRef.current = null;
    };
  }, [streamUrl]);

  // Core playback actions
  const togglePlay = useCallback(() => {
    const art = artRef.current;
    if (art?.video) {
      if (art.video.paused) {
        void art.play().catch(() => {});
        showOsd('继续播放');
      } else {
        art.pause();
        showOsd('已暂停');
      }
    } else {
      setPlaying((p) => {
        showOsd(!p ? '继续播放' : '已暂停');
        return !p;
      });
    }
    revealControls();
  }, [revealControls, showOsd]);

  const seekTo = useCallback(
    (sec: number, osdLabel?: string) => {
      const art = artRef.current;
      const maxDur = art?.duration && Number.isFinite(art.duration) && art.duration > 0 ? art.duration : duration;
      const clamped = maxDur > 0 ? Math.max(0, Math.min(sec, maxDur)) : Math.max(0, sec);
      if (art?.video) {
        art.seek = clamped;
      }
      setCurrentTime(clamped);
      if (osdLabel) showOsd(osdLabel);
      revealControls();
    },
    [duration, revealControls, showOsd],
  );

  const seekBy = useCallback(
    (delta: number) => {
      const art = artRef.current;
      const base = art?.video ? art.currentTime || 0 : currentTimeRef.current;
      seekTo(base + delta, delta > 0 ? `快进 +${delta}s` : `快退 ${delta}s`);
    },
    [seekTo],
  );

  const applyVolume = useCallback(
    (nextVol: number, withOsd = false, reveal = true) => {
      const clamped = Math.max(0, Math.min(1, Number(nextVol.toFixed(2))));
      volumeRef.current = clamped;
      mutedRef.current = clamped === 0;
      const art = artRef.current;
      if (art?.video) {
        art.muted = clamped === 0;
        art.volume = clamped;
      }
      setVolume(clamped);
      setMuted(clamped === 0);
      if (withOsd) showOsd(clamped === 0 ? '已静音' : `音量 ${Math.round(clamped * 100)}%`);
      if (reveal) revealControls();
    },
    [revealControls, showOsd],
  );

  const toggleMute = useCallback(() => {
    const art = artRef.current;
    const nextMuted = !muted;
    if (art?.video) {
      art.muted = nextMuted;
      if (!nextMuted && art.volume === 0) {
        art.volume = 0.5;
        setVolume(0.5);
      }
    }
    setMuted(nextMuted);
    showOsd(nextMuted ? '已静音' : `音量 ${Math.round((volume || 0.5) * 100)}%`);
    revealControls();
  }, [muted, volume, revealControls, showOsd]);

  const applyRate = useCallback(
    (rate: number) => {
      if (tempBoostRef.current.active) {
        tempBoostRef.current.prevRate = rate;
      } else {
        const art = artRef.current;
        if (art?.video) art.playbackRate = rate;
      }
      setPlaybackRate(rate);
      setActivePopover(null);
      showOsd(`${rate}x 倍速`);
    },
    [showOsd],
  );

  const applyAudioBoost = useCallback(
    (mode: AudioBoostMode) => {
      setAudioBoost(mode);
      audioBoostRef.current = mode;
      try {
        localStorage.setItem(AUDIO_BOOST_STORAGE_KEY, String(mode));
      } catch {
        // ignore storage quota errors
      }
      audioBoostApplyRef.current?.(mode);
      showOsd(`音量增强：${audioBoostLabel(mode)}`);
    },
    [showOsd],
  );

  const endRightHold = useCallback(
    (triggerSeekIfShort: boolean) => {
      if (rightHoldTimerRef.current !== null) {
        window.clearTimeout(rightHoldTimerRef.current);
        rightHoldTimerRef.current = null;
      }
      const wasPressed = rightPressedRef.current;
      rightPressedRef.current = false;

      if (tempBoostRef.current.active) {
        const { prevRate, wasPaused } = tempBoostRef.current;
        tempBoostRef.current = { active: false, prevRate: 1, wasPaused: false };
        setTempBoostActive(false);
        const art = artRef.current;
        if (art?.video) {
          art.playbackRate = prevRate;
          if (wasPaused) art.pause();
        }
        setPlaybackRate(prevRate);
        return;
      }

      if (triggerSeekIfShort && wasPressed) {
        seekBy(SEEK_STEP_SEC);
      }
    },
    [seekBy],
  );

  // Reset temporary 3x boost if stream changes mid-hold
  useEffect(() => {
    endRightHold(false);
  }, [streamUrl, endRightHold]);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void el.requestFullscreen().catch(() => {});
    }
  }, []);

  const handleToggleDanmaku = useCallback(() => {
    const next = !danmakuOn;
    setDanmakuOn(next);
    const art = artRef.current;
    const dmPlugin = (art?.plugins as Record<string, unknown> | undefined)?.artplayerPluginDanmuku as
      | { show: () => void; hide: () => void }
      | undefined;
    if (dmPlugin) {
      if (next) dmPlugin.show();
      else dmPlugin.hide();
    }
    showOsd(next ? '弹幕已开启' : '弹幕已关闭');
  }, [danmakuOn, showOsd]);

  const handleExternalPlay = async () => {
    const extUrl = netdiskStreams?.originalUrl || streamUrl;
    if (!extUrl || !detail || !currentEp) return;
    try {
      const msg = await api.playerOpen(extUrl, `${detail.vod_name} - ${currentEp.name}`);
      showToast(msg || '已拉起外部播放器');
    } catch (err) {
      showToast(`外部播放失败：${String(err)}`);
    }
  };

  const handleManualDanmakuLoaded = (res: DanmakuLoadResult) => {
    lockedAnimeRef.current = { animeId: res.animeId, source: res.source };
    setDanmakuOn(true);
    setDanmakuMeta({
      source: res.source,
      title: res.title,
      episodeTitle: res.episodeTitle,
      animeId: res.animeId,
      episodeId: res.episodeId,
      count: res.items.length,
    });
    applyDanmakuToPlayer(res.items);
    showToast(`已加载 ${res.items.length} 条弹幕`);
  };

  const openDetailPage = () => {
    if (!detail) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    navigate(
      `/detail/${encodeURIComponent(detail.siteKey)}/${encodeURIComponent(detail.vod_id)}`,
      { state: { detail } },
    );
  };

  const openDrawer = (tab: DrawerTab) => {
    setActivePopover(null);
    setDrawerTab((cur) => (cur === tab ? null : tab));
    revealControls();
  };

  // Keep latest handlers in a ref so the global keyboard listener registers once per visibility cycle
  const keyActionsRef = useRef({
    matchModalOpen,
    commandPaletteOpen,
    activePopover,
    drawerTab,
    muted,
    volume,
    togglePlay,
    seekBy,
    applyVolume,
    endRightHold,
  });
  keyActionsRef.current = {
    matchModalOpen,
    commandPaletteOpen,
    activePopover,
    drawerTab,
    muted,
    volume,
    togglePlay,
    seekBy,
    applyVolume,
    endRightHold,
  };

  // Single unified keyboard handler (supports short-press → +5s and long-press → 3x temporary boost)
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const cur = keyActionsRef.current;
      if (
        cur.matchModalOpen ||
        cur.commandPaletteOpen ||
        isEditableElement(e.target) ||
        isEditableElement(document.activeElement)
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'Escape') {
        if (cur.activePopover !== null) {
          e.preventDefault();
          setActivePopover(null);
          return;
        }
        if (cur.drawerTab !== null) {
          e.preventDefault();
          setDrawerTab(null);
          return;
        }
        if (document.fullscreenElement) {
          e.preventDefault();
          void document.exitFullscreen().catch(() => {});
        }
        return;
      }

      switch (e.code) {
        case 'Space':
          e.preventDefault();
          cur.togglePlay();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          cur.seekBy(-SEEK_STEP_SEC);
          break;
        case 'ArrowRight':
          e.preventDefault();
          if (e.repeat || rightPressedRef.current) return;
          rightPressedRef.current = true;
          rightHoldTimerRef.current = window.setTimeout(() => {
            rightHoldTimerRef.current = null;
            if (!rightPressedRef.current) return;
            const art = artRef.current;
            if (!art?.video || resolvingRef.current || playErrorRef.current) return;
            const prevRate = playbackRateRef.current || art.video.playbackRate || 1;
            const wasPaused = art.video.paused;
            tempBoostRef.current = { active: true, prevRate, wasPaused };
            art.playbackRate = TEMP_BOOST_RATE;
            if (wasPaused) {
              void art.play().catch(() => {});
            }
            setTempBoostActive(true);
          }, LONG_PRESS_MS);
          break;
        case 'ArrowUp':
          e.preventDefault();
          cur.applyVolume((cur.muted ? 0 : cur.volume) + VOL_STEP, true);
          break;
        case 'ArrowDown':
          e.preventDefault();
          cur.applyVolume((cur.muted ? 0 : cur.volume) - VOL_STEP, true);
          break;
        default:
          break;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'ArrowRight') {
        keyActionsRef.current.endRightHold(true);
      }
    };

    const onWindowBlur = () => {
      keyActionsRef.current.endRightHold(false);
    };

    const onVisibilityChange = () => {
      if (document.hidden) keyActionsRef.current.endRightHold(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      keyActionsRef.current.endRightHold(false);
    };
  }, [visible]);

  // Release volume slider dragging state even if pointer is released outside the slider
  useEffect(() => {
    if (!volSliderDragging) return;
    const stop = () => setVolSliderDragging(false);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    return () => {
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
    };
  }, [volSliderDragging]);

  // Mouse wheel volume adjustment on video stage & bottom control bar (does not hijack drawer/popover scroll)
  useEffect(() => {
    if (!visible) return;
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const onWheel = (e: WheelEvent) => {
      const cur = keyActionsRef.current;
      if (cur.matchModalOpen || cur.commandPaletteOpen || cur.drawerTab !== null) return;
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) < 1) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.closest('.player-drawer-overlay, .player-glass-panel')) return;

      e.preventDefault();

      // Standard mouse wheel notch (>= 40px) steps immediately; smooth trackpad scrolls accumulate to 40px
      wheelAccumRef.current += e.deltaY;
      if (wheelResetTimerRef.current !== null) {
        window.clearTimeout(wheelResetTimerRef.current);
      }
      wheelResetTimerRef.current = window.setTimeout(() => {
        wheelAccumRef.current = 0;
        wheelResetTimerRef.current = null;
      }, 180);

      if (Math.abs(wheelAccumRef.current) < 40) return;
      const dir = wheelAccumRef.current < 0 ? 1 : -1;
      wheelAccumRef.current = 0;

      const base = mutedRef.current ? 0 : volumeRef.current;
      cur.applyVolume(base + dir * VOL_STEP, true, false);
    };

    stageEl.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stageEl.removeEventListener('wheel', onWheel);
      if (wheelResetTimerRef.current !== null) {
        window.clearTimeout(wheelResetTimerRef.current);
        wheelResetTimerRef.current = null;
      }
      wheelAccumRef.current = 0;
    };
  }, [visible]);

  // Progress bar pointer scrub
  const calcRatioFromClientX = (clientX: number): number => {
    const el = progressRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  const handleProgressPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const ratio = calcRatioFromClientX(e.clientX);
    const nextSec = ratio * (duration || 0);
    setDragging(true);
    setDragTime(nextSec);
    setHoverPct(ratio * 100);
    requestThumbnail(nextSec);
  };

  const handleProgressPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ratio = calcRatioFromClientX(e.clientX);
    const sec = ratio * (duration || 0);
    setHoverPct(ratio * 100);
    requestThumbnail(sec);
    if (draggingRef.current) {
      setDragTime(sec);
    }
  };

  const handleProgressPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const ratio = calcRatioFromClientX(e.clientX);
    const targetSec = ratio * (duration || 0);
    setDragging(false);
    seekTo(targetSec);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  // Single click vs double click on video canvas (ArtPlayer pointer events are disabled so only this fires)
  const handleCanvasClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (activePopover !== null) {
      setActivePopover(null);
      return;
    }
    if (e.detail >= 2) {
      if (clickTimerRef.current !== null) {
        window.clearTimeout(clickTimerRef.current);
        clickTimerRef.current = null;
      }
      return;
    }
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      togglePlay();
    }, 210);
  };

  const handleCanvasDoubleClick = () => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    toggleFullscreen();
  };

  useEffect(() => {
    return () => {
      if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current);
    };
  }, []);

  // Derived display numbers
  const effectiveTime = dragging ? dragTime : currentTime;
  const playedPct = duration > 0 ? Math.min(100, Math.max(0, (effectiveTime / duration) * 100)) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, Math.max(playedPct, (bufferedEnd / duration) * 100)) : 0;
  const hoverTime = hoverPct !== null && duration > 0 ? (hoverPct / 100) * duration : 0;
  const clampedPreviewLeft = hoverPct !== null ? Math.min(92, Math.max(8, hoverPct)) : 50;
  const volPct = muted ? 0 : Math.round(volume * 100);

  const resolutionText =
    resolution.width > 0 && resolution.height > 0 ? `${resolution.width}×${resolution.height}` : '';
  const showTopTelemetry = Boolean(resolutionText || speedText);
  const canExternalPlay = Boolean(netdiskStreams?.originalUrl || streamUrl);
  const canBoostAudio =
    Boolean(streamUrl) &&
    Boolean(/^(http:\/\/127\.0\.0\.1:\d+)\/stream\/([a-f0-9]{16,64})(?:\/|$)/i.test(streamUrl) || /\.m3u8(\?|$)|\/hls\//i.test(streamUrl)) &&
    typeof AudioContext !== 'undefined';

  const patchDanmakuSetting = (patch: Record<string, unknown>) => {
    void updateSettings({ danmaku: patch }).catch(() => {});
  };

  const dmOpacityPct = Math.round((settings.danmaku.opacity ?? 0.8) * 100);

  return (
    <main className={`relative z-10 w-full h-full ${visible ? '' : 'hidden'}`}>
      <div className="player-shell">
        {/* Video Stage Card (follows system theme outer shell, edge-to-edge in native fullscreen) */}
        <div
          ref={stageRef}
          className={`player-stage ${!controlsVisible ? 'cursor-hidden' : ''}`}
          onMouseMove={revealControls}
          onMouseLeave={() => {
            pointerInControlsRef.current = false;
            if (!keepControlsLockedRef.current) scheduleAutoHide();
          }}
        >
          {/* Video Canvas */}
          <div
            className="immersive-video-canvas"
            onClick={handleCanvasClick}
            onDoubleClick={handleCanvasDoubleClick}
          >
            <div className="immersive-video-frame">
              <div ref={containerRef} className="immersive-art-host" />
            </div>

            {/* Resolving Overlay */}
            {resolving && (
              <div
                className="absolute inset-0 z-25 flex flex-col items-center justify-center bg-black/78 px-6 text-center"
                onClick={(e) => e.stopPropagation()}
              >
                <div
                  className="w-9 h-9 rounded-full border-2 border-white/15 animate-spin mb-3.5"
                  style={{ borderTopColor: 'var(--accent)' }}
                />
                <div className="text-[14px] font-medium text-white/95">正在解析播放地址...</div>
                {currentEp && (
                  <div className="mt-1 text-[12px] text-white/55 truncate max-w-sm">
                    {currentLine?.name ? `${currentLine.name} · ` : ''}
                    {currentEp.name}
                  </div>
                )}
              </div>
            )}

            {/* Error Overlay */}
            {playError && !resolving && (
              <div
                className="absolute inset-0 z-25 flex flex-col items-center justify-center bg-black/86 px-6 text-center"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="w-11 h-11 rounded-2xl bg-red-500/15 border border-red-400/25 text-red-400 flex items-center justify-center mb-3.5">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 8v4.5" />
                    <path d="M12 16h.01" />
                  </svg>
                </div>
                <div className="text-[15.5px] font-semibold text-white mb-1.5">播放解析失败</div>
                <p className="text-[12.5px] text-white/65 leading-relaxed max-w-md mb-5">{playError}</p>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setResolveNonce((n) => n + 1)}
                    className="frosted-btn primary px-5 py-2 rounded-full text-[13px] font-medium"
                  >
                    重试当前集
                  </button>
                  {netdiskStreams?.transcodeUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        switchNetdiskMode(streamMode === 'original' ? 'transcode' : 'original')
                      }
                      className="player-hud-btn h-9 px-4 text-[13px]"
                    >
                      切换至{streamMode === 'original' ? '官方转码流' : '原画直连'}
                    </button>
                  )}
                  {canExternalPlay && (
                    <button
                      type="button"
                      onClick={() => void handleExternalPlay()}
                      className="player-hud-btn h-9 px-4 text-[13px]"
                    >
                      外部播放器打开
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Subtle Bottom Vignette Scrim */}
          <div className="player-edge-scrim-bottom" style={{ opacity: controlsVisible ? 1 : 0 }} />

          {/* Top-Left Minimal Resolution + Network Transfer Rate Badge (auto-hides with controls) */}
          {showTopTelemetry && (
            <div
              className={`player-top-telemetry player-glass-bar font-mono ${controlsVisible ? '' : 'is-hidden'}`}
              aria-label="分辨率与网络速率"
            >
              {resolutionText && <span>{resolutionText}</span>}
              {resolutionText && speedText && <span className="opacity-35">·</span>}
              {speedText && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                  <span>{speedText}</span>
                </span>
              )}
            </div>
          )}

          {/* Top-Center Temporary 3x Speed Boost Indicator (Hold Right Arrow) */}
          {tempBoostActive && (
            <div className="player-boost-pill player-glass-bar" role="status" aria-live="polite">
              <span className="player-boost-chevrons" aria-hidden="true">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M5 4l10 8-10 8V4z" />
                </svg>
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M5 4l10 8-10 8V4z" />
                </svg>
              </span>
              <span>3x 倍速播放中</span>
            </div>
          )}

          {/* Fullscreen-Only Minimal Title & Exit Pill (windowed mode uses global TopNav) */}
          {isFullscreen && (
            <div
              className={`player-fs-titlebar player-glass-bar ${controlsVisible ? '' : 'is-hidden'}`}
              onMouseEnter={() => {
                pointerInControlsRef.current = true;
                clearIdleTimer();
              }}
              onMouseLeave={() => {
                pointerInControlsRef.current = false;
                scheduleAutoHide();
              }}
            >
              <span className="text-[12.5px] font-medium truncate">
                {detail?.vod_name || '正在播放'}
                {currentEp ? ` · ${currentEp.name}` : ''}
              </span>
              <button
                type="button"
                title="退出全屏 (Esc)"
                aria-label="退出全屏"
                onClick={toggleFullscreen}
                className="player-hud-icon-btn !w-7 !h-7"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>
          )}

          {/* Center Action OSD (updates text in place while active; unmounts after fade-out) */}
          {osd && (
            <div className={`player-osd ${osd.visible ? 'is-visible' : 'is-hiding'}`} role="status" aria-live="polite">
              <span>{osd.text}</span>
            </div>
          )}

          {/* ==================== Bottom Floating Control Bar (Dark Frosted Glass) ==================== */}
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
                          aria-checked={settings.autoPlayNext}
                          onClick={() => void updateSettings({ autoPlayNext: !settings.autoPlayNext })}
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

          {/* ==================== Right Feature Drawer (System Theme Adaptive Strong Glass) ==================== */}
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
              {/* Tab 1: Episodes (Season Switcher + >40 Chunks + Sort) */}
              {drawerTab === 'episodes' && (
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {seasonBuckets.map((s, idx) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => {
                            setSeasonIdx(idx);
                            setGroupIdx(0);
                          }}
                          className={`filter-pill px-3 py-1 rounded-full text-[11.5px] font-medium ${
                            idx === safeSeasonIdx ? 'active' : ''
                          }`}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>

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
                                        : '#10B981',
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

          <DanmakuMatchModal
            open={matchModalOpen}
            defaultKeyword={detail?.vod_name || ''}
            currentAnimeId={danmakuMeta?.animeId}
            currentEpisodeId={danmakuMeta?.episodeId}
            onClose={() => setMatchModalOpen(false)}
            onLoaded={handleManualDanmakuLoaded}
            onClear={() => {
              setDanmakuMeta(null);
              applyDanmakuToPlayer([]);
              showToast('已清空当前弹幕');
            }}
          />
        </div>
      </div>
    </main>
  );
}
