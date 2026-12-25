export type ThemeMode = 'light' | 'dark' | 'system';
export type UiDensity = 'compact' | 'standard' | 'spacious';
export type NetdiskProviderId = 'quark' | 'uc' | 'alipan' | 'baidu' | 'tianyi' | 'pan115';
export type DanmakuSource = 'dandan' | 'tencent' | 'bilibili' | 'iqiyi' | 'youku';

export interface AppInfo {
  version: string;
  arch: string;
  data_dir: string;
  data_dir_exists: boolean;
}

export interface ExternalPlayerConfig {
  command: string;
  args: string[];
  prefer: string[];
}

export interface WindowSizeConfig {
  width: number;
  height: number;
}

export interface NetdiskSettings {
  cacheDirName: string;
  maxCacheFiles: number;
  cleanOnQuit: boolean;
  preferTranscodeEmbedded: boolean;
}

export interface DanmakuSettings {
  enabled: boolean;
  apiBase: string;
  opacity: number;
  fontSize: number;
  area: number;
  speed: number;
  antiOverlap: boolean;
  modes: number[];
}

export interface AppSettings {
  concurrency: number;
  timeout: number;
  userAgent: string;
  theme: ThemeMode;
  accent: string;
  density: UiDensity;
  sidebarCollapsed: boolean;
  homeSites: string[];
  externalPlayer: ExternalPlayerConfig;
  window: WindowSizeConfig;
  netdisk: NetdiskSettings;
  danmaku: DanmakuSettings;
  filterAds: boolean;
  autoPlayNext: boolean;
}

export interface ConfigSource {
  id: string;
  name: string;
  url: string;
  kind: string;
  enabled: boolean;
  lastSync: number;
  siteCount: number;
  liveCount: number;
  parseCount: number;
  notice?: string;
  error?: string;
}

export interface SourcePresetInfo {
  id: string;
  name: string;
  desc: string;
  siteCount: number;
  liveCount: number;
}

export interface Site {
  key: string;
  name: string;
  type: number | string;
  api: string;
  searchable: boolean;
  quickSearch: boolean;
  filterable: boolean;
  playerType: number;
  categories?: string[];
  sourceId: string;
  sourceName: string;
  enabled: boolean;
  health?: number;
  unsupported?: string;
}

export interface TestResult {
  ok: boolean;
  ms: number;
  message: string;
  sample?: string;
}

export interface Vod {
  vod_id: string;
  vod_name: string;
  vod_pic: string;
  vod_remarks: string;
  vod_year: string;
  vod_area: string;
  vod_actor: string;
  vod_director: string;
  type_name: string;
  vod_score: string;
  siteKey: string;
  siteName: string;
  sourceId: string;
}

export interface Episode {
  name: string;
  url: string;
  index: number;
  size?: number;
  provider?: NetdiskProviderId;
}

export interface Line {
  name: string;
  episodes: Episode[];
}

export interface VodDetail {
  vod_id: string;
  vod_name: string;
  vod_pic: string;
  vod_remarks: string;
  vod_year: string;
  vod_area: string;
  vod_actor: string;
  vod_director: string;
  type_name: string;
  vod_score: string;
  vod_content: string;
  siteKey: string;
  siteName: string;
  sourceId: string;
  lines: Line[];
  netdiskNotices?: string[];
}

export interface SiteSearchResult {
  siteKey: string;
  siteName: string;
  ok: boolean;
  ms: number;
  message: string;
  list: Vod[];
}

export interface SearchProgress {
  wd: string;
  done: number;
  total: number;
  result: SiteSearchResult;
}

export interface SearchResponse {
  wd: string;
  ms: number;
  total: number;
  results: SiteSearchResult[];
}

export interface SearchOptions {
  sites?: string[];
  limitPerSite?: number;
  concurrency?: number;
}

export interface CategorySiteIds {
  siteKey: string;
  siteName: string;
  typeIds: string[];
}

export interface CategorySub {
  name: string;
  sites: CategorySiteIds[];
}

export interface CategoryBucket {
  name: string;
  subs: CategorySub[];
}

export interface CategoryPage {
  page: number;
  pageCount: number;
  bucket: string;
  sub: string;
  results: SiteSearchResult[];
}

export interface HomeSection {
  key: string;
  title: string;
  origin: string;
  siteKey?: string;
  siteName?: string;
  items: Vod[];
  error?: string;
}

export interface PlayerInfo {
  name: string;
  path: string;
  source?: string;
}

export interface ParseResult {
  ok: boolean;
  url: string;
  source: string;
  headers?: Record<string, string>;
  message?: string;
}

export interface FavoriteItem {
  siteKey: string;
  siteName: string;
  vodId: string;
  name: string;
  pic?: string;
  remarks?: string;
  score?: string;
  addedAt: number;
}

export interface FavoriteInput {
  siteKey: string;
  siteName: string;
  vodId: string;
  name: string;
  pic?: string;
  remarks?: string;
  score?: string;
}

export interface HistoryItem {
  siteKey: string;
  siteName: string;
  vodId: string;
  name: string;
  pic?: string;
  lineIndex: number;
  epIndex: number;
  epName: string;
  position: number;
  duration: number;
  updatedAt: number;
}

export interface HistoryInput {
  siteKey: string;
  siteName: string;
  vodId: string;
  name: string;
  pic?: string;
  lineIndex: number;
  epIndex: number;
  epName: string;
  position: number;
  duration: number;
}

export interface HistoryGroup {
  key: string;
  name: string;
  pic?: string;
  items: HistoryItem[];
  updatedAt: number;
}

export interface LibrarySnapshot {
  favorites: FavoriteItem[];
  history: HistoryGroup[];
}

export interface ToggleFavoriteResult {
  favorited: boolean;
}

export interface DanmakuItem {
  text: string;
  time: number;
  mode: number;
  color: string;
}

export interface DanmakuEpisodeOption {
  id: string;
  title: string;
  source: DanmakuSource;
}

export interface DanmakuAnimeOption {
  id: string;
  title: string;
  type?: string;
  source: DanmakuSource;
  episodes: DanmakuEpisodeOption[];
}

export interface DanmakuLoadResult {
  ok: boolean;
  source: string;
  title?: string;
  episodeTitle?: string;
  animeId?: string;
  episodeId?: string;
  items: DanmakuItem[];
  error?: string;
}

export interface NetdiskAccountStatus {
  provider: NetdiskProviderId;
  name: string;
  supported: boolean;
  loggedIn: boolean;
  expired: boolean;
  nickname?: string;
  usedBytes?: number;
  totalBytes?: number;
  vipType?: string;
  credentialHint?: string;
  cacheDirName: string;
  cacheFileCount: number;
  checkedAt?: number;
  error?: string;
}

export interface QrLoginSession {
  sessionId: string;
  provider: NetdiskProviderId;
  qrUrl: string;
  qrImageDataUrl: string;
  expiresAt: number;
}

export interface QrPollResult {
  status: string;
  message?: string;
  account?: NetdiskAccountStatus;
}

export interface SubtitleTrack {
  name: string;
  url: string;
  format: string;
}

export interface NetdiskPlayResult {
  url: string;
  transcodeUrl?: string;
  fileName: string;
  fileSize?: number;
  format: string;
  provider: NetdiskProviderId;
  subtitles?: SubtitleTrack[];
}

export interface NetdiskCleanSummary {
  removed: number;
  errors: string[];
}

export interface NetdiskImportResult {
  imported: string[];
  accounts: NetdiskAccountStatus[];
}
