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
