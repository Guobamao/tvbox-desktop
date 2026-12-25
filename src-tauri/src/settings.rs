//! 应用设置读写模块，负责兼容 1.x `settings.json` 缺失字段并支持嵌套深合并更新

use crate::http::DEFAULT_UA;
use crate::store::Store;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// 应用设置对应的存储集合名（`settings.json`）
const STORE_NAME: &str = "settings";

/// 外部播放器启动命令与首选顺序配置
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPlayerConfig {
    #[serde(default)]
    pub command: String,
    #[serde(default = "default_player_args")]
    pub args: Vec<String>,
    #[serde(default = "default_player_prefer")]
    pub prefer: Vec<String>,
}

fn default_player_args() -> Vec<String> {
    vec!["{url}".to_string()]
}

fn default_player_prefer() -> Vec<String> {
    vec!["PotPlayer".to_string(), "mpv".to_string(), "VLC".to_string()]
}

impl Default for ExternalPlayerConfig {
    fn default() -> Self {
        Self {
            command: String::new(),
            args: default_player_args(),
            prefer: default_player_prefer(),
        }
    }
}

/// 主窗口默认宽高配置
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSizeConfig {
    #[serde(default = "default_win_width")]
    pub width: u32,
    #[serde(default = "default_win_height")]
    pub height: u32,
}

fn default_win_width() -> u32 {
    1440
}

fn default_win_height() -> u32 {
    900
}

impl Default for WindowSizeConfig {
    fn default() -> Self {
        Self {
            width: default_win_width(),
            height: default_win_height(),
        }
    }
}

/// 网盘临时转存目录与播放策略配置
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskSettings {
    #[serde(default = "default_cache_dir_name")]
    pub cache_dir_name: String,
    #[serde(default = "default_max_cache_files")]
    pub max_cache_files: u32,
    #[serde(default = "default_true")]
    pub clean_on_quit: bool,
    #[serde(default = "default_true")]
    pub prefer_transcode_embedded: bool,
}

fn default_cache_dir_name() -> String {
    "TVBoxDesktop_Cache".to_string()
}

fn default_max_cache_files() -> u32 {
    10
}

fn default_true() -> bool {
    true
}

impl Default for NetdiskSettings {
    fn default() -> Self {
        Self {
            cache_dir_name: default_cache_dir_name(),
            max_cache_files: default_max_cache_files(),
            clean_on_quit: true,
            prefer_transcode_embedded: true,
        }
    }
}

/// 弹幕数据源与展示样式配置
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuSettings {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub api_base: String,
    #[serde(default = "default_dm_opacity")]
    pub opacity: f64,
    #[serde(default = "default_dm_font_size")]
    pub font_size: u32,
    #[serde(default = "default_dm_area")]
    pub area: u32,
    #[serde(default = "default_dm_speed")]
    pub speed: u32,
    #[serde(default = "default_true")]
    pub anti_overlap: bool,
    #[serde(default = "default_dm_modes")]
    pub modes: Vec<u8>,
}

fn default_dm_opacity() -> f64 {
    0.8
}
fn default_dm_font_size() -> u32 {
    22
}
fn default_dm_area() -> u32 {
    50
}
fn default_dm_speed() -> u32 {
    7
}
fn default_dm_modes() -> Vec<u8> {
    vec![0, 1, 2]
}

impl Default for DanmakuSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            api_base: String::new(),
            opacity: default_dm_opacity(),
            font_size: default_dm_font_size(),
            area: default_dm_area(),
            speed: default_dm_speed(),
            anti_overlap: true,
            modes: default_dm_modes(),
        }
    }
}

