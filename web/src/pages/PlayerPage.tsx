import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Artplayer from 'artplayer';
import artplayerPluginDanmuku from 'artplayer-plugin-danmuku';
import Hls from 'hls.js';
import { api, isTauriRuntime } from '@/api/tauri';
import { DanmakuMatchModal } from '@/components/DanmakuMatchModal';
import { useAppStore } from '@/store/appStore';
import type { DanmakuItem, DanmakuLoadResult, VodDetail } from '@/types';
import { buildEpisodeGroups } from '@/utils/media';

interface DanmakuMeta {
  source: string;
  title?: string;
  episodeTitle?: string;
  animeId?: string;
  episodeId?: string;
  count: number;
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

  const { settings, library, refreshLibrary, setPlayerHeader, showToast } = useAppStore();

  const [detail, setDetail] = useState<VodDetail | null>(initialDetail ?? null);
  const [lineIdx, setLineIdx] = useState(propLineIdx);
  const [epIdx, setEpIdx] = useState(propEpIdx);
  const [reversed, setReversed] = useState(false);
  const [groupIdx, setGroupIdx] = useState(0);
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);

  const [resolving, setResolving] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [streamUrl, setStreamUrl] = useState<string>('');
  const [streamLabel, setStreamLabel] = useState<string>('');
  const [netdiskStreams, setNetdiskStreams] = useState<{
    originalUrl: string;
    transcodeUrl?: string;
  } | null>(null);
  const [streamMode, setStreamMode] = useState<'original' | 'transcode'>('original');
  const [speedText, setSpeedText] = useState<string>('');
  const [resolveNonce, setResolveNonce] = useState(0);

  const [danmakuOn, setDanmakuOn] = useState(settings.danmaku.enabled);
  const [danmakuMeta, setDanmakuMeta] = useState<DanmakuMeta | null>(null);
  const [matchModalOpen, setMatchModalOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const artRef = useRef<Artplayer | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const allDanmakuRef = useRef<DanmakuItem[]>([]);
  const lockedAnimeRef = useRef<{ animeId?: string; source?: string }>({});
  const wasPlayingBeforeHideRef = useRef(false);
  const autoFallbackUsedRef = useRef(false);
  const switchResumeSecRef = useRef<number | null>(null);
  const netdiskStreamsRef = useRef<{ originalUrl: string; transcodeUrl?: string } | null>(null);
  const streamModeRef = useRef<'original' | 'transcode'>('original');
  netdiskStreamsRef.current = netdiskStreams;
  streamModeRef.current = streamMode;

  // Sync props when switching to a different video or episode via route
  useEffect(() => {
    setLineIdx(propLineIdx);
    setEpIdx(propEpIdx);
  }, [propLineIdx, propEpIdx]);

  useEffect(() => {
    setDetail(initialDetail ?? null);
    lockedAnimeRef.current = {};
    setGroupIdx(0);
  }, [decodedSiteKey, decodedVodId, initialDetail]);

  // Toggle player-mode body class & auto-pause/resume when hiding/showing kept-alive player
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

  // Live-update danmaku style when user tweaks settings and returns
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

  useEffect(() => {
    if (visible && detail && currentEp) {
      setPlayerHeader({
        title: `${detail.vod_name} · ${currentEp.name}`,
        lineName: currentLine?.name || '',
      });
    }
  }, [visible, detail, currentLine, currentEp, setPlayerHeader]);

  const groups = useMemo(
    () => buildEpisodeGroups(currentLine?.episodes || [], reversed, 40),
    [currentLine, reversed],
  );
  const safeGroupIdx = Math.min(groupIdx, Math.max(0, groups.length - 1));
  const visibleEpisodes = groups[safeGroupIdx]?.items || [];

  // Keep URL query synced with line/ep selection
  const selectEpisode = useCallback(
    (nextLine: number, nextEp: number) => {
      setLineIdx(nextLine);
      setEpIdx(nextEp);
      navigate(
        `/player/${encodeURIComponent(decodedSiteKey)}/${encodeURIComponent(decodedVodId)}?line=${nextLine}&ep=${nextEp}`,
        { replace: true },
      );
    },
    [navigate, decodedSiteKey, decodedVodId],
  );

  // Resolve current episode URL
  useEffect(() => {
    if (!detail || !currentEp || !isTauriRuntime()) return;
    let cancelled = false;
    setResolving(true);
    setPlayError(null);
    setStreamUrl('');
    setSpeedText('');
    setNetdiskStreams(null);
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
          setStreamLabel(mode === 'transcode' ? '官方转码流' : '原画直连');
        } else {
          const parsed = await api.parseResolve(currentEp.url, detail.siteKey, currentLine?.name);
          if (cancelled) return;
          if (!parsed.ok || !parsed.url) {
            setPlayError(parsed.message || '未能解析出可播放地址');
            return;
          }
          setStreamUrl(parsed.url);
          setStreamLabel(parsed.source || '直连');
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

  // Poll local proxy /stats/{token} every second to display real-time download speed
  useEffect(() => {
    setSpeedText('');
    const m = streamUrl.match(/^(http:\/\/127\.0\.0\.1:\d+)\/stream\/([a-f0-9]+)\//i);
    if (!m) return;
    const statsUrl = `${m[1]}/stats/${m[2]}`;
    let active = true;
    let prevBytes = 0;
    let prevTime = performance.now();

    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(statsUrl, { cache: 'no-store' });
        if (!active || !res.ok) return;
        const data = (await res.json()) as { bytes?: number };
        const now = performance.now();
        const bytes = Number(data.bytes || 0);
        const dt = Math.max(0.2, (now - prevTime) / 1000);
        const delta = Math.max(0, bytes - prevBytes);
        prevBytes = bytes;
        prevTime = now;
        const bps = delta / dt;
        if (bps >= 1024 * 1024) {
          setSpeedText(`${(bps / (1024 * 1024)).toFixed(1)} MB/s`);
        } else if (bps >= 1024) {
          setSpeedText(`${Math.round(bps / 1024)} KB/s`);
        } else {
          setSpeedText('0 KB/s');
        }
      } catch {
        // ignore transient polling error
      }
    }, 1000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [streamUrl]);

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
      setStreamLabel(nextMode === 'transcode' ? '官方转码流' : '原画直连');
      if (reason) {
        showToast(`${reason}，已切换至${nextMode === 'transcode' ? '官方转码流' : '原画直连'}`);
      } else {
        showToast(`已切换至${nextMode === 'transcode' ? '官方转码流' : '原画直连'}`);
      }
    },
    [showToast],
  );

  // Apply loaded danmaku into ArtPlayer plugin
  const applyDanmakuToPlayer = useCallback(
    (items: DanmakuItem[]) => {
      allDanmakuRef.current = items;
      const art = artRef.current;
      if (!art) return;
      const dmPlugin = (art.plugins as Record<string, unknown>).artplayerPluginDanmuku as
        | { config: (opt: Record<string, unknown>) => void; load: () => void; show: () => void; hide: () => void }
        | undefined;
      if (!dmPlugin) return;
      // Windowed cap: keep up to 4000 evenly sampled items for smooth rendering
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

  // Auto-match danmaku when episode changes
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

  // Mount & destroy ArtPlayer whenever streamUrl changes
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
    const art = new Artplayer({
      container: containerRef.current,
      url: streamUrl,
      type: isHls ? 'm3u8' : '',
      autoplay: true,
      pip: true,
      autoSize: false,
      autoMini: false,
      setting: true,
      playbackRate: true,
      aspectRatio: true,
      fullscreen: true,
      fullscreenWeb: true,
      mutex: true,
      theme: 'var(--accent)',
      lang: 'zh-cn',
      customType: {
        m3u8(video: HTMLMediaElement, url: string) {
          if (Hls.isSupported()) {
            if (hlsRef.current) hlsRef.current.destroy();
            const hls = new Hls({ maxBufferLength: 30, enableWorker: true });
            let networkRetries = 0;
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

    art.on('ready', () => {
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
    });

    // Detect audio-only / unsupported video codec (e.g. HEVC/Dolby Vision in WebView2) and auto-fallback to transcode
    art.on('video:playing', () => {
      if (!mountedAlive) return;
      setPlayError(null);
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
      if (settings.autoPlayNext && currentLine && epIdx + 1 < currentLine.episodes.length) {
        selectEpisode(lineIdx, epIdx + 1);
        showToast(`自动连播下一集`);
      }
    });

    return () => {
      mountedAlive = false;
      if (noFrameTimer) window.clearTimeout(noFrameTimer);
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

  const handleToggleDanmaku = () => {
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
  };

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

  return (
    <main className={`relative z-10 w-full h-full ${visible ? '' : 'hidden'}`}>
      <div className="player-shell">
        {/* Left: ArtPlayer Stage + Compact Utility Bar */}
        <div
          className="flex-1 flex flex-col min-w-0 rounded-[16px] overflow-hidden"
          style={{
            background: 'var(--bg-card)',
            border: '1px solid var(--border-subtle)',
            boxShadow: 'var(--shadow-ambient)',
          }}
        >
          <div className="flex-1 relative bg-black flex items-center justify-center overflow-hidden">
            <div ref={containerRef} className="w-full h-full" />

            {resolving && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/75 backdrop-blur-sm">
                <div className="w-8 h-8 rounded-full border-2 border-white/20 border-t-blue-500 animate-spin mb-3" />
                <div className="text-[13.5px] text-slate-200">正在解析播放地址...</div>
              </div>
            )}

            {playError && !resolving && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/82 px-6 text-center">
                <div className="text-[15px] font-medium text-red-400 mb-2">播放解析失败</div>
                <p className="text-[12.5px] text-slate-400 max-w-md mb-5">{playError}</p>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setResolveNonce((n) => n + 1)}
                    className="frosted-btn primary px-5 py-2 rounded-full text-[13px]"
                  >
                    重试当前集
                  </button>
                  {netdiskStreams?.transcodeUrl && (
                    <button
                      type="button"
                      onClick={() =>
                        switchNetdiskMode(streamMode === 'original' ? 'transcode' : 'original')
                      }
                      className="frosted-btn px-4 py-2 rounded-full text-[13px] text-white"
                    >
                      切换至{streamMode === 'original' ? '官方转码流' : '原画直连'}
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Utility Bar (Strong Glass) */}
          <div className="player-control-bar shrink-0 px-5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!currentLine || epIdx + 1 >= currentLine.episodes.length}
                onClick={() => selectEpisode(lineIdx, epIdx + 1)}
                className="player-ctl-btn disabled:opacity-40"
              >
                <span>下一集</span>
              </button>
              {netdiskStreams?.transcodeUrl ? (
                <button
                  type="button"
                  title="点击在原画直连与官方转码流之间切换"
                  onClick={() =>
                    switchNetdiskMode(streamMode === 'original' ? 'transcode' : 'original')
                  }
                  className="player-ctl-btn active"
                >
                  <span>{streamMode === 'original' ? '原画直连' : '官方转码流'}</span>
                  <span className="text-[10.5px] opacity-75">切换</span>
                </button>
              ) : (
                streamLabel && (
                  <span
                    className="px-2.5 py-1 rounded-full text-[11px] font-mono"
                    style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
                  >
                    {streamLabel}
                  </span>
                )
              )}
              {speedText && (
                <span
                  className="px-2.5 py-1 rounded-full text-[11px] font-mono"
                  style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
                >
                  {speedText}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleToggleDanmaku}
                className={`player-ctl-btn ${danmakuOn ? 'active' : ''}`}
              >
                <span>{danmakuOn ? '弹幕 开' : '弹幕 关'}</span>
                {danmakuMeta && (
                  <span className="text-[10.5px] font-mono opacity-80">({danmakuMeta.count})</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setMatchModalOpen(true)}
                className="player-ctl-btn"
              >
                <span>弹幕匹配</span>
              </button>
              <button
                type="button"
                disabled={!streamUrl}
                onClick={() => void handleExternalPlay()}
                className="player-ctl-btn disabled:opacity-40"
              >
                <span>外部播放</span>
              </button>
              {drawerCollapsed && (
                <button
                  type="button"
                  onClick={() => setDrawerCollapsed(false)}
                  className="player-ctl-btn active"
                >
                  <span>展开选集</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right: Collapsible Episode & Line Drawer */}
        <aside className={`player-drawer ${drawerCollapsed ? 'collapsed' : ''}`}>
          <div
            className="px-4 py-3.5 flex items-center justify-between gap-2 shrink-0"
            style={{ borderBottom: '1px solid var(--border-subtle)' }}
          >
            <div className="min-w-0">
              <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-primary)' }}>
                {detail?.vod_name || '加载中...'}
              </div>
              <div className="text-[11.5px] mt-0.5 truncate" style={{ color: 'var(--text-secondary)' }}>
                {currentEp ? `当前：${currentEp.name}` : ''} · 共 {currentLine?.episodes.length || 0} 集
              </div>
            </div>
            <button
              type="button"
              title="收起选集面板"
              onClick={() => setDrawerCollapsed(true)}
              className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 cursor-pointer hover:opacity-80"
              style={{ color: 'var(--text-secondary)', background: 'var(--chip-bg)' }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M9 18l6-6-6-6" />
              </svg>
            </button>
          </div>

          {/* Lines & Sort */}
          <div className="px-4 pt-3 pb-3 shrink-0" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                播放线路
              </span>
              <button
                type="button"
                onClick={() => {
                  setReversed((r) => !r);
                  setGroupIdx(0);
                }}
                className="text-[11.5px] px-2 py-0.5 rounded-full cursor-pointer"
                style={{ background: 'var(--chip-bg)', color: 'var(--text-primary)' }}
              >
                {reversed ? '倒序' : '正序'}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(detail?.lines || []).map((line, i) => (
                <button
                  key={`${line.name}-${i}`}
                  type="button"
                  onClick={() => selectEpisode(i, Math.min(epIdx, Math.max(0, line.episodes.length - 1)))}
                  className="px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-all cursor-pointer"
                  style={
                    i === lineIdx
                      ? { background: 'var(--accent)', color: '#FFFFFF' }
                      : { background: 'var(--chip-bg)', color: 'var(--text-secondary)' }
                  }
                >
                  {line.name}
                </button>
              ))}
            </div>
          </div>

          {/* >40 Episode Groups */}
          {groups.length > 1 && (
            <div className="px-4 pt-3 pb-1 shrink-0 flex flex-wrap gap-1.5">
              {groups.map((g, i) => (
                <button
                  key={g.label}
                  type="button"
                  onClick={() => setGroupIdx(i)}
                  className="px-2.5 py-0.5 rounded-full text-[11.5px] font-medium cursor-pointer"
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
          )}

          {/* Episodes Grid */}
          <div className="flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-3 gap-2">
              {visibleEpisodes.map(({ ep, origIndex }) => {
                const isCur = origIndex === epIdx;
                return (
                  <button
                    key={`${ep.url}-${origIndex}`}
                    type="button"
                    title={ep.name}
                    onClick={() => selectEpisode(lineIdx, origIndex)}
                    className={`player-ep-btn ${isCur ? 'current' : ''}`}
                  >
                    {isCur && (
                      <span className="eq-bars">
                        <span />
                        <span />
                        <span />
                      </span>
                    )}
                    <span className="truncate">{ep.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Drawer Footer: Danmaku status */}
          <div
            className="px-4 py-3 flex items-center justify-between gap-2 shrink-0"
            style={{ borderTop: '1px solid var(--border-subtle)', background: 'var(--bg-subcard)' }}
          >
            <div className="min-w-0">
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                弹幕匹配状态
              </div>
              <div className="text-[12px] truncate" style={{ color: 'var(--text-primary)' }}>
                {danmakuMeta
                  ? `${danmakuMeta.source} · ${danmakuMeta.title || ''} (${danmakuMeta.count}条)`
                  : '未加载弹幕'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setMatchModalOpen(true)}
              className="text-[11.5px] font-medium px-2.5 py-1 rounded-full shrink-0 cursor-pointer"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent-text)' }}
            >
              匹配
            </button>
          </div>
        </aside>
      </div>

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
    </main>
  );
}
