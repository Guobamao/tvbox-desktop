//! 配置订阅源管理模块，维护 `sources.json`、解析缓存与同步并发令牌防覆盖

use crate::config::{load_config_source, parse_config, SiteNormalizeContext};
use crate::http::HttpClient;
use crate::presets::refresh_preset_file;
use crate::settings::get_settings;
use crate::store::Store;
use crate::types::{ConfigSource, ParsedConfig};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

/// 配置源列表对应的存储集合名（`sources.json`）
const STORE_NAME: &str = "sources";

/// 获取当前 Unix 时间戳（毫秒）
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 更新配置源时允许修改的字段补丁
#[derive(Debug, Clone, Default, Deserialize)]
pub struct SourcePatch {
    pub name: Option<String>,
    pub url: Option<String>,
    pub enabled: Option<bool>,
}

/// 管理配置源列表、内存解析缓存及并发同步取消令牌的状态句柄
#[derive(Clone)]
pub struct SourceManager {
    inner: Arc<Mutex<SourceState>>,
}

/// `SourceManager` 内部受互斥锁保护的可变状态
struct SourceState {
    hydrated: bool,
    sources: Vec<ConfigSource>,
    parsed: HashMap<String, ParsedConfig>,
    pending_sync: HashMap<String, u64>,
    seq: u64,
}

impl Default for SourceManager {
    fn default() -> Self {
        Self::new()
    }
}

