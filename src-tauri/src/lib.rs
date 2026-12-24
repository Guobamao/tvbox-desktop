//! 应用装配入口：初始化全局状态并注册 Tauri IPC 命令

pub mod category;
pub mod cms;
pub mod config;
pub mod detail;
pub mod hls_ads;
pub mod home;
pub mod html_rules;
pub mod http;
pub mod library;
pub mod parse;
pub mod player;
pub mod presets;
pub mod proxy;
pub mod search;
pub mod settings;
pub mod sites;
pub mod sources;
pub mod spider;
pub mod store;
pub mod types;

use category::CategoryCache;
use hls_ads::FilteredPlaylist;
use home::HomeCache;
use http::HttpClient;
use library::{FavoriteInput, HistoryInput, LibrarySnapshot, ToggleFavoriteResult};
use proxy::LocalProxy;
use search::SearchCoordinator;
use serde::Serialize;
use serde_json::Value;
use settings::AppSettings;
use sources::{SourceManager, SourcePatch};
use spider::DomainPool;
use std::collections::HashMap;
use std::path::PathBuf;
use store::Store;
use tauri::{AppHandle, Emitter, State};
use types::{
    CategoryBucket, CategoryPage, ConfigSource, HomeSection, ParseResult, PlayerInfo,
    SearchOptions, SearchProgress, SearchResponse, Site, SourcePresetInfo, TestResult, VodDetail,
};

/// 挂载在 Tauri 上的全局共享应用状态
pub struct AppState {
    pub store: Store,
    pub http: HttpClient,
    pub proxy: LocalProxy,
    pub sources: SourceManager,
    pub domains: DomainPool,
    pub search: SearchCoordinator,
    pub home_cache: HomeCache,
    pub category_cache: CategoryCache,
    pub data_dir: PathBuf,
}

/// 返回给前端的应用版本与便携数据目录信息
#[derive(Serialize)]
struct AppInfo {
    version: String,
    arch: String,
    data_dir: String,
    data_dir_exists: bool,
}

/// 解析便携数据目录（开发态取工作目录下 `data/`，打包后取 exe 同级 `data/`）
fn resolve_data_dir() -> PathBuf {
    let base = if cfg!(debug_assertions) {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
    } else {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_else(|| PathBuf::from("."))
    };
    base.join("data")
}

/// 清空首页与分类缓存
fn invalidate_vod_caches(state: &AppState) {
    state.home_cache.clear();
    state.category_cache.clear();
}

/// 返回应用版本、架构与便携数据目录状态
#[tauri::command]
fn app_info(state: State<'_, AppState>) -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        arch: std::env::consts::ARCH.to_string(),
        data_dir_exists: state.data_dir.exists(),
        data_dir: state.data_dir.to_string_lossy().to_string(),
    }
}

/// 读取当前应用设置（缺省字段自动补默认值）
#[tauri::command]
fn settings_get(state: State<'_, AppState>) -> AppSettings {
    settings::get_settings(&state.store)
}

/// 深合并并持久化应用设置补丁
#[tauri::command]
async fn settings_save(state: State<'_, AppState>, patch: Value) -> Result<AppSettings, String> {
    let next = settings::save_settings(&state.store, patch).await?;
    invalidate_vod_caches(&state);
    Ok(next)
}

/// 获取收藏列表与按剧名分组后的观看历史
#[tauri::command]
fn library_get(state: State<'_, AppState>) -> LibrarySnapshot {
    library::get_library(&state.store)
}

/// 切换指定影片的收藏状态
#[tauri::command]
async fn favorite_toggle(
    state: State<'_, AppState>,
    input: FavoriteInput,
) -> Result<ToggleFavoriteResult, String> {
    library::toggle_favorite(&state.store, input).await
}

/// 按 `siteKey::vodId` 移除单条收藏
#[tauri::command]
async fn favorite_remove(state: State<'_, AppState>, key: String) -> Result<(), String> {
    library::remove_favorite(&state.store, &key).await
}

/// 清空全部收藏记录
#[tauri::command]
async fn favorites_clear(state: State<'_, AppState>) -> Result<(), String> {
    library::clear_favorites(&state.store).await
}

/// 写入或更新一条观看历史进度
#[tauri::command]
async fn history_record(state: State<'_, AppState>, input: HistoryInput) -> Result<(), String> {
    library::record_history(&state.store, input).await
}

/// 按归一化剧名删除该剧在所有来源下的观看记录
#[tauri::command]
async fn history_remove_group(state: State<'_, AppState>, key: String) -> Result<(), String> {
    library::remove_history_group(&state.store, &key).await
}

/// 清空全部观看历史
#[tauri::command]
async fn history_clear(state: State<'_, AppState>) -> Result<(), String> {
    library::clear_history(&state.store).await
}

