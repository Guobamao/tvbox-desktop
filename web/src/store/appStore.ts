import { create } from 'zustand';
import { api, isTauriRuntime } from '@/api/tauri';
import type {
  AppInfo,
  AppSettings,
  ConfigSource,
  LibrarySnapshot,
  Site,
  SiteSearchResult,
  ThemeMode,
  UiDensity,
} from '@/types';
import { resolveAccent } from '@/utils/media';

export interface ConfirmDialogState {
  open: boolean;
  title: string;
  desc: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: (() => void | Promise<void>) | null;
}

export interface SearchCacheState {
  keyword: string;
  siteFilter: string;
  sortBy: 'match' | '4k' | 'latest';
  searching: boolean;
  done: number;
  total: number;
  results: SiteSearchResult[];
  history: string[];
}

export interface PlayerHeaderInfo {
  title: string;
  lineName: string;
}

interface AppStoreState {
  initialized: boolean;
  appInfo: AppInfo | null;
  settings: AppSettings;
  library: LibrarySnapshot;
  sources: ConfigSource[];
  sites: Site[];
  pinned: boolean;
  toast: string | null;
  confirm: ConfirmDialogState;
  playerHeader: PlayerHeaderInfo | null;
  searchState: SearchCacheState;

  init: () => Promise<void>;
  refreshLibrary: () => Promise<void>;
  refreshSourcesAndSites: () => Promise<void>;
  updateSettings: (patch: Record<string, unknown>) => Promise<void>;
  togglePin: () => Promise<void>;
  showToast: (msg: string) => void;
  openConfirm: (opts: Omit<ConfirmDialogState, 'open'>) => void;
  closeConfirm: () => void;
  setPlayerHeader: (info: PlayerHeaderInfo | null) => void;
  setSearchState: (patch: Partial<SearchCacheState>) => void;
  addSearchHistory: (term: string) => void;
  clearSearchHistory: () => void;
}

const DEFAULT_SETTINGS: AppSettings = {
  concurrency: 8,
  timeout: 20,
  userAgent: '',
  theme: 'system',
  accent: '#3B82F6',
  density: 'standard',
  sidebarCollapsed: false,
  homeSites: [],
  externalPlayer: { command: '', args: ['{url}'], prefer: ['PotPlayer', 'mpv', 'VLC'] },
  window: { width: 1280, height: 800 },
  netdisk: {
    cacheDirName: 'TVBoxDesktop_Cache',
    maxCacheFiles: 10,
    cleanOnQuit: true,
    preferTranscodeEmbedded: false,
  },
  danmaku: {
    enabled: true,
    apiBase: '',
    opacity: 0.8,
    fontSize: 22,
    area: 50,
    speed: 7,
    antiOverlap: true,
    modes: [0, 1, 2],
  },
  filterAds: true,
  autoPlayNext: true,
};

const SEARCH_HISTORY_KEY = 'tvbox_v2_search_history';

function loadSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string').slice(0, 12) : [];
  } catch {
    return [];
  }
}

export function applyVisualTheme(theme: ThemeMode, accentHex: string, density: UiDensity) {
  const root = document.documentElement;
  const resolved =
    theme === 'system'
      ? window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark'
      : theme;
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-density', density || 'standard');

  const sw = resolveAccent(accentHex);
  root.style.setProperty('--accent', sw.hex);
  root.style.setProperty('--accent-rgb', sw.rgb);
  root.style.setProperty('--accent-text', resolved === 'light' ? sw.hex : sw.textDark);
}

let toastTimer: number | null = null;

export const useAppStore = create<AppStoreState>((set, get) => ({
  initialized: false,
  appInfo: null,
  settings: DEFAULT_SETTINGS,
  library: { favorites: [], history: [] },
  sources: [],
  sites: [],
  pinned: false,
  toast: null,
  confirm: { open: false, title: '', desc: '', onConfirm: null },
  playerHeader: null,
  searchState: {
    keyword: '',
    siteFilter: '全部',
    sortBy: 'match',
    searching: false,
    done: 0,
    total: 0,
    results: [],
    history: loadSearchHistory(),
  },

  init: async () => {
    if (!isTauriRuntime()) {
      applyVisualTheme(DEFAULT_SETTINGS.theme, DEFAULT_SETTINGS.accent, DEFAULT_SETTINGS.density);
      set({ initialized: true });
      return;
    }
    try {
      const [info, settings, library, sources, sites, pinned] = await Promise.all([
        api.appInfo(),
        api.settingsGet(),
        api.libraryGet(),
        api.sourcesList(),
        api.sitesList(),
        api.window.isAlwaysOnTop().catch(() => false),
      ]);
      applyVisualTheme(settings.theme, settings.accent, settings.density);
      set({ initialized: true, appInfo: info, settings, library, sources, sites, pinned });
    } catch (err) {
      applyVisualTheme(DEFAULT_SETTINGS.theme, DEFAULT_SETTINGS.accent, DEFAULT_SETTINGS.density);
      set({ initialized: true });
      get().showToast(`初始化失败：${String(err)}`);
    }
  },

  refreshLibrary: async () => {
    if (!isTauriRuntime()) return;
    try {
      const library = await api.libraryGet();
      set({ library });
    } catch {
      // ignore transient error
    }
  },

  refreshSourcesAndSites: async () => {
    if (!isTauriRuntime()) return;
    try {
      const [sources, sites] = await Promise.all([api.sourcesList(), api.sitesList()]);
      set({ sources, sites });
    } catch {
      // ignore transient error
    }
  },

  updateSettings: async (patch) => {
    if (!isTauriRuntime()) {
      const merged = { ...get().settings, ...patch } as AppSettings;
      applyVisualTheme(merged.theme, merged.accent, merged.density);
      set({ settings: merged });
      return;
    }
    const next = await api.settingsSave(patch);
    applyVisualTheme(next.theme, next.accent, next.density);
    set({ settings: next });
  },

  togglePin: async () => {
    const next = !get().pinned;
    try {
      await api.window.setAlwaysOnTop(next);
      set({ pinned: next });
      get().showToast(next ? '已开启窗口置顶' : '已取消窗口置顶');
    } catch (err) {
      get().showToast(`置顶切换失败：${String(err)}`);
    }
  },

  showToast: (msg) => {
    if (toastTimer) window.clearTimeout(toastTimer);
    set({ toast: msg });
    toastTimer = window.setTimeout(() => {
      set({ toast: null });
      toastTimer = null;
    }, 2400);
  },

  openConfirm: (opts) => set({ confirm: { ...opts, open: true } }),
  closeConfirm: () => set({ confirm: { open: false, title: '', desc: '', onConfirm: null } }),
  setPlayerHeader: (info) => set({ playerHeader: info }),

  setSearchState: (patch) =>
    set((s) => ({ searchState: { ...s.searchState, ...patch } })),

  addSearchHistory: (term) => {
    const clean = term.trim();
    if (!clean) return;
    const next = [clean, ...get().searchState.history.filter((x) => x !== clean)].slice(0, 12);
    try {
      localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
    } catch {
      // ignore storage quota
    }
    set((s) => ({ searchState: { ...s.searchState, history: next } }));
  },

  clearSearchHistory: () => {
    try {
      localStorage.removeItem(SEARCH_HISTORY_KEY);
    } catch {
      // ignore
    }
    set((s) => ({ searchState: { ...s.searchState, history: [] } }));
  },
}));
