//! 应用装配入口：初始化全局状态（存储、HTTP 客户端、本地代理）并注册 Tauri IPC 命令

pub mod hls_ads;
pub mod http;
pub mod library;
pub mod proxy;
pub mod settings;
pub mod store;

use hls_ads::FilteredPlaylist;
use http::HttpClient;
use library::{FavoriteInput, HistoryInput, LibrarySnapshot, ToggleFavoriteResult};
use proxy::LocalProxy;
use serde::Serialize;
use serde_json::Value;
use settings::AppSettings;
use std::collections::HashMap;
use std::path::PathBuf;
use store::Store;
use tauri::State;

/// 挂载在 Tauri 上的全局共享应用状态
pub struct AppState {
    pub store: Store,
    pub http: HttpClient,
    pub proxy: LocalProxy,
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
    settings::save_settings(&state.store, patch).await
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
        ])
        .run(tauri::generate_context!())
        .expect("启动 TVBox Desktop 失败");
}