/// 注册 HLS 代理令牌并返回本机回环播放地址
#[tauri::command]
async fn proxy_register_hls(
    state: State<'_, AppState>,
    url: String,
    headers: Option<HashMap<String, String>>,
) -> Result<String, String> {
    state
        .proxy
        .register_hls(url, headers.unwrap_or_default(), None)
        .await
}

/// 注册直链媒体流代理令牌并返回本机回环地址
#[tauri::command]
async fn proxy_register_stream(
    state: State<'_, AppState>,
    url: String,
    headers: Option<HashMap<String, String>>,
    file_name: Option<String>,
) -> Result<String, String> {
    state
        .proxy
        .register_stream(url, headers.unwrap_or_default(), file_name, None)
        .await
}

/// 生成带可选 `Referer` 的本地图片代理地址
#[tauri::command]
async fn proxy_image_url(
    state: State<'_, AppState>,
    url: String,
    referer: Option<String>,
) -> Result<String, String> {
    state.proxy.image_url(&url, referer.as_deref()).await
}

/// 执行 M3U8 插播广告过滤并返回改写后的播放列表与时间裁剪区间
#[tauri::command]
async fn hls_filter_playlist(
    state: State<'_, AppState>,
    playlist: String,
    base_url: String,
    allow_trim: bool,
) -> Result<FilteredPlaylist, String> {
    Ok(hls_ads::filter_hls_playlist(state.http.inner(), &playlist, &base_url, allow_trim).await)
}

/// 列出全部配置订阅源
#[tauri::command]
fn sources_list(state: State<'_, AppState>) -> Vec<ConfigSource> {
    state.sources.list_with_store(&state.store)
}

/// 添加远程或本地配置订阅源
#[tauri::command]
async fn sources_add(
    state: State<'_, AppState>,
    name: Option<String>,
    url: String,
    kind: Option<String>,
) -> Result<ConfigSource, String> {
    let added = state.sources.add(&state.store, name, url, kind).await?;
    invalidate_vod_caches(&state);
    Ok(added)
}

/// 修改配置源名称、地址或启用状态
#[tauri::command]
async fn sources_update(
    state: State<'_, AppState>,
    id: String,
    patch: SourcePatch,
) -> Result<ConfigSource, String> {
    let updated = state.sources.update(&state.store, &id, patch).await?;
    invalidate_vod_caches(&state);
    Ok(updated)
}

/// 删除指定配置源
#[tauri::command]
async fn sources_remove(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.sources.remove(&state.store, &id).await?;
    invalidate_vod_caches(&state);
    Ok(())
}

