//! 收藏与观看历史管理模块，维护 `favorites.json` / `history.json` 并按剧名归一化分组

use crate::store::Store;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};
use unicode_normalization::UnicodeNormalization;

/// 收藏记录对应的存储集合名（`favorites.json`）
const FAVORITES: &str = "favorites";
/// 观看历史对应的存储集合名（`history.json`）
const HISTORY: &str = "history";
/// 观看历史最多保留的条目数，超出后按时间裁剪最旧记录
const MAX_HISTORY: usize = 200;

/// 获取当前 Unix 时间戳（毫秒）
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 生成站点维度的唯一主键 `siteKey::vodId`
pub fn item_key(site_key: &str, vod_id: &str) -> String {
    format!("{site_key}::{vod_id}")
}

/// 按 NFKC 归一化、转小写并去除空白与标点，用于跨源聚合同名剧集
pub fn normalize_name(name: &str) -> String {
    let key: String = name
        .nfkc()
        .flat_map(char::to_lowercase)
        .filter(|c| c.is_alphanumeric())
        .collect();
    if key.is_empty() {
        name.trim().to_lowercase()
    } else {
        key
    }
}

/// 已持久化的单条收藏记录
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteItem {
    pub site_key: String,
    pub site_name: String,
    pub vod_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remarks: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub score: Option<String>,
    pub added_at: u64,
}

/// 前端切换收藏时传入的影片信息
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteInput {
    pub site_key: String,
    pub site_name: String,
    pub vod_id: String,
    pub name: String,
    #[serde(default)]
    pub pic: Option<String>,
    #[serde(default)]
    pub remarks: Option<String>,
    #[serde(default)]
    pub score: Option<String>,
}

/// 已持久化的单站点观看历史记录
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub site_key: String,
    pub site_name: String,
    pub vod_id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pic: Option<String>,
    pub line_index: usize,
    pub ep_index: usize,
    pub ep_name: String,
    pub position: f64,
    pub duration: f64,
    pub updated_at: u64,
}

/// 前端上报观看进度时传入的记录数据
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryInput {
    pub site_key: String,
    pub site_name: String,
    pub vod_id: String,
    pub name: String,
    #[serde(default)]
    pub pic: Option<String>,
    pub line_index: usize,
    pub ep_index: usize,
    pub ep_name: String,
    pub position: f64,
    pub duration: f64,
}

/// 按归一化剧名合并后的跨源观看历史分组
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryGroup {
    pub key: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pic: Option<String>,
    pub items: Vec<HistoryItem>,
    pub updated_at: u64,
}

/// 收藏与观看历史聚合快照
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnapshot {
    pub favorites: Vec<FavoriteItem>,
    pub history: Vec<HistoryGroup>,
}

/// 收藏切换命令返回值
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToggleFavoriteResult {
    pub favorited: bool,
}

/// 返回按收藏时间倒序排列的全部收藏条目
pub fn list_favorites(store: &Store) -> Vec<FavoriteItem> {
    let mut list: Vec<FavoriteItem> = store.read(FAVORITES, Vec::new());
    list.sort_by(|a, b| b.added_at.cmp(&a.added_at));
    list
}

/// 返回按归一化剧名合并并按最近观看时间倒序排列的历史分组
pub fn list_history(store: &Store) -> Vec<HistoryGroup> {
    let list: Vec<HistoryItem> = store.read(HISTORY, Vec::new());
    let mut groups: HashMap<String, HistoryGroup> = HashMap::new();
    for item in list {
        let key = normalize_name(&item.name);
        groups
            .entry(key.clone())
            .and_modify(|g| g.items.push(item.clone()))
            .or_insert_with(|| HistoryGroup {
                key,
                name: item.name.clone(),
                pic: item.pic.clone(),
                updated_at: item.updated_at,
                items: vec![item],
            });
    }
    let mut out: Vec<HistoryGroup> = groups
        .into_values()
        .map(|mut g| {
            g.items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
            g.name = g.items[0].name.clone();
            g.pic = g.items[0]
                .pic
                .clone()
                .or_else(|| g.items.iter().find_map(|i| i.pic.clone()));
            g.updated_at = g.items[0].updated_at;
            g
        })
        .collect();
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    out
}

/// 读取收藏与观看历史快照
pub fn get_library(store: &Store) -> LibrarySnapshot {
    LibrarySnapshot {
        favorites: list_favorites(store),
        history: list_history(store),
    }
}

/// 切换指定影片的收藏状态并返回操作后是否已收藏
pub async fn toggle_favorite(
    store: &Store,
    input: FavoriteInput,
) -> Result<ToggleFavoriteResult, String> {
    let key = item_key(&input.site_key, &input.vod_id);
    let mut list: Vec<FavoriteItem> = store.read(FAVORITES, Vec::new());
    if let Some(idx) = list
        .iter()
        .position(|f| item_key(&f.site_key, &f.vod_id) == key)
    {
        list.remove(idx);
        store.write_and_flush(FAVORITES, &list).await?;
        return Ok(ToggleFavoriteResult { favorited: false });
    }
    list.push(FavoriteItem {
        site_key: input.site_key,
        site_name: input.site_name,
        vod_id: input.vod_id,
        name: input.name,
        pic: input.pic,
        remarks: input.remarks,
        score: input.score,
        added_at: now_ms(),
    });
    store.write_and_flush(FAVORITES, &list).await?;
    Ok(ToggleFavoriteResult { favorited: true })
}

