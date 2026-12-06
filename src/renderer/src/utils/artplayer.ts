import Artplayer from 'artplayer'
import Hls from 'hls.js'
import type { SubtitleTrack } from '@shared/types'
import { isHls } from '@/utils/media'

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
function makeM3u8Loader(referer?: string, onSpeed?: (bytesPerSec: number) => void) {
  return function playM3u8(video: HTMLVideoElement, url: string, art: Artplayer): void {
    const host = art as Artplayer & { hls?: Hls }
    if (host.hls) {
      host.hls.destroy()
      host.hls = undefined
    }
    if (Hls.isSupported()) {
      const hls = new Hls({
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
      hls.on(Hls.Events.ERROR, (_event, data) => {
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
}

export function createArt(el: HTMLDivElement, opts: ArtOptions): Artplayer {
  const hls = isHls(opts.url)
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
            m3u8: makeM3u8Loader(opts.referer, (bps) => {
              lastHlsSpeedAt = Date.now()
              setSpeedText?.(bps)
            })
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
    volume: 0.8,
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
    moreVideoAttr: opts.referer ? { crossOrigin: 'anonymous' } : {}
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
  const proxyMatch = /^(http:\/\/127\.0\.0\.1:\d+)\/stream\/([a-f0-9]{16,64})(?:\/|$)/i.exec(opts.url)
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

  if (opts.onVideoNoFrame) {
    art.on('video:loadedmetadata', () => {
      if (art.video && art.video.videoWidth === 0) {
        opts.onVideoNoFrame?.()
      }
    })
  }
  return art
}
