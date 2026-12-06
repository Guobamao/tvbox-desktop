import type { Line } from '@shared/types'

/** 看起来像视频直链的地址；不是直链的大概率得走解析接口或网盘取链 */
export function isDirectMedia(url: string): boolean {
  return /\.(m3u8|mp4|flv|mkv|ts|avi|mov|webm|m4v|rmvb|wmv|mp3|m4a)(\?|#|$)/i.test(url)
}

export function isNetdiskUri(url: string): boolean {
  return /^netdisk:\/\//i.test((url ?? '').trim())
}

export function isHls(url: string): boolean {
  return /\.m3u8(\?|#|$)/i.test(url) || /\/hls\//i.test(url)
}

/**
 * 按画质优先级对详情页线路做稳定排序：
 * 含「原画/4K/蓝光」的排最前，含「智/自动/流畅/转码」的排最后，其余居中。
 */
export function sortLinesByQuality(lines: Line[]): Line[] {
  const rank = (name: string): number => {
    const low = /智|自动|流畅|转码/i.test(name)
    const high = /原画|4K|蓝光/i.test(name)
    if (high && !low) return 0
    if (low) return 2
    return 1
  }
  return [...lines].sort((a, b) => rank(a.name) - rank(b.name))
}

/**
 * 挑一条默认线路：优先第一条「能直接播或已解析为网盘剧集」的线路。
 */
export function pickPlayableLine(lines: Line[]): number {
  if (!lines.length) return 0
  const index = lines.findIndex(
    (l) => l.episodes.length > 0 && (isDirectMedia(l.episodes[0].url) || isNetdiskUri(l.episodes[0].url))
  )
  return index >= 0 ? index : 0
}