/// 同步单个配置源并刷新相关缓存
#[tauri::command]
async fn sources_sync(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<ConfigSource>, String> {
    let res = state
        .sources
        .sync_source(&state.store, &state.http, &id, false)
        .await?;
    invalidate_vod_caches(&state);
    Ok(res)
}

/// 顺序同步全部已启用配置源
#[tauri::command]
async fn sources_sync_all(state: State<'_, AppState>) -> Result<Vec<ConfigSource>, String> {
    let res = state
        .sources
        .sync_all(&state.store, &state.http, true)
        .await?;
    invalidate_vod_caches(&state);
    Ok(res)
}

/// 列出内置订阅模板
#[tauri::command]
fn presets_list() -> Vec<SourcePresetInfo> {
    presets::list_presets()
}

/// 添加指定内置订阅模板为本地配置源
#[tauri::command]
async fn presets_add(state: State<'_, AppState>, id: String) -> Result<ConfigSource, String> {
    let added = presets::add_preset(&state.sources, &state.store, &id).await?;
    invalidate_vod_caches(&state);
    Ok(added)
}

/// 汇总全部启用配置源中的站点列表
#[tauri::command]
fn sites_list(state: State<'_, AppState>) -> Vec<Site> {
    sites::get_sites(&state.sources, &state.domains, &state.store)
}

/// 更新单个站点的启用状态
#[tauri::command]
async fn sites_set_enabled(
    state: State<'_, AppState>,
    key: String,
    enabled: bool,
) -> Result<(), String> {
    sites::set_site_enabled(&state.store, &key, enabled).await?;
    invalidate_vod_caches(&state);
    Ok(())
}

/// 批量更新多个站点的启用状态
#[tauri::command]
async fn sites_set_many_enabled(
    state: State<'_, AppState>,
    keys: Vec<String>,
    enabled: bool,
) -> Result<(), String> {
    sites::set_sites_enabled(&state.store, &keys, enabled).await?;
    invalidate_vod_caches(&state);
    Ok(())
}

/// 测试指定站点连通性与解析规则可用性
#[tauri::command]
async fn sites_test(state: State<'_, AppState>, key: String) -> Result<TestResult, String> {
    Ok(sites::test_site(&state.sources, &state.domains, &state.store, &state.http, &key).await)
}

/// 发起多站点聚合搜索并通过 `search:progress` 事件实时回报单站结果
#[tauri::command]
async fn search_all(
    app: AppHandle,
    state: State<'_, AppState>,
    wd: String,
    options: Option<SearchOptions>,
) -> Result<SearchResponse, String> {
    let kw = wd.trim().to_string();
    let kw_ev = kw.clone();
    Ok(search::search_all(
        &state.search,
        &state.sources,
        &state.domains,
        &state.store,
        &state.http,
        &kw,
        options.unwrap_or_default(),
        move |result, done, total| {
            let _ = app.emit(
                "search:progress",
                SearchProgress {
                    wd: kw_ev.clone(),
                    done,
                    total,
                    result,
                },
            );
        },
    )
    .await)
}

/// 取消当前正在进行的聚合搜索
#[tauri::command]
fn search_cancel(state: State<'_, AppState>) {
    state.search.cancel();
}

/// 获取指定站点影片详情及播放线路
#[tauri::command]
async fn detail_get(
    state: State<'_, AppState>,
    site_key: String,
    vod_id: String,
) -> Result<VodDetail, String> {
    detail::get_vod_detail(
        &state.sources,
        &state.domains,
        &state.store,
        &state.http,
        &site_key,
        &vod_id,
    )
    .await
}

/// 获取当前首页来源的推荐内容位
#[tauri::command]
async fn home_list(state: State<'_, AppState>, force: Option<bool>) -> Result<Vec<HomeSection>, String> {
    Ok(home::list_home_sections(
        &state.home_cache,
        &state.sources,
        &state.domains,
        &state.store,
        &state.http,
        force.unwrap_or(false),
    )
    .await)
}

/// 获取当前首页来源的分类目录树
#[tauri::command]
async fn category_list(state: State<'_, AppState>) -> Result<Vec<CategoryBucket>, String> {
    Ok(category::list_categories(
        &state.category_cache,
        &state.sources,
        &state.domains,
        &state.store,
        &state.http,
    )
    .await)
}

/// 按大类、子分类与页码浏览分类内容
#[tauri::command]
async fn category_browse(
    state: State<'_, AppState>,
    bucket: String,
    sub: Option<String>,
    page: Option<usize>,
) -> Result<CategoryPage, String> {
    category::browse_category(
        &state.category_cache,
        &state.sources,
        &state.domains,
        &state.store,
        &state.http,
        &bucket,
        sub.as_deref().unwrap_or(""),
        page.unwrap_or(1),
    )
    .await
}

/// 将剧集原始地址解析为可直接播放的流地址
#[tauri::command]
async fn parse_resolve(
    state: State<'_, AppState>,
    url: String,
    site_key: Option<String>,
    flag: Option<String>,
) -> Result<ParseResult, String> {
    Ok(parse::resolve_play_url(
        &state.sources,
        &state.domains,
        &state.store,
        &state.http,
        &url,
        site_key.as_deref(),
        flag.as_deref(),
    )
    .await)
}

/// 探测本机已安装的外部播放器列表
#[tauri::command]
fn player_detect(state: State<'_, AppState>) -> Vec<PlayerInfo> {
    player::detect_players(&state.store)
}

/// 使用外部播放器安全拉起指定播放地址
#[tauri::command]
fn player_open(
    state: State<'_, AppState>,
    url: String,
    title: Option<String>,
) -> Result<String, String> {
    player::open_in_player(&state.store, &url, title.as_deref())
}

/// 构建并运行 Tauri 2 应用实例
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let data_dir = resolve_data_dir();
    let http = HttpClient::new();
    let proxy = LocalProxy::new(http.inner().clone());
    let store = Store::new(data_dir.clone());
    tauri::Builder::default()
        .manage(AppState {
            store,
            http,
            proxy,
            sources: SourceManager::new(),
            domains: DomainPool::new(),
            search: SearchCoordinator::new(),
            home_cache: HomeCache::new(),
            category_cache: CategoryCache::new(),
            data_dir,
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            settings_get,
            settings_save,
            library_get,
            favorite_toggle,
            favorite_remove,
            favorites_clear,
            history_record,
            history_remove_group,
            history_clear,
            proxy_register_hls,
            proxy_register_stream,
            proxy_image_url,
            hls_filter_playlist,
            sources_list,
            sources_add,
            sources_update,
            sources_remove,
            sources_sync,
            sources_sync_all,
            presets_list,
            presets_add,
            sites_list,
            sites_set_enabled,
            sites_set_many_enabled,
            sites_test,
            search_all,
            search_cancel,
            detail_get,
            home_list,
            category_list,
            category_browse,
            parse_resolve,
            player_detect,
            player_open,
        ])
        .run(tauri::generate_context!())
        .expect("启动 TVBox Desktop 失败");
}