impl SourceManager {
    /// 创建未加载磁盘数据的配置源管理器
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(SourceState {
                hydrated: false,
                sources: Vec::new(),
                parsed: HashMap::new(),
                pending_sync: HashMap::new(),
                seq: 0,
            })),
        }
    }

    /// 首次访问时从 `sources.json` 加载配置源并回填解析缓存
    pub fn hydrate(&self, store: &Store) {
        let mut st = self.inner.lock().unwrap();
        if st.hydrated {
            return;
        }
        let list: Vec<ConfigSource> = store.read(STORE_NAME, Vec::new());
        st.sources = list;
        let snapshot = st.sources.clone();
        for src in &snapshot {
            restore_parsed(&mut st.parsed, src);
        }
        st.hydrated = true;
    }

    /// 返回当前全部配置源元数据列表
    pub async fn list(&self) -> Vec<ConfigSource> {
        self.inner.lock().unwrap().sources.clone()
    }

    /// 确保已回填后返回全部配置源列表
    pub fn list_with_store(&self, store: &Store) -> Vec<ConfigSource> {
        self.hydrate(store);
        self.inner.lock().unwrap().sources.clone()
    }

    /// 按 `source_id` 获取缓存的解析结果
    pub fn get_parsed(&self, source_id: &str) -> Option<ParsedConfig> {
        self.inner.lock().unwrap().parsed.get(source_id).cloned()
    }

    /// 新增一条远程或本地配置源并立即持久化
    pub async fn add(
        &self,
        store: &Store,
        name: Option<String>,
        raw_url: String,
        kind: Option<String>,
    ) -> Result<ConfigSource, String> {
        let url = raw_url.trim().to_string();
        if url.is_empty() {
            return Err("地址不能为空".to_string());
        }
        self.hydrate(store);
        let inferred_kind = kind.unwrap_or_else(|| {
            let l = url.to_ascii_lowercase();
            if l.starts_with("http://") || l.starts_with("https://") {
                "url".to_string()
            } else {
                "file".to_string()
            }
        });
        let display_name = name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| guess_name(&url, &inferred_kind));

        let next_list = {
            let mut st = self.inner.lock().unwrap();
            if st.sources.iter().any(|s| s.url == url) {
                return Err("该配置源已存在".to_string());
            }
            let src = ConfigSource {
                id: uuid::Uuid::new_v4().to_string(),
                name: display_name,
                url,
                kind: inferred_kind,
                enabled: true,
                last_sync: 0,
                site_count: 0,
                live_count: 0,
                parse_count: 0,
                notice: None,
                error: None,
                raw: None,
            };
            st.sources.push(src);
            st.sources.clone()
        };
        store.write_and_flush(STORE_NAME, &next_list).await?;
        Ok(next_list.last().unwrap().clone())
    }

    /// 修改配置源名称、地址或启用状态，并使冲突的在途同步令牌失效
    pub async fn update(
        &self,
        store: &Store,
        id: &str,
        patch: SourcePatch,
    ) -> Result<ConfigSource, String> {
        self.hydrate(store);
        let (updated, next_list) = {
            let mut st = self.inner.lock().unwrap();
            let idx = st
                .sources
                .iter()
                .position(|s| s.id == id)
                .ok_or_else(|| "配置源不存在".to_string())?;
            let current = st.sources[idx].clone();
            let mut next = current.clone();
            if let Some(n) = patch.name {
                next.name = n;
            }
            if let Some(u) = patch.url {
                next.url = u;
            }
            if let Some(e) = patch.enabled {
                next.enabled = e;
            }
            let url_changed = next.url != current.url;
            let enabled_changed = next.enabled != current.enabled;
            if url_changed {
                let l = next.url.to_ascii_lowercase();
                next.kind = if l.starts_with("http://") || l.starts_with("https://") {
                    "url".into()
                } else {
                    "file".into()
                };
                next.last_sync = 0;
                next.site_count = 0;
                next.live_count = 0;
                next.parse_count = 0;
                next.raw = None;
                next.notice = None;
                next.error = None;
            }
            if url_changed || enabled_changed {
                // 删除在途同步令牌，避免旧请求完成后覆盖用户刚做的修改
                st.pending_sync.remove(id);
                restore_parsed(&mut st.parsed, &next);
            } else if next.name != current.name {
                if let Some(parsed) = st.parsed.get_mut(id) {
                    for site in &mut parsed.sites {
                        site.source_name = next.name.clone();
                    }
                }
            }
            st.sources[idx] = next.clone();
            (next, st.sources.clone())
        };
        store.write_and_flush(STORE_NAME, &next_list).await?;
        Ok(updated)
    }

    /// 删除指定配置源并清理其解析缓存与在途同步令牌
    pub async fn remove(&self, store: &Store, id: &str) -> Result<(), String> {
        self.hydrate(store);
        let next_list = {
            let mut st = self.inner.lock().unwrap();
            st.sources.retain(|s| s.id != id);
            st.parsed.remove(id);
            st.pending_sync.remove(id);
            st.sources.clone()
        };
        store.write_and_flush(STORE_NAME, &next_list).await
    }

    /// 拉取并解析单个配置源，仅当同步令牌未被撤销时才提交结果
    pub async fn sync_source(
        &self,
        store: &Store,
        http: &HttpClient,
        id: &str,
        only_enabled: bool,
    ) -> Result<Option<ConfigSource>, String> {
        self.hydrate(store);
        let (source, token) = {
            let mut st = self.inner.lock().unwrap();
            let Some(src) = st.sources.iter().find(|s| s.id == id).cloned() else {
                return Ok(None);
            };
            if only_enabled && !src.enabled {
                return Ok(None);
            }
            st.seq += 1;
            let token = st.seq;
            st.pending_sync.insert(id.to_string(), token);
            (src, token)
        };

        let timeout = get_settings(store).timeout as u64;
        if source.kind == "file" {
            refresh_preset_file(store.data_dir(), &source.url).await;
        }
        let outcome = load_config_source(http, &source, timeout).await;

        let commit = {
            let mut st = self.inner.lock().unwrap();
            if st.pending_sync.get(id).copied() != Some(token) {
                return Ok(None);
            }
            st.pending_sync.remove(id);
            let Some(idx) = st.sources.iter().position(|s| s.id == id) else {
                return Ok(None);
            };
            let mut next = st.sources[idx].clone();
            match outcome {
                Ok(mut parsed) => {
                    next.error = None;
                    next.raw = Some(parsed.raw.clone());
                    next.last_sync = now_ms();
                    if next.name.is_empty() {
                        next.name = parsed.name.clone();
                    }
                    next.notice = parsed.notice.clone();
                    next.site_count = parsed.sites.len();
                    next.live_count = parsed.lives.len();
                    next.parse_count = parsed.parses.len();
                    if next.enabled {
                        for site in &mut parsed.sites {
                            site.source_name = next.name.clone();
                        }
                        st.parsed.insert(id.to_string(), parsed);
                    }
                }
                Err(err) => {
                    next.error = Some(err);
                }
            }
            st.sources[idx] = next.clone();
            (next, st.sources.clone())
        };
        store.write_and_flush(STORE_NAME, &commit.1).await?;
        Ok(Some(commit.0))
    }

    /// 顺序同步全部（或仅启用）配置源
    pub async fn sync_all(
        &self,
        store: &Store,
        http: &HttpClient,
        only_enabled: bool,
    ) -> Result<Vec<ConfigSource>, String> {
        let ids: Vec<String> = self
            .list_with_store(store)
            .into_iter()
            .filter(|s| !only_enabled || s.enabled)
            .map(|s| s.id)
            .collect();
        let mut results = Vec::new();
        for id in ids {
            if let Some(updated) = self.sync_source(store, http, &id, only_enabled).await? {
                results.push(updated);
            }
        }
        Ok(results)
    }
}

/// 根据配置源缓存的 `raw` 字段重建解析缓存
fn restore_parsed(parsed_map: &mut HashMap<String, ParsedConfig>, source: &ConfigSource) {
    parsed_map.remove(&source.id);
    if !source.enabled {
        return;
    }
    let Some(raw) = &source.raw else {
        return;
    };
    let ctx = SiteNormalizeContext {
        source_id: source.id.clone(),
        source_name: source.name.clone(),
        ..Default::default()
    };
    parsed_map.insert(source.id.clone(), parse_config(raw, &ctx));
}

/// 从 URL 或本地路径猜测配置源默认显示名
fn guess_name(url: &str, kind: &str) -> String {
    if kind == "file" {
        let base = url.rsplit(['/', '\\']).next().unwrap_or("本地配置");
        return base.strip_suffix(".json").or_else(|| base.strip_suffix(".JSON")).unwrap_or(base).to_string();
    }
    Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| "远程配置".to_string())
}
