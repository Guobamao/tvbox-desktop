export interface DanmakuMeta {
  source: string;
  title?: string;
  episodeTitle?: string;
  animeId?: string;
  episodeId?: string;
  count: number;
}

export type DrawerTab = 'episodes' | 'danmaku' | 'lines';
export type ActivePopover = 'settings' | 'speed' | null;
export type AudioBoostMode = 'auto' | 1 | 2 | 4 | 6 | 8;

export const AUDIO_BOOST_STORAGE_KEY = 'tvbox_audio_boost';
export const AUDIO_BOOST_OPTIONS: Array<{ value: AudioBoostMode; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 1, label: '关闭' },
  { value: 2, label: '2×' },
  { value: 4, label: '4×' },
  { value: 6, label: '6×' },
  { value: 8, label: '8×' },
];

export function readSavedAudioBoost(): AudioBoostMode {
  try {
    const raw = localStorage.getItem(AUDIO_BOOST_STORAGE_KEY);
    if (!raw || raw === 'auto') return 'auto';
    const n = Number(raw);
    return n === 1 || n === 2 || n === 4 || n === 6 || n === 8 ? n : 'auto';
  } catch {
    return 'auto';
  }
}

export function audioBoostLabel(mode: AudioBoostMode): string {
  if (mode === 'auto') return '自动';
  if (mode === 1) return '关闭';
  if (mode === 4) return '电影 4×';
  return `${mode}×`;
}

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
export const IDLE_HIDE_MS = 3000;
export const SEEK_STEP_SEC = 5;
export const VOL_STEP = 0.05;
export const LONG_PRESS_MS = 300;
export const TEMP_BOOST_RATE = 3;

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 KB/s';
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return '0 KB/s';
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"]'));
}
