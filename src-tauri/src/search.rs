//! 多站点并发聚合搜索模块，支持取消令牌、CMS/HTML/蜘蛛检索与进度回调

use crate::cms::{as_array, build_cms_url, is_cms_ok, CmsQuery};
use crate::html_rules::{absolutize, extract, select_doc};
use crate::http::{parse_loose_json, HttpClient, RequestOptions};
use crate::settings::get_settings;
use crate::sites::{get_sites, resolve_header};
use crate::sources::SourceManager;
use crate::spider::{spider_search, DomainPool};
use crate::store::Store;
use crate::types::{SearchOptions, SearchResponse, Site, SiteSearchResult, Vod};
use scraper::Html;
use serde_json::Value;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// 单站点默认最大搜索返回条数
const DEFAULT_LIMIT: usize = 30;

/// 维护当前聚合搜索取消令牌的协调器
#[derive(Clone)]
pub struct SearchCoordinator {
    token: Arc<AtomicU64>,
}

impl Default for SearchCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

impl SearchCoordinator {
    /// 创建搜索协调器实例
    pub fn new() -> Self {
        Self {
            token: Arc::new(AtomicU64::new(0)),
        }
    }

    /// 递增令牌以取消仍在执行的旧搜索任务
    pub fn cancel(&self) {
        self.token.fetch_add(1, Ordering::Relaxed);
    }

