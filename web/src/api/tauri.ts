import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type {
  AppInfo,
  AppSettings,
  CategoryBucket,
  CategoryPage,
  ConfigSource,
  DanmakuAnimeOption,
  DanmakuLoadResult,
  DanmakuSource,
  FavoriteInput,
  HistoryInput,
  HomeSection,
  LibrarySnapshot,
  NetdiskAccountStatus,
  NetdiskCleanSummary,
  NetdiskImportResult,
  NetdiskPlayResult,
  NetdiskProviderId,
  ParseResult,
  PlayerInfo,
  QrLoginSession,
  QrPollResult,
  SearchOptions,
  SearchProgress,
  SearchResponse,
  Site,
  SourcePresetInfo,
  TestResult,
  ToggleFavoriteResult,
  VodDetail,
} from '@/types';

/** 检测当前是否运行在 Tauri 桌面容器内 */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

const imageProxyCache = new Map<string, string>();

export const api = {
  appInfo: () => invoke<AppInfo>('app_info'),

  // Settings
  settingsGet: () => invoke<AppSettings>('settings_get'),
  settingsSave: (patch: Record<string, unknown>) => invoke<AppSettings>('settings_save', { patch }),

  // Library (Favorites & History)
  libraryGet: () => invoke<LibrarySnapshot>('library_get'),
  favoriteToggle: (input: FavoriteInput) => invoke<ToggleFavoriteResult>('favorite_toggle', { input }),
  favoriteRemove: (key: string) => invoke<void>('favorite_remove', { key }),
  favoritesClear: () => invoke<void>('favorites_clear'),
  historyRecord: (input: HistoryInput) => invoke<void>('history_record', { input }),
  historyRemoveGroup: (key: string) => invoke<void>('history_remove_group', { key }),
  historyClear: () => invoke<void>('history_clear'),

  // Proxy
  proxyRegisterHls: (url: string, headers?: Record<string, string>) =>
    invoke<string>('proxy_register_hls', { url, headers }),
  proxyRegisterStream: (url: string, headers?: Record<string, string>, fileName?: string) =>
    invoke<string>('proxy_register_stream', { url, headers, fileName }),
  proxyImageUrl: async (url: string, referer?: string): Promise<string> => {
    if (!url || !isTauriRuntime()) return url;
    if (url.startsWith('data:') || url.startsWith('http://127.0.0.1:')) return url;
    const cacheKey = `${url}::${referer ?? ''}`;
    const hit = imageProxyCache.get(cacheKey);
    if (hit) return hit;
    try {
      const proxied = await invoke<string>('proxy_image_url', { url, referer });
      imageProxyCache.set(cacheKey, proxied);
      return proxied;
    } catch {
      return url;
    }
  },
  tmdbBackdrop: async (title: string, year?: string): Promise<string | null> => {
    if (!title || !isTauriRuntime()) return null;
    try {
      return await invoke<string | null>('tmdb_backdrop', { title, year });
    } catch {
      return null;
    }
  },

  // Sources & Presets
  sourcesList: () => invoke<ConfigSource[]>('sources_list'),
  sourcesAdd: (url: string, name?: string, kind?: string) =>
    invoke<ConfigSource>('sources_add', { name, url, kind }),
  sourcesUpdate: (id: string, patch: { name?: string; url?: string; enabled?: boolean }) =>
    invoke<ConfigSource>('sources_update', { id, patch }),
  sourcesRemove: (id: string) => invoke<void>('sources_remove', { id }),
  sourcesSync: (id: string) => invoke<ConfigSource | null>('sources_sync', { id }),
  sourcesSyncAll: () => invoke<ConfigSource[]>('sources_sync_all'),
  presetsList: () => invoke<SourcePresetInfo[]>('presets_list'),
  presetsAdd: (id: string) => invoke<ConfigSource>('presets_add', { id }),

  // Sites
  sitesList: () => invoke<Site[]>('sites_list'),
  sitesSetEnabled: (key: string, enabled: boolean) =>
    invoke<void>('sites_set_enabled', { key, enabled }),
  sitesSetManyEnabled: (keys: string[], enabled: boolean) =>
    invoke<void>('sites_set_many_enabled', { keys, enabled }),
  sitesTest: (key: string) => invoke<TestResult>('sites_test', { key }),

  // Search, Home, Category, Detail, Parse
  searchAll: (wd: string, options?: SearchOptions) =>
    invoke<SearchResponse>('search_all', { wd, options }),
  searchCancel: () => invoke<void>('search_cancel'),
  onSearchProgress: (cb: (payload: SearchProgress) => void): Promise<UnlistenFn> =>
    listen<SearchProgress>('search:progress', (ev) => cb(ev.payload)),
  detailGet: (siteKey: string, vodId: string) =>
    invoke<VodDetail>('detail_get', { siteKey, vodId }),
  homeList: (force?: boolean) => invoke<HomeSection[]>('home_list', { force }),
  categoryList: () => invoke<CategoryBucket[]>('category_list'),
  categoryBrowse: (bucket: string, sub?: string, page?: number) =>
    invoke<CategoryPage>('category_browse', { bucket, sub, page }),
  parseResolve: (url: string, siteKey?: string, flag?: string) =>
    invoke<ParseResult>('parse_resolve', { url, siteKey, flag }),

  // External Player
  playerDetect: () => invoke<PlayerInfo[]>('player_detect'),
  playerOpen: (url: string, title?: string, playerPath?: string) =>
    invoke<string>('player_open', { url, title, playerPath }),

  // Danmaku
  danmakuSearch: (keyword: string) => invoke<DanmakuAnimeOption[]>('danmaku_search', { keyword }),
  danmakuLoadEpisode: (params: {
    source: DanmakuSource;
    episodeId: string;
    title?: string;
    episodeTitle?: string;
    animeId?: string;
  }) => invoke<DanmakuLoadResult>('danmaku_load_episode', params),
  danmakuMatch: (params: {
    title?: string;
    epName?: string;
    epIndex?: number;
    animeId?: string;
    source?: DanmakuSource;
  }) => invoke<DanmakuLoadResult>('danmaku_match', params),
  danmakuLoadUrl: (url: string) => invoke<DanmakuLoadResult>('danmaku_load_url', { url }),
  danmakuLoadFile: (filePath: string) => invoke<DanmakuLoadResult>('danmaku_load_file', { filePath }),
  danmakuTest: (apiBase?: string) => invoke<TestResult>('danmaku_test', { apiBase }),

  // Netdisk
  netdiskListAccounts: () => invoke<NetdiskAccountStatus[]>('netdisk_list_accounts'),
  netdiskCheckAccounts: (provider?: NetdiskProviderId) =>
    invoke<NetdiskAccountStatus[]>('netdisk_check_accounts', { provider }),
  netdiskStartQr: (provider: NetdiskProviderId) =>
    invoke<QrLoginSession>('netdisk_start_qr', { provider }),
  netdiskPollQr: (sessionId: string) => invoke<QrPollResult>('netdisk_poll_qr', { sessionId }),
  netdiskCancelQr: (sessionId: string) => invoke<void>('netdisk_cancel_qr', { sessionId }),
  netdiskSetManual: (provider: NetdiskProviderId, credential: string) =>
    invoke<NetdiskAccountStatus>('netdisk_set_manual', { provider, credential }),
  netdiskLogout: (provider: NetdiskProviderId) =>
    invoke<NetdiskAccountStatus[]>('netdisk_logout', { provider }),
  netdiskResolvePlay: (uri: string) => invoke<NetdiskPlayResult>('netdisk_resolve_play', { uri }),
  netdiskCleanCache: (provider?: NetdiskProviderId) =>
    invoke<NetdiskCleanSummary>('netdisk_clean_cache', { provider }),
  netdiskGetCredentialForCopy: (provider: NetdiskProviderId) =>
    invoke<[string, string]>('netdisk_get_credential_for_copy', { provider }),
  netdiskExportData: () => invoke<[unknown, number]>('netdisk_export_data'),
  netdiskImportData: (raw: unknown) => invoke<NetdiskImportResult>('netdisk_import_data', { raw }),

  // Window Controls
  window: {
    minimize: async () => {
      if (isTauriRuntime()) await getCurrentWindow().minimize();
    },
    toggleMaximize: async () => {
      if (isTauriRuntime()) await getCurrentWindow().toggleMaximize();
    },
    isMaximized: async (): Promise<boolean> => {
      if (!isTauriRuntime()) return false;
      return getCurrentWindow().isMaximized();
    },
    onResized: async (cb: () => void): Promise<UnlistenFn> => {
      if (!isTauriRuntime()) return () => {};
      return getCurrentWindow().onResized(() => cb());
    },
    close: async () => {
      if (isTauriRuntime()) await getCurrentWindow().close();
    },
    setAlwaysOnTop: async (alwaysOnTop: boolean) => {
      if (isTauriRuntime()) await getCurrentWindow().setAlwaysOnTop(alwaysOnTop);
    },
    isAlwaysOnTop: async (): Promise<boolean> => {
      if (!isTauriRuntime()) return false;
      return getCurrentWindow().isAlwaysOnTop();
    },
    startDragging: async () => {
      if (isTauriRuntime()) await getCurrentWindow().startDragging();
    },
  },
};
