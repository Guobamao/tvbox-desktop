import type { HistoryItem, VodDetail } from '@/types';

export interface AccentOption {
  name: string;
  hex: string;
  rgb: string;
  textDark: string;
}

export const ACCENT_PALETTE: AccentOption[] = [
  { name: '冰蓝', hex: '#3B82F6', rgb: '59, 130, 246', textDark: '#60A5FA' },
  { name: '极光靛', hex: '#6366F1', rgb: '99, 102, 241', textDark: '#818CF8' },
  { name: '青岚', hex: '#0EA5E9', rgb: '14, 165, 233', textDark: '#38BDF8' },
  { name: '翠玉', hex: '#10B981', rgb: '16, 185, 129', textDark: '#34D399' },
  { name: '琥珀', hex: '#F59E0B', rgb: '245, 158, 11', textDark: '#FBBF24' },
  { name: '绯红', hex: '#F43F5E', rgb: '244, 63, 94', textDark: '#FB7185' },
];

export function resolveAccent(hex?: string): AccentOption {
  const target = (hex || '').trim().toUpperCase();
  return ACCENT_PALETTE.find((a) => a.hex.toUpperCase() === target) ?? ACCENT_PALETTE[0];
}

export interface EpisodeGroup<T> {
  label: string;
  items: { ep: T; origIndex: number }[];
}

/** 超过 40 集自动按 40 集一组切分，同步支持正序与倒序 */
export function buildEpisodeGroups<T>(episodes: T[], reversed: boolean, chunkSize = 40): EpisodeGroup<T>[] {
  const total = episodes.length;
  const ordered = episodes.map((ep, origIndex) => ({ ep, origIndex }));
  if (reversed) ordered.reverse();

  if (total <= chunkSize) {
    return [{ label: `1–${total}`, items: ordered }];
  }

  const groups: EpisodeGroup<T>[] = [];
  for (let i = 0; i < ordered.length; i += chunkSize) {
    const slice = ordered.slice(i, i + chunkSize);
    const first = slice[0].origIndex + 1;
    const last = slice[slice.length - 1].origIndex + 1;
    groups.push({ label: `${first}–${last}`, items: slice });
  }
  return groups;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatRelativeTime(timestampMs: number): string {
  if (!timestampMs) return '';
  const diff = Math.max(0, Date.now() - timestampMs);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(timestampMs).toLocaleDateString('zh-CN');
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toFixed(value >= 100 || idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export const COMPLETED_RATIO_THRESHOLD = 0.95;
export const COMPLETED_REMAINING_SEC = 60;

export interface WatchState {
  validDuration: boolean;
  progressPct: number;
  remainingSec: number;
  epCompleted: boolean;
  seriesCompleted: boolean;
  nextEp: { lineIndex: number; epIndex: number; epName: string } | null;
}

export function analyzeWatchState(item: HistoryItem, detail?: VodDetail | null): WatchState {
  const duration = Number.isFinite(item.duration) && item.duration > 0 ? item.duration : 0;
  const rawPos = Number.isFinite(item.position) ? item.position : 0;
  const validDuration = duration > 0;
  const clampedPos = validDuration ? Math.max(0, Math.min(rawPos, duration)) : Math.max(0, rawPos);
  const remainingSec = validDuration ? Math.max(0, duration - clampedPos) : 0;
  const progressPct = validDuration ? Math.min(100, Math.round((clampedPos / duration) * 100)) : 0;

  const epCompleted =
    validDuration &&
    (clampedPos / duration >= COMPLETED_RATIO_THRESHOLD || remainingSec <= COMPLETED_REMAINING_SEC);

  let nextEp: WatchState['nextEp'] = null;
  let seriesCompleted = epCompleted;

  if (epCompleted && detail && detail.lines.length > 0) {
    const lineIdx = item.lineIndex >= 0 && item.lineIndex < detail.lines.length ? item.lineIndex : 0;
    const eps = detail.lines[lineIdx]?.episodes || [];
    if (item.epIndex >= 0 && item.epIndex + 1 < eps.length) {
      const next = eps[item.epIndex + 1];
      nextEp = { lineIndex: lineIdx, epIndex: item.epIndex + 1, epName: next.name };
      seriesCompleted = false;
    } else if (eps.length > 0 && item.epIndex < eps.length - 1) {
      seriesCompleted = false;
    }
  }

  return {
    validDuration,
    progressPct,
    remainingSec,
    epCompleted,
    seriesCompleted,
    nextEp,
  };
}

export function formatRemainingMinutes(remainingSec: number): string {
  const mins = Math.max(1, Math.ceil(remainingSec / 60));
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `剩余 ${h} 小时 ${m} 分钟` : `剩余 ${h} 小时`;
  }
  return `剩余 ${mins} 分钟`;
}

export function cleanEpisodeLabel(raw?: string): string {
  if (!raw) return '正片';
  const s = raw.trim();
  if (!s) return '正片';
  const epMatch = s.match(/(?:第\s*(\d+)\s*[集话期]|[Ee][Pp]?\.?\s*(\d{1,4})\b)/);
  if (epMatch) {
    const num = epMatch[1] || epMatch[2];
    return `第${num.padStart(2, '0')}集`;
  }
  const cleaned = s
    .replace(/\[[^\]]*?\b(?:GB|MB|KB|TB|4K|1080P|720P|HDR|BD|WEB|H\.?26[45]|HEVC)[^\]]*?\]/gi, '')
    .replace(/\b(?:\d{4}|IMAX|BluRay|BD|BDRip|WEB-DL|WEBRip|HDTV|1080p|2160p|720p|x264|x265|HEVC|HDR10?|DV|AAC|DDP\d\.\d|Atmos)\b/gi, '')
    .replace(/\.(?:mkv|mp4|avi|ts|rmvb|mov)$/i, '')
    .replace(/[\[\]()（）._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /原声|正片|国语|粤语|中字|特效|未删减/i.test(cleaned)) {
    return '正片';
  }
  return cleaned.length > 10 ? '正片' : cleaned;
}
