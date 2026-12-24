//! 影视站点汇总、本地启停覆盖（`sites.json`）、请求头合并与连通性测试模块

use crate::cms::{build_cms_url, is_cms_ok, CmsQuery};
use crate::html_rules::select_doc;
use crate::http::{match_header_rules, parse_loose_json, HeaderRule, HttpClient, RequestOptions};
use crate::settings::get_settings;
use crate::sources::SourceManager;
use crate::spider::{spider_test, DomainPool};
use crate::store::Store;
use crate::types::{Site, TestResult};
use scraper::Html;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

/// 站点覆盖状态对应的存储集合名（`sites.json`）
const STORE_NAME: &str = "sites";

/// 单个站点的本地覆盖设置（启停、排序、测速健康值与请求头）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SiteOverride {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub health: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// 读取站点覆盖映射表
fn read_overrides(store: &Store) -> HashMap<String, SiteOverride> {
    store.read(STORE_NAME, HashMap::new())
}

/// 汇总所有启用配置源中的站点并应用本地覆盖状态
pub fn get_sites(sources: &SourceManager, domains: &DomainPool, store: &Store) -> Vec<Site> {
    let list = sources.list_with_store(store);
    let overrides = read_overrides(store);
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for source in list {
        if !source.enabled {
            continue;
        }
        let Some(parsed) = sources.get_parsed(&source.id) else {
            continue;
        };
        for site in parsed.sites {
            if !seen.insert(site.key.clone()) {
                continue;
            }
            let mut merged = site;
            if let Some(ov) = overrides.get(&merged.key) {
                if let Some(en) = ov.enabled {
                    merged.enabled = en;
                }
                if let Some(n) = ov.name.as_ref().filter(|s| !s.is_empty()) {
                    merged.name = n.clone();
                }
                if let Some(t) = ov.timeout.filter(|&t| t > 0) {
                    merged.timeout = Some(t);
                }
                if let Some(h) = &ov.header {
                    let mut hdr = merged.header.unwrap_or_default();
                    hdr.extend(h.clone());
                    merged.header = Some(hdr);
                }
                if let Some(ms) = ov.health {
                    merged.health = Some(ms);
                }
            }
            if merged.sites.as_ref().map(|s| !s.is_empty()).unwrap_or(false) {
                merged.active_site = domains.active_domain(&merged);
            }
            out.push(merged);
        }
    }

    out.sort_by(|a, b| {
        let oa = overrides.get(&a.key).and_then(|o| o.order).unwrap_or(i64::MAX);
        let ob = overrides.get(&b.key).and_then(|o| o.order).unwrap_or(i64::MAX);
        oa.cmp(&ob).then_with(|| a.name.cmp(&b.name))
    });
    out
}

/// 按站点 `key` 查找单个站点
pub fn get_site(sources: &SourceManager, domains: &DomainPool, store: &Store, key: &str) -> Option<Site> {
    get_sites(sources, domains, store)
        .into_iter()
        .find(|s| s.key == key)
}

/// 更新单个站点的启用状态
pub async fn set_site_enabled(store: &Store, key: &str, enabled: bool) -> Result<(), String> {
    let mut map = read_overrides(store);
    map.entry(key.to_string()).or_default().enabled = Some(enabled);
    store.write_and_flush(STORE_NAME, &map).await
}

/// 批量更新多个站点的启用状态
pub async fn set_sites_enabled(store: &Store, keys: &[String], enabled: bool) -> Result<(), String> {
    let mut map = read_overrides(store);
    for key in keys {
        map.entry(key.clone()).or_default().enabled = Some(enabled);
    }
    store.write_and_flush(STORE_NAME, &map).await
}

/// 记录站点最近一次测速耗时（失败记为 `-1`）
async fn save_health(store: &Store, key: &str, ms: i64) {
    let mut map = read_overrides(store);
    map.entry(key.to_string()).or_default().health = Some(ms);
    let _ = store.write_and_flush(STORE_NAME, &map).await;
}

/// 合并全局 `User-Agent`、订阅域名规则与站点专属请求头
pub fn resolve_header(
    sources: &SourceManager,
    store: &Store,
    site: &Site,
    url: &str,
) -> HashMap<String, String> {
    let mut rules = Vec::new();
    for src in sources.list_with_store(store) {
        if !src.enabled {
            continue;
        }
        if let Some(parsed) = sources.get_parsed(&src.id) {
            for r in parsed.headers {
                rules.push(HeaderRule {
                    host: r.host,
                    header: r.header,
                });
            }
        }
    }
    let mut header = HashMap::new();
    header.insert("User-Agent".to_string(), get_settings(store).user_agent);
    header.extend(match_header_rules(url, &rules));
    if let Some(site_hdr) = &site.header {
        header.extend(site_hdr.clone());
    }
    header
}

