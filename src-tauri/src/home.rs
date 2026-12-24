//! 首页推荐内容位服务，支持单来源推荐拉取与成功/失败分级缓存

use crate::cms::{as_array, build_cms_url, is_cms_ok, CmsQuery};
use crate::http::{parse_loose_json, HttpClient, RequestOptions};
use crate::search::cms_item_to_vod;
use crate::settings::get_settings;
use crate::sites::{get_sites, resolve_header};
use crate::sources::SourceManager;
use crate::spider::{spider_home, DomainPool};
use crate::store::Store;
use crate::types::{HomeSection, Site};
use serde_json::Value;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// 单个推荐内容位最多返回的影片条数
const LIMIT: usize = 24;
/// 正常推荐结果缓存时长（10 分钟）
const TTL: Duration = Duration::from_secs(10 * 60);
/// 含错误结果时的短缓存时长（1 分钟）
const ERROR_TTL: Duration = Duration::from_secs(60);

/// 首页缓存条目
struct HomeCacheEntry {
    sig: String,
    at: Instant,
    sections: Vec<HomeSection>,
}

/// 首页推荐内容位缓存句柄
#[derive(Clone)]
pub struct HomeCache {
    inner: Arc<Mutex<Option<HomeCacheEntry>>>,
}

impl Default for HomeCache {
    fn default() -> Self {
        Self::new()
    }
}

impl HomeCache {
    /// 创建空的首页缓存
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(None)),
        }
    }

    /// 主动清空首页推荐缓存
    pub fn clear(&self) {
        *self.inner.lock().unwrap() = None;
    }
}

/// 判断站点是否支持作为首页推荐来源
fn is_home_supported(site: &Site) -> bool {
    let has_endpoint = if site.site_type.is_spider() {
        site.sites.as_ref().map(|s| !s.is_empty()).unwrap_or(false) || !site.api.is_empty()
    } else {
        !site.api.is_empty()
    };
    (site.site_type.is_cms() || site.site_type.is_spider())
        && site.enabled
        && site.unsupported.is_none()
        && has_endpoint
}

/// 拉取单个首页来源的推荐列表并将异常收敛进 `HomeSection.error`
async fn load_section(
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    site: &Site,
) -> HomeSection {
    let key = format!("{}::latest", site.key);
    let title = format!("{} · 推荐更新", site.name);
    let base = HomeSection {
        key,
        title,
        origin: "config".to_string(),
        site_key: Some(site.key.clone()),
        site_name: Some(site.name.clone()),
        items: Vec::new(),
        error: None,
    };

    if site.site_type.is_spider() {
        return match spider_home(domains, sources, store, http, site).await {
            Ok(res) if !res.list.is_empty() => HomeSection {
                items: res.list.into_iter().take(LIMIT).collect(),
                ..base
            },
            Ok(_) => HomeSection {
                error: Some("这一个内容位没有返回数据".into()),
                ..base
            },
            Err(e) => HomeSection {
                error: Some(e),
                ..base
            },
        };
    }

    let url = build_cms_url(
        site,
        CmsQuery {
            ac: Some("detail"),
            pg: Some(1),
            ..Default::default()
        },
    );
    let headers = resolve_header(sources, store, site, &url);
    let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
    let text = match http
        .fetch_text(
            &url,
            RequestOptions {
                headers,
                timeout_secs: Some(timeout),
                ..Default::default()
            },
        )
        .await
    {
        Ok(t) => t,
        Err(e) => {
            return HomeSection {
                error: Some(e),
                ..base
            };
        }
    };
    let payload: Value = match parse_loose_json(&text) {
        Ok(v) => v,
        Err(e) => {
            return HomeSection {
                error: Some(e),
                ..base
            };
        }
    };
    if !is_cms_ok(&payload) {
        let msg = payload
            .get("msg")
            .and_then(Value::as_str)
            .unwrap_or("code 非成功");
        return HomeSection {
            error: Some(format!("接口返回异常：{msg}")),
            ..base
        };
    }
    let items: Vec<_> = as_array(payload.get("list"))
        .into_iter()
        .take(LIMIT)
        .map(|v| cms_item_to_vod(v, site))
        .collect();
    if items.is_empty() {
        return HomeSection {
            error: Some("这一个内容位没有返回数据".into()),
            ..base
        };
    }
    HomeSection { items, ..base }
}

/// 获取当前选中首页来源的推荐内容位（支持缓存与强制刷新）
pub async fn list_home_sections(
    cache: &HomeCache,
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    force: bool,
) -> Vec<HomeSection> {
    let settings = get_settings(store);
    let selected_key = settings
        .home_sites
        .first()
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    if selected_key.is_empty() {
        cache.clear();
        return Vec::new();
    }

    let Some(site) = get_sites(sources, domains, store)
        .into_iter()
        .find(|s| s.key == selected_key && is_home_supported(s))
    else {
        cache.clear();
        return Vec::new();
    };

    let sig = format!("{}::latest", site.key);
    if !force {
        let guard = cache.inner.lock().unwrap();
        if let Some(entry) = guard.as_ref() {
            let ttl = if entry.sections.iter().any(|s| s.error.is_some()) {
                ERROR_TTL
            } else {
                TTL
            };
            if entry.sig == sig && entry.at.elapsed() < ttl {
                return entry.sections.clone();
            }
        }
    }

    let sections = vec![load_section(sources, domains, store, http, &site).await];
    *cache.inner.lock().unwrap() = Some(HomeCacheEntry {
        sig,
        at: Instant::now(),
        sections: sections.clone(),
    });
    sections
}