    /// 分配新一次搜索的递增令牌
    fn next_token(&self) -> u64 {
        self.token.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// 检查给定令牌是否仍为最新搜索
    fn is_current(&self, t: u64) -> bool {
        self.token.load(Ordering::Relaxed) == t
    }
}

/// 构造单站点失败搜索结果
fn fail_result(site: &Site, message: String, ms: u64) -> SiteSearchResult {
    SiteSearchResult {
        site_key: site.key.clone(),
        site_name: site.name.clone(),
        ok: false,
        ms,
        message,
        list: Vec::new(),
    }
}

/// 从 JSON 字段读取字符串并裁剪首尾空白
fn field_str(raw: &Value, keys: &[&str]) -> String {
    for &k in keys {
        if let Some(v) = raw.get(k) {
            let s = match v {
                Value::String(s) => s.trim().to_string(),
                Value::Number(n) => n.to_string(),
                Value::Null => continue,
                other => other.to_string(),
            };
            if !s.is_empty() {
                return s;
            }
        }
    }
    String::new()
}

/// 将苹果CMS 返回的单条 JSON 记录归一化为 `Vod`
pub fn cms_item_to_vod(raw: &Value, site: &Site) -> Vod {
    Vod {
        vod_id: field_str(raw, &["vod_id", "id"]),
        vod_name: field_str(raw, &["vod_name", "name"]),
        vod_pic: absolutize(&field_str(raw, &["vod_pic", "pic"]), &site.api),
        vod_remarks: field_str(raw, &["vod_remarks", "remarks"]),
        vod_year: field_str(raw, &["vod_year", "year"]),
        vod_area: field_str(raw, &["vod_area", "area"]),
        vod_actor: field_str(raw, &["vod_actor", "actor"]),
        vod_director: field_str(raw, &["vod_director", "director"]),
        type_name: field_str(raw, &["type_name", "class"]),
        vod_score: field_str(raw, &["vod_score", "score"]),
        site_key: site.key.clone(),
        site_name: site.name.clone(),
        source_id: site.source_id.clone(),
    }
}

/// 在苹果CMS 站点上执行关键词搜索
async fn search_cms(
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    site: &Site,
    wd: &str,
    limit: usize,
    timeout: u64,
) -> Result<Vec<Vod>, String> {
    let ac = if site.api.to_ascii_lowercase().contains("{ac}") {
        "videolist"
    } else {
        "detail"
    };
    let url = build_cms_url(
        site,
        CmsQuery {
            ac: Some(ac),
            wd: Some(wd),
            pg: Some(1),
            ..Default::default()
        },
    );
    let headers = resolve_header(sources, store, site, &url);
    let text = http
        .fetch_text(
            &url,
            RequestOptions {
                headers,
                timeout_secs: Some(timeout),
                ..Default::default()
            },
        )
        .await?;
    let payload: Value = parse_loose_json(&text)?;
    if !is_cms_ok(&payload) {
        let msg = payload
            .get("msg")
            .and_then(Value::as_str)
            .unwrap_or("code 非成功");
        return Err(format!("接口返回异常：{msg}"));
    }
    Ok(as_array(payload.get("list"))
        .into_iter()
        .take(limit)
        .map(|item| cms_item_to_vod(item, site))
        .filter(|v| !v.vod_name.is_empty() && !v.vod_id.is_empty())
        .collect())
}

/// 在网页规则站上执行关键词搜索
async fn search_html(
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    site: &Site,
    wd: &str,
    limit: usize,
    timeout: u64,
) -> Result<Vec<Vod>, String> {
    let rules = site.rules.clone().unwrap_or_default();
    let template = rules.search.as_deref().unwrap_or(&site.api).trim();
    let enc: String = url::form_urlencoded::byte_serialize(wd.as_bytes()).collect();
    let target = template
        .replace("{wd}", &enc)
        .replace("{kw}", &enc)
        .replace("{key}", &enc)
        .replace("{keyword}", &enc);
    if !target.to_ascii_lowercase().starts_with("http") {
        return Err("网页规则站缺少可请求的搜索地址".to_string());
    }
    let headers = resolve_header(sources, store, site, &target);
    let text = http
        .fetch_text(
            &target,
            RequestOptions {
                headers,
                timeout_secs: Some(timeout),
                ..Default::default()
            },
        )
        .await?;
    let doc = Html::parse_document(&text);
    let list_sel = rules.list.as_deref().unwrap_or("").trim();
    let nodes = select_doc(&doc, list_sel);
    if nodes.is_empty() {
        return Err("列表选择器没有匹配到节点，规则可能已失效".to_string());
    }

    let mut out = Vec::new();
    for node in nodes.into_iter().take(limit) {
        let link = extract(node, rules.link.as_deref(), &target, &["href", "Text"]);
        let name = extract(node, rules.name.as_deref(), &target, &["Text"]);
        if name.is_empty() {
            continue;
        }
        out.push(Vod {
            vod_id: if link.is_empty() { name.clone() } else { link },
            vod_name: name,
            vod_pic: extract(
                node,
                rules.pic.as_deref(),
                &target,
                &["data-src", "data-original", "src"],
            ),
            vod_remarks: extract(node, rules.remarks.as_deref(), &target, &["Text"]),
            vod_year: String::new(),
            vod_area: String::new(),
            vod_actor: String::new(),
            vod_director: String::new(),
            type_name: String::new(),
            vod_score: String::new(),
            site_key: site.key.clone(),
            site_name: site.name.clone(),
            source_id: site.source_id.clone(),
        });
    }
    Ok(out)
}

/// 搜索单个站点并将所有异常收敛为 `ok: false` 结果
pub async fn search_site(
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    site: &Site,
    wd: &str,
    limit: usize,
) -> SiteSearchResult {
    let start = Instant::now();
    if let Some(reason) = &site.unsupported {
        return fail_result(site, reason.clone(), 0);
    }
    if !site.searchable {
        return fail_result(site, "该站点已关闭搜索".into(), 0);
    }
    if site.api.is_empty() && site.sites.as_ref().map(|s| s.is_empty()).unwrap_or(true) {
        return fail_result(site, "站点未配置接口地址".into(), 0);
    }

    let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
    let outcome = if site.site_type.is_spider() {
        spider_search(domains, sources, store, http, site, wd, limit).await
    } else if site.site_type.is_cms() {
        search_cms(sources, store, http, site, wd, limit, timeout).await
    } else if site.site_type.is_html() {
        search_html(sources, store, http, site, wd, limit, timeout).await
    } else {
        Err("该类型暂不支持搜索".into())
    };
    let ms = start.elapsed().as_millis() as u64;
    match outcome {
        Ok(list) => SiteSearchResult {
            site_key: site.key.clone(),
            site_name: site.name.clone(),
            ok: true,
            ms,
            message: if list.is_empty() {
                "没有匹配结果".into()
            } else {
                format!("找到 {} 条", list.len())
            },
            list,
        },
        Err(err) => fail_result(site, err, ms),
    }
}

/// 按可控并发数执行多站点聚合搜索并通过回调实时回报进度
pub async fn search_all<F>(
    coordinator: &SearchCoordinator,
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    wd: &str,
    options: SearchOptions,
    on_progress: F,
) -> SearchResponse
where
    F: Fn(SiteSearchResult, usize, usize) + Send + Sync + 'static,
{
    let keyword = wd.trim().to_string();
    let started = Instant::now();
    if keyword.is_empty() {
        return SearchResponse {
            wd: keyword,
            ms: 0,
            total: 0,
            results: Vec::new(),
        };
    }

    let token = coordinator.next_token();
    let usable: Vec<Site> = get_sites(sources, domains, store)
        .into_iter()
        .filter(|s| s.enabled && s.searchable && s.unsupported.is_none())
        .collect();
    let targets: Vec<Site> = match options.sites {
        Some(filter) if !filter.is_empty() => usable
            .into_iter()
            .filter(|s| filter.contains(&s.key))
            .collect(),
        _ => usable,
    };
    let total = targets.len();
    if total == 0 {
        return SearchResponse {
            wd: keyword,
            ms: 0,
            total: 0,
            results: Vec::new(),
        };
    }

    let default_conc = get_settings(store).concurrency as usize;
    let concurrency = options.concurrency.unwrap_or(default_conc).clamp(1, 32);
    let limit = options.limit_per_site.unwrap_or(DEFAULT_LIMIT);

    let cursor = Arc::new(AtomicUsize::new(0));
    let done = Arc::new(AtomicUsize::new(0));
    let results = Arc::new(Mutex::new(Vec::with_capacity(total)));
    let targets = Arc::new(targets);
    let on_progress = Arc::new(on_progress);

    let mut handles = Vec::new();
    for _ in 0..concurrency.min(total) {
        let coord = coordinator.clone();
        let sources = sources.clone();
        let domains = domains.clone();
        let store = store.clone();
        let http = http.clone();
        let targets = targets.clone();
        let cursor = cursor.clone();
        let done = done.clone();
        let results = results.clone();
        let on_progress = on_progress.clone();
        let kw = keyword.clone();
        handles.push(tokio::spawn(async move {
            loop {
                if !coord.is_current(token) {
                    return;
                }
                let idx = cursor.fetch_add(1, Ordering::Relaxed);
                if idx >= targets.len() {
                    return;
                }
                let res = search_site(&sources, &domains, &store, &http, &targets[idx], &kw, limit).await;
                if !coord.is_current(token) {
                    return;
                }
                let d = done.fetch_add(1, Ordering::Relaxed) + 1;
                results.lock().unwrap().push(res.clone());
                on_progress(res, d, total);
            }
        }));
    }
    for h in handles {
        let _ = h.await;
    }

    SearchResponse {
        wd: keyword,
        ms: started.elapsed().as_millis() as u64,
        total,
        results: Arc::try_unwrap(results).unwrap().into_inner().unwrap(),
    }
}