/// 发起最小请求测试站点连通性与规则可用性
pub async fn test_site(
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    key: &str,
) -> TestResult {
    let Some(site) = get_site(sources, domains, store, key) else {
        return TestResult {
            ok: false,
            ms: 0,
            message: "站点不存在".into(),
            sample: None,
        };
    };
    if let Some(reason) = &site.unsupported {
        return TestResult {
            ok: false,
            ms: 0,
            message: reason.clone(),
            sample: None,
        };
    }
    if site.api.is_empty() && site.sites.as_ref().map(|s| s.is_empty()).unwrap_or(true) {
        return TestResult {
            ok: false,
            ms: 0,
            message: "站点未配置接口地址".into(),
            sample: None,
        };
    }

    let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
    let start = Instant::now();

    if site.site_type.is_spider() {
        let res = spider_test(domains, sources, store, http, &site).await;
        save_health(store, key, if res.ok { res.ms as i64 } else { -1 }).await;
        return res;
    }

    if site.site_type.is_cms() {
        let url = build_cms_url(
            &site,
            CmsQuery {
                ac: Some("detail"),
                pg: Some(1),
                ..Default::default()
            },
        );
        let headers = resolve_header(sources, store, &site, &url);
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
                save_health(store, key, -1).await;
                return TestResult {
                    ok: false,
                    ms: start.elapsed().as_millis() as u64,
                    message: e,
                    sample: None,
                };
            }
        };
        let payload: Value = match parse_loose_json(&text) {
            Ok(v) => v,
            Err(e) => {
                save_health(store, key, -1).await;
                return TestResult {
                    ok: false,
                    ms: start.elapsed().as_millis() as u64,
                    message: e,
                    sample: None,
                };
            }
        };
        let ms = start.elapsed().as_millis() as u64;
        if !is_cms_ok(&payload) {
            let msg = payload
                .get("msg")
                .and_then(Value::as_str)
                .unwrap_or("code 非成功");
            return TestResult {
                ok: false,
                ms,
                message: format!("接口返回异常：{msg}"),
                sample: None,
            };
        }
        let list = payload.get("list").and_then(Value::as_array);
        let count = list.map(|a| a.len()).unwrap_or(0);
        if count == 0 {
            return TestResult {
                ok: false,
                ms,
                message: "接口连通但未返回数据".into(),
                sample: None,
            };
        }
        let sample = list
            .and_then(|a| a.first())
            .and_then(|v| v.get("vod_name"))
            .and_then(Value::as_str)
            .map(str::to_string);
        save_health(store, key, ms as i64).await;
        return TestResult {
            ok: true,
            ms,
            message: format!("正常，返回 {count} 条"),
            sample,
        };
    }

    if site.site_type.is_html() {
        let enc: String = url::form_urlencoded::byte_serialize("测试".as_bytes()).collect();
        let template = site
            .rules
            .as_ref()
            .and_then(|r| r.search.as_deref())
            .unwrap_or(&site.api)
            .trim();
        let target = template
            .replace("{wd}", &enc)
            .replace("{kw}", &enc)
            .replace("{key}", &enc)
            .replace("{keyword}", &enc);
        if !target.to_ascii_lowercase().starts_with("http") {
            return TestResult {
                ok: false,
                ms: 0,
                message: "网页规则站需要一个 http(s) 地址，当前地址不可请求".into(),
                sample: None,
            };
        }
        let headers = resolve_header(sources, store, &site, &target);
        let text = match http
            .fetch_text(
                &target,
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
                save_health(store, key, -1).await;
                return TestResult {
                    ok: false,
                    ms: start.elapsed().as_millis() as u64,
                    message: e,
                    sample: None,
                };
            }
        };
        let ms = start.elapsed().as_millis() as u64;
        if text.len() < 50 {
            return TestResult {
                ok: false,
                ms,
                message: "页面内容过短，可能被拦截".into(),
                sample: None,
            };
        }
        if let Some(sel) = site
            .rules
            .as_ref()
            .and_then(|r| r.list.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let count = select_doc(&Html::parse_document(&text), sel).len();
            if count == 0 {
                return TestResult {
                    ok: false,
                    ms,
                    message: format!("页面可访问，但列表选择器「{sel}」没有匹配到节点，规则可能已失效"),
                    sample: None,
                };
            }
            save_health(store, key, ms as i64).await;
            return TestResult {
                ok: true,
                ms,
                message: format!("正常，匹配到 {count} 个列表节点"),
                sample: None,
            };
        }
        save_health(store, key, ms as i64).await;
        return TestResult {
            ok: true,
            ms,
            message: format!("正常，页面 {} 字节", text.len()),
            sample: None,
        };
    }

    TestResult {
        ok: false,
        ms: 0,
        message: "该类型暂不支持测试".into(),
        sample: None,
    }
}