/// 全局应用设置根对象
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_concurrency")]
    pub concurrency: u32,
    #[serde(default = "default_timeout")]
    pub timeout: u32,
    #[serde(default = "default_ua")]
    pub user_agent: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_accent")]
    pub accent: String,
    #[serde(default = "default_density")]
    pub density: String,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default)]
    pub home_sites: Vec<String>,
    #[serde(default)]
    pub external_player: ExternalPlayerConfig,
    #[serde(default)]
    pub window: WindowSizeConfig,
    #[serde(default)]
    pub netdisk: NetdiskSettings,
    #[serde(default)]
    pub danmaku: DanmakuSettings,
    #[serde(default = "default_true")]
    pub filter_ads: bool,
    #[serde(default = "default_true")]
    pub auto_play_next: bool,
}

fn default_concurrency() -> u32 {
    8
}
fn default_timeout() -> u32 {
    20
}
fn default_ua() -> String {
    DEFAULT_UA.to_string()
}
fn default_theme() -> String {
    "system".to_string()
}
fn default_accent() -> String {
    "#3B82F6".to_string()
}
fn default_density() -> String {
    "standard".to_string()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            concurrency: default_concurrency(),
            timeout: default_timeout(),
            user_agent: default_ua(),
            theme: default_theme(),
            accent: default_accent(),
            density: default_density(),
            sidebar_collapsed: false,
            home_sites: Vec::new(),
            external_player: ExternalPlayerConfig::default(),
            window: WindowSizeConfig::default(),
            netdisk: NetdiskSettings::default(),
            danmaku: DanmakuSettings::default(),
            filter_ads: true,
            auto_play_next: true,
        }
    }
}

/// 递归合并 JSON 对象字段，未出现在 `patch` 中的键保持原值
fn merge_object(base: &mut Value, patch: &Value) {
    if let (Some(base_map), Some(patch_map)) = (base.as_object_mut(), patch.as_object()) {
        for (k, v) in patch_map {
            match base_map.get_mut(k) {
                Some(existing) if existing.is_object() && v.is_object() => {
                    merge_object(existing, v);
                }
                _ => {
                    base_map.insert(k.clone(), v.clone());
                }
            }
        }
    }
}

/// 读取应用设置并过滤 `homeSites` 中的空字符串
pub fn get_settings(store: &Store) -> AppSettings {
    let mut settings = store.read(STORE_NAME, AppSettings::default());
    settings.home_sites.retain(|s| !s.is_empty());
    settings
}

/// 将补丁深合并到现有设置后校验并落盘
pub async fn save_settings(store: &Store, patch: Value) -> Result<AppSettings, String> {
    let mut merged = serde_json::to_value(get_settings(store))
        .map_err(|e| format!("序列化设置失败: {e}"))?;
    merge_object(&mut merged, &patch);
    let mut next: AppSettings =
        serde_json::from_value(merged).map_err(|e| format!("无效的设置字段: {e}"))?;
    next.home_sites.retain(|s| !s.is_empty());
    store.write_and_flush(STORE_NAME, &next).await?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn reads_legacy_partial_settings_and_deep_merges_patch() {
        let dir = std::env::temp_dir().join(format!("tvbox-settings-test-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&dir).await.unwrap();
        // 模拟 1.x 老版本缺少 autoPlayNext / filterAds 字段的配置
        tokio::fs::write(
            dir.join("settings.json"),
            r#"{"concurrency": 6, "theme": "dark", "homeSites": ["site_a", ""], "danmaku": {"fontSize": 26}}"#,
        )
        .await
        .unwrap();

        let store = Store::new(dir.clone());
        let s = get_settings(&store);
        assert_eq!(s.concurrency, 6);
        assert_eq!(s.theme, "dark");
        assert_eq!(s.home_sites, vec!["site_a".to_string()]);
        assert_eq!(s.danmaku.font_size, 26);
        assert_eq!(s.danmaku.opacity, 0.8);
        assert!(s.filter_ads);
        assert!(s.auto_play_next);

        let updated = save_settings(&store, json!({ "danmaku": { "speed": 5 }, "autoPlayNext": false }))
            .await
            .unwrap();
        assert_eq!(updated.danmaku.font_size, 26);
        assert_eq!(updated.danmaku.speed, 5);
        assert!(!updated.auto_play_next);

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