/// 删除指定主键对应的收藏条目
pub async fn remove_favorite(store: &Store, key: &str) -> Result<(), String> {
    let list: Vec<FavoriteItem> = store
        .read::<Vec<FavoriteItem>>(FAVORITES, Vec::new())
        .into_iter()
        .filter(|f| item_key(&f.site_key, &f.vod_id) != key)
        .collect();
    store.write_and_flush(FAVORITES, &list).await
}

/// 清空全部收藏条目
pub async fn clear_favorites(store: &Store) -> Result<(), String> {
    let empty: Vec<FavoriteItem> = Vec::new();
    store.write_and_flush(FAVORITES, &empty).await
}

/// 新增或更新观看进度，并裁剪至 `MAX_HISTORY` 条
pub async fn record_history(store: &Store, input: HistoryInput) -> Result<(), String> {
    let key = item_key(&input.site_key, &input.vod_id);
    let mut list: Vec<HistoryItem> = store.read(HISTORY, Vec::new());
    let prev = list
        .iter()
        .position(|h| item_key(&h.site_key, &h.vod_id) == key)
        .map(|idx| list.remove(idx));

    let (position, duration) = match prev {
        Some(p) if p.line_index == input.line_index && p.ep_index == input.ep_index => {
            // 同集若新记录尚未拿到有效时长（0/0），保留原进度防止覆盖
            if input.duration > 0.0 {
                (input.position, input.duration)
            } else {
                (p.position, p.duration)
            }
        }
        _ => (input.position, input.duration),
    };

    list.insert(
        0,
        HistoryItem {
            site_key: input.site_key,
            site_name: input.site_name,
            vod_id: input.vod_id,
            name: input.name,
            pic: input.pic,
            line_index: input.line_index,
            ep_index: input.ep_index,
            ep_name: input.ep_name,
            position,
            duration,
            updated_at: now_ms(),
        },
    );
    list.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    list.truncate(MAX_HISTORY);
    store.write_and_flush(HISTORY, &list).await
}

/// 按归一化剧名删除该剧在全部站点下的观看记录
pub async fn remove_history_group(store: &Store, key: &str) -> Result<(), String> {
    let list: Vec<HistoryItem> = store
        .read::<Vec<HistoryItem>>(HISTORY, Vec::new())
        .into_iter()
        .filter(|h| normalize_name(&h.name) != key)
        .collect();
    store.write_and_flush(HISTORY, &list).await
}

/// 清空全部观看历史
pub async fn clear_history(store: &Store) -> Result<(), String> {
    let empty: Vec<HistoryItem> = Vec::new();
    store.write_and_flush(HISTORY, &empty).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_name_matches_1x_behavior() {
        assert_eq!(normalize_name("庆余年：第二季 "), "庆余年第二季");
        assert_eq!(normalize_name("Ｆｏｏ - Bar!"), "foobar");
        assert_eq!(normalize_name("   "), "");
    }

    #[tokio::test]
    async fn history_preserves_progress_against_zero_overwrite_and_groups_sources() {
        let dir = std::env::temp_dir().join(format!("tvbox-lib-test-{}", uuid::Uuid::new_v4()));
        let store = Store::new(dir.clone());

        record_history(
            &store,
            HistoryInput {
                site_key: "s1".into(),
                site_name: "源1".into(),
                vod_id: "1".into(),
                name: "凡人修仙传！".into(),
                pic: None,
                line_index: 0,
                ep_index: 2,
                ep_name: "第3集".into(),
                position: 120.5,
                duration: 1200.0,
            },
        )
        .await
        .unwrap();

        // 同集 0/0 不应覆盖已有进度
        record_history(
            &store,
            HistoryInput {
                site_key: "s1".into(),
                site_name: "源1".into(),
                vod_id: "1".into(),
                name: "凡人修仙传".into(),
                pic: None,
                line_index: 0,
                ep_index: 2,
                ep_name: "第3集".into(),
                position: 0.0,
                duration: 0.0,
            },
        )
        .await
        .unwrap();

        record_history(
            &store,
            HistoryInput {
                site_key: "s2".into(),
                site_name: "源2".into(),
                vod_id: "9".into(),
                name: "凡人修仙传".into(),
                pic: Some("https://img.example/a.jpg".into()),
                line_index: 0,
                ep_index: 1,
                ep_name: "第2集".into(),
                position: 30.0,
                duration: 1200.0,
            },
        )
        .await
        .unwrap();

        let snap = get_library(&store);
        assert_eq!(snap.history.len(), 1);
        assert_eq!(snap.history[0].items.len(), 2);
        let s1 = snap.history[0].items.iter().find(|i| i.site_key == "s1").unwrap();
        assert_eq!(s1.position, 120.5);
        assert_eq!(s1.duration, 1200.0);

        remove_history_group(&store, &normalize_name("凡人修仙传")).await.unwrap();
        assert!(get_library(&store).history.is_empty());

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
