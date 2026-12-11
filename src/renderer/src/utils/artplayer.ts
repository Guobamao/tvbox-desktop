import Artplayer from 'artplayer'
import artplayerPluginDanmuku from 'artplayer-plugin-danmuku'
import type { Option as DanmukuOption, Result as DanmukuPlugin } from 'artplayer-plugin-danmuku'
import Hls from 'hls.js'
import type { DanmakuItem, DanmakuSettings, SubtitleTrack } from '@shared/types'
import { createAdFilteringPlaylistLoader, type HlsTimeCut } from '@/utils/hlsAds'
import { isHls } from '@/utils/media'

const hlsTimeCuts = new WeakMap<Artplayer, readonly HlsTimeCut[]>()

export function getHlsTimeCuts(art: Artplayer | null): readonly HlsTimeCut[] {
  return (art && hlsTimeCuts.get(art)) || []
}

/**
 * Artplayer 的构造被播放页（点播）和直播页共用，所以抽到这里。
 * 最容易踩的坑写在下面 createArt 里。
 */

function formatSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s'
  if (bytesPerSec >= 1024 * 1024) return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`
  if (bytesPerSec >= 1024) return `${Math.round(bytesPerSec / 1024)} KB/s`
  return `${Math.round(bytesPerSec)} B/s`
}

/** 给 hls.js 的分片请求带上 Referer：不少 CDN 会校验来源 */
function makeM3u8Loader(
  referer?: string,
  onSpeed?: (bytesPerSec: number) => void,
  onNetworkFallback?: () => boolean,
  adFilter?: { allowTrim: boolean; onFiltered?: (count: number, duration: number) => void }
) {
  return function playM3u8(video: HTMLVideoElement, url: string, art: Artplayer): void {
    const host = art as Artplayer & { hls?: Hls }
    if (host.hls) {
      host.hls.destroy()
      host.hls = undefined
    }
    hlsTimeCuts.delete(art)
    if (Hls.isSupported()) {
      const hls = new Hls({
        ...(adFilter
          ? {
              pLoader: createAdFilteringPlaylistLoader(Hls.DefaultConfig.loader, adFilter.allowTrim, (cuts, count) => {
                hlsTimeCuts.set(art, cuts)
                if (count > 0) {
                  const duration = cuts.reduce((sum, c) => sum + (c.end - c.start), 0)
                  adFilter.onFiltered?.(count, duration)
                }
              })
            }
          : {}),
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        backBufferLength: 30,
        capLevelToPlayerSize: false,
        manifestLoadingTimeOut: 15000,
        // 默认 abrEwmaDefaultEstimate 是 500kbps：多档直播会先从最低档起播，
        // 糊着放好几秒才慢慢往上爬。实测公开 IPTV 的 master 播放列表里
        // 多档的虽然只占少数，但档位差距能到 3 倍（691k–2231k），值得起播就给足。
        abrEwmaDefaultEstimate: 4_000_000,
        // 直播断流大多是短暂丢包，多给几次重试
        manifestLoadingMaxRetry: 3,
        levelLoadingMaxRetry: 4,
        fragLoadingMaxRetry: 4,
        xhrSetup: referer
          ? (xhr): void => {
              try {
                xhr.setRequestHeader('Referer', referer)
              } catch {
                /* 某些环境不允许设置，忽略 */
              }
            }
          : undefined
      })
      hls.loadSource(url)
      hls.attachMedia(video)
      host.hls = hls

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        if (data.levels.length < 2) return
        // 挑分辨率最高的那一档（height 优先，其次码率），而不是简单地取最后一档
        let best = 0
        let bestScore = (data.levels[0].height ?? 0) * 1e6 + (data.levels[0].bitrate ?? 0)
        for (let i = 1; i < data.levels.length; i++) {
          const score = (data.levels[i].height ?? 0) * 1e6 + (data.levels[i].bitrate ?? 0)
          if (score > bestScore) {
            best = i
            bestScore = score
          }
        }
        // 用 nextLevel 而不是 currentLevel：currentLevel 会把 ABR 钉死在这一档，
        // nextLevel 只影响下一片，网速跟不上时 ABR 还能自己降回来。
        if (best > 0) hls.nextLevel = best
      })

      hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
        if (!onSpeed) return
        const stats = data.frag?.stats
        const bytes = stats?.loaded || stats?.total || 0
        const ms = Math.max(1, (stats?.loading?.end || performance.now()) - (stats?.loading?.start || 0))
        if (bytes > 0) onSpeed((bytes * 1000) / ms)
      })

      let recovered = 0
      let fellBack = false
      hls.on(Hls.Events.ERROR, (_event, data) => {
        const code = (data.response as { code?: number } | undefined)?.code
        if (
          !fellBack &&
          onNetworkFallback &&
          data.type === Hls.ErrorTypes.NETWORK_ERROR &&
          (code === 403 || code === 0 || data.fatal)
        ) {
          if (onNetworkFallback()) {
            fellBack = true
            return
          }
        }
        if (!data.fatal) return
        // 直播流断线是常态，先自己救两次，救不回来才告诉用户
        if (recovered < 2) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            recovered++
            hls.startLoad()
            return
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            recovered++
            hls.recoverMediaError()
            return
          }
        }
        art.notice.show = `播放出错：${data.details}`
      })
      art.on('destroy', () => hls.destroy())
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url
    } else {
      art.notice.show = '当前环境不支持 HLS 播放'
    }
  }
}

export interface ArtOptions {
  url: string
  referer?: string
  accent?: string
  poster?: string
  /** 直播源通常没有时长/倍速的意义 */
  live?: boolean
  /** 外挂字幕列表（由主进程本地代理提供，避免 Cookie/CORS 问题） */
  subtitles?: SubtitleTrack[]
  /** 探测到 MKV/HEVC 有声黑屏（videoWidth === 0）时回调 */
  onVideoNoFrame?: () => void
  /** HLS 遭 Chromium TLS/HTTP2/403 拦截时触发，返回 true 表示已接管回退 */
  onHlsNetworkFallback?: () => boolean
  /** 是否开启点播 HLS 广告切片过滤，默认 true */
  filterAds?: boolean
  onHlsAdsFiltered?: (count: number, duration: number) => void
  /** 点播弹幕展示配置（直播不传） */
  danmaku?: {
    items?: DanmakuItem[]
    settings: DanmakuSettings
    onLoaded?: (count: number) => void
    onSettingsChange?: (patch: Partial<DanmakuSettings>) => void
  }
}

function areaToMargin(area: DanmakuSettings['area']): [number, `${number}%`] {
  if (area === 25) return [10, '75%']
  if (area === 75) return [10, '25%']
  if (area === 100) return [10, '5%']
  return [10, '50%']
}

function marginToArea(margin?: DanmukuOption['margin']): DanmakuSettings['area'] | undefined {
  const bottom = margin?.[1]
  if (typeof bottom === 'string' && bottom.endsWith('%')) {
    const pct = Number.parseFloat(bottom)
    if (pct >= 65) return 25
    if (pct >= 38) return 50
    if (pct >= 15) return 75
    return 100
  }
  return undefined
}

/** 运行时向已挂载的 Artplayer 实例注入或切换弹幕列表，不重建视频流 */
export function loadArtDanmaku(art: Artplayer | null, items: DanmakuItem[]): void {
  if (!art) return
  const plugin = (art.plugins as Record<string, unknown>)['artplayerPluginDanmuku'] as
    | DanmukuPlugin
    | undefined
  if (!plugin?.load) return
  // 必须先更新 config 再无参 load()，才会清空旧队列并替换，避免旧弹幕残留叠加
  plugin.config({ danmuku: items })
  void plugin.load()
}

export function createArt(el: HTMLDivElement, opts: ArtOptions): Artplayer {
  const hls = isHls(opts.url)
  const proxyMatch = /^(http:\/\/127\.0\.0\.1:\d+)\/stream\/([a-f0-9]{16,64})(?:\/|$)/i.exec(opts.url)
  const canBoostAudio = Boolean(proxyMatch || hls)
  const BOOST_STORAGE_KEY = 'tvbox_audio_boost'
  const readSavedBoost = (): number => {
    try {
      const n = Number(localStorage.getItem(BOOST_STORAGE_KEY) ?? '4')
      return [1, 2, 4, 6, 8].includes(n) ? n : 4
    } catch {
      return 4
    }
  }
  const initialBoost = readSavedBoost()
  const boostLabel = (v: number): string =>
    v === 1 ? '关闭' : v === 4 ? '电影 (4×)' : `${v}×`
  const firstSub = opts.subtitles?.[0]
  let lastHlsSpeedAt = 0
  let setSpeedText: ((bps: number) => void) | null = null

  const hudBaseStyle: Partial<CSSStyleDeclaration> = {
    position: 'absolute',
    top: '12px',
    padding: '3px 8px',
    borderRadius: '4px',
    background: 'rgba(0, 0, 0, 0.55)',
    color: '#fff',
    fontSize: '12px',
    lineHeight: '1.4',
    fontVariantNumeric: 'tabular-nums',
    pointerEvents: 'none',
    userSelect: 'none',
    zIndex: '40',
    transition: 'opacity 0.2s ease'
  }

  const art = new Artplayer({
    container: el,
    url: opts.url,
    // type / customType / poster / subtitle 都只在有值时才传，避免 Artplayer 校验抛错。
    ...(opts.poster ? { poster: opts.poster } : {}),
    ...(hls
      ? {
          type: 'm3u8' as const,
          customType: {
            m3u8: makeM3u8Loader(
              opts.referer,
              (bps) => {
                lastHlsSpeedAt = Date.now()
                setSpeedText?.(bps)
              },
              opts.onHlsNetworkFallback,
              opts.live || opts.filterAds === false
                ? undefined
                : { allowTrim: !firstSub, onFiltered: opts.onHlsAdsFiltered }
            )
          }
        }
      : {}),
    ...(firstSub
      ? {
          subtitle: {
            url: firstSub.url,
            type: firstSub.format || 'srt',
            encoding: 'utf-8',
            escape: false
          }
        }
      : {}),
    ...(!opts.live && opts.danmaku
      ? {
          plugins: [
            artplayerPluginDanmuku({
              danmuku: opts.danmaku.items ?? [],
              emitter: false,
              visible: opts.danmaku.settings.enabled,
              opacity: opts.danmaku.settings.opacity,
              fontSize: opts.danmaku.settings.fontSize,
              speed: opts.danmaku.settings.speed,
              margin: areaToMargin(opts.danmaku.settings.area),
              antiOverlap: opts.danmaku.settings.antiOverlap,
              modes: opts.danmaku.settings.modes,
              synchronousPlayback: true
            })
          ]
        }
      : {}),
    layers: [
      {
        name: 'hud-resolution',
        html: '',
        style: { ...hudBaseStyle, left: '12px', display: 'none' }
      },
      {
        name: 'hud-speed',
        html: '0 KB/s',
        style: { ...hudBaseStyle, right: '12px' }
      }
    ],
    autoplay: true,
    volume: 1,
    pip: true,
    fullscreen: true,
    fullscreenWeb: true,
    setting: true,
    hotkey: true,
    playbackRate: !opts.live,
    aspectRatio: true,
    miniProgressBar: true,
    airplay: true,
    theme: opts.accent ?? '#2563EB',
    lang: 'zh-CN',
    moreVideoAttr: opts.referer || proxyMatch ? { crossOrigin: 'anonymous' } : {}
  })

  const resEl = art.layers['hud-resolution'] as HTMLElement | undefined
  const speedEl = art.layers['hud-speed'] as HTMLElement | undefined

  setSpeedText = (bps: number): void => {
    if (speedEl) speedEl.textContent = formatSpeed(bps)
  }

  const syncControlVisible = (show: boolean): void => {
    const opacity = show ? '1' : '0'
    if (resEl) resEl.style.opacity = opacity
    if (speedEl) speedEl.style.opacity = opacity
  }
  art.on('control', syncControlVisible)
  syncControlVisible(art.controls.show)

  const updateResolution = (): void => {
    if (!resEl || !art.video) return
    const w = art.video.videoWidth
    const h = art.video.videoHeight
    if (w > 0 && h > 0) {
      resEl.textContent = `${w}×${h}`
      resEl.style.display = 'block'
    }
  }
  art.on('video:loadedmetadata', updateResolution)
  art.on('video:resize', updateResolution)
  art.on('video:canplay', updateResolution)

  // 下载速率采样：本地代理走 /stats/<token> 实时字节差；HLS 由 FRAG_LOADED 推送并在空闲后归零
  let speedTimer: ReturnType<typeof setInterval> | null = null
  if (proxyMatch) {
    const statsUrl = `${proxyMatch[1]}/stats/${proxyMatch[2]}`
    let prevBytes = 0
    let prevAt = Date.now()
    speedTimer = setInterval(() => {
      void fetch(statsUrl, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { bytes?: number } | null) => {
          if (!data || typeof data.bytes !== 'number') return
          const now = Date.now()
          const dt = Math.max(0.2, (now - prevAt) / 1000)
          const delta = Math.max(0, data.bytes - prevBytes)
          prevBytes = data.bytes
          prevAt = now
          setSpeedText?.(delta / dt)
        })
        .catch(() => undefined)
    }, 1000)
  } else if (hls) {
    speedTimer = setInterval(() => {
      if (lastHlsSpeedAt > 0 && Date.now() - lastHlsSpeedAt > 3500) {
        setSpeedText?.(0)
      }
    }, 1000)
  }

  art.on('destroy', () => {
    if (speedTimer) {
      clearInterval(speedTimer)
      speedTimer = null
    }
  })

  // 针对 5.1/7.1 电影在 Chromium 下混音偏小声的问题：在 CORS 安全流（本地代理 / MSE HLS）上
  // 采用「前置高倍增益 + 后置防爆音限幅器」链路，确保小声对白不被提前压缩、大场面不破音。
  if (canBoostAudio && typeof AudioContext !== 'undefined' && art.video) {
    let audioCtx: AudioContext | null = null
    let gainNode: GainNode | null = null
    let limiterNode: DynamicsCompressorNode | null = null
    let currentBoost = initialBoost

    const applyBoost = (val: number): void => {
      currentBoost = val
      try {
        localStorage.setItem(BOOST_STORAGE_KEY, String(val))
      } catch {
        /* 忽略存储受限 */
      }
      if (!audioCtx || !gainNode || !limiterNode) return
      const t = audioCtx.currentTime
      gainNode.gain.setValueAtTime(val, t)
      limiterNode.ratio.setValueAtTime(val > 1 ? 20 : 1, t)
    }

    const ensureAudioGraph = (): void => {
      if (!audioCtx && art.video) {
        try {
          audioCtx = new AudioContext()
          const src = audioCtx.createMediaElementSource(art.video)
          gainNode = audioCtx.createGain()
          limiterNode = audioCtx.createDynamicsCompressor()
          limiterNode.threshold.setValueAtTime(-1.5, audioCtx.currentTime)
          limiterNode.knee.setValueAtTime(2, audioCtx.currentTime)
          limiterNode.attack.setValueAtTime(0.002, audioCtx.currentTime)
          limiterNode.release.setValueAtTime(0.15, audioCtx.currentTime)
          src.connect(gainNode)
          gainNode.connect(limiterNode)
          limiterNode.connect(audioCtx.destination)
          applyBoost(currentBoost)
        } catch {
          audioCtx = null
        }
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => undefined)
      }
    }

    art.on('play', ensureAudioGraph)
    art.on('video:play', ensureAudioGraph)
    art.on('destroy', () => {
      if (audioCtx) {
        void audioCtx.close().catch(() => undefined)
        audioCtx = null
      }
    })

    art.setting.add({
      name: 'audio-boost',
      html: '音量增强',
      tooltip: boostLabel(initialBoost),
      selector: [
        { html: '关闭', value: 1, default: initialBoost === 1 },
        { html: '标准 (2×)', value: 2, default: initialBoost === 2 },
        { html: '电影增强 (4×)', value: 4, default: initialBoost === 4 },
        { html: '强力 (6×)', value: 6, default: initialBoost === 6 },
        { html: '极限 (8×)', value: 8, default: initialBoost === 8 }
      ],
      onSelect(item) {
        const val = Number((item as { value?: number }).value ?? 4)
        ensureAudioGraph()
        applyBoost(val)
        return boostLabel(val)
      }
    })
  }

  if (opts.onVideoNoFrame) {
    art.on('video:loadedmetadata', () => {
      if (art.video && art.video.videoWidth === 0) {
        opts.onVideoNoFrame?.()
      }
    })
  }

  if (!opts.live && opts.danmaku) {
    const { onLoaded, onSettingsChange: onChange } = opts.danmaku
    const bus = art as unknown as { on: (event: string, cb: (arg?: unknown) => void) => void }
    if (onLoaded) {
      bus.on('artplayerPluginDanmuku:loaded', (queue) => {
        if (Array.isArray(queue)) onLoaded(queue.length)
      })
    }
    // 同步用户在播放器内调整的弹幕开关与样式偏好到持久化设置
    if (onChange) {
      bus.on('artplayerPluginDanmuku:hide', () => onChange({ enabled: false }))
      bus.on('artplayerPluginDanmuku:show', () => onChange({ enabled: true }))
      bus.on('artplayerPluginDanmuku:config', (raw) => {
        const cfg = raw as DanmukuOption | undefined
        if (!cfg) return
        const patch: Partial<DanmakuSettings> = {}
        if (typeof cfg.opacity === 'number') patch.opacity = Math.round(cfg.opacity * 100) / 100
        if (typeof cfg.fontSize === 'number') patch.fontSize = Math.round(cfg.fontSize)
        if (typeof cfg.speed === 'number') patch.speed = Math.round(cfg.speed)
        if (typeof cfg.antiOverlap === 'boolean') patch.antiOverlap = cfg.antiOverlap
        if (Array.isArray(cfg.modes)) patch.modes = cfg.modes
        const area = marginToArea(cfg.margin)
        if (area) patch.area = area
        if (Object.keys(patch).length) onChange(patch)
      })
    }
  }
  return art
}
