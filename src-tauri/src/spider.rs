//! 内置网盘蜘蛛与 T4 协议适配层，提供多备用域名健康切换、WAF 识别及 `wogg`/`fishcloud`/`t4` 解析

use crate::html_rules::{absolutize, collapse_ws, select_all, select_doc};
use crate::http::{match_header_rules, HeaderRule, HttpClient, RequestOptions};
use crate::netdisk::NetdiskManager;
use crate::settings::get_settings;
use crate::sources::SourceManager;
use crate::store::Store;
use crate::types::{Line, Site, SiteClass, TestResult, Vod, VodDetail};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use regex::Regex;
use scraper::{ElementRef, Html, Selector};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use url::Url;

/// 失败备用域名冷却时长（60 秒）
const DOMAIN_COOLDOWN: Duration = Duration::from_secs(60);

/// 单个蜘蛛站点的备用域名健康状态
struct DomainState {
    active: Option<String>,
    failed_at: HashMap<String, Instant>,
}

/// 蜘蛛多域名健康状态池，支持自动故障切换
#[derive(Clone)]
pub struct DomainPool {
    states: Arc<Mutex<HashMap<String, DomainState>>>,
}

impl Default for DomainPool {
    fn default() -> Self {
        Self::new()
    }
}

impl DomainPool {
    /// 创建空的域名健康池
    pub fn new() -> Self {
        Self {
            states: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// 返回站点当前优选域名（默认取首个备用域名）
    pub fn active_domain(&self, site: &Site) -> Option<String> {
        let map = self.states.lock().unwrap();
        map.get(&site.key)
            .and_then(|st| st.active.clone())
            .or_else(|| site.sites.as_ref().and_then(|s| s.first().cloned()))
    }

    /// 按健康状态与当前激活记录排序候选域名列表
    fn ordered_domains(&self, site: &Site) -> Vec<String> {
        let list: Vec<String> = if let Some(sites) = site.sites.as_ref().filter(|s| !s.is_empty()) {
            sites.clone()
        } else if site.api.to_ascii_lowercase().starts_with("http") {
            vec![site.api.clone()]
        } else {
            Vec::new()
        };
        if list.is_empty() {
            return Vec::new();
        }
        let now = Instant::now();
        let map = self.states.lock().unwrap();
        let (active, failed) = match map.get(&site.key) {
            Some(st) => (st.active.clone(), st.failed_at.clone()),
            None => (None, HashMap::new()),
        };
        let mut healthy = Vec::new();
        let mut cooling = Vec::new();
        for d in list {
            let is_cool = failed
                .get(&d)
                .map(|&t| now.duration_since(t) <= DOMAIN_COOLDOWN)
                .unwrap_or(false);
            if is_cool {
                cooling.push(d);
            } else {
                healthy.push(d);
            }
        }
        healthy.extend(cooling);
        if let Some(act) = active {
            if let Some(pos) = healthy.iter().position(|d| d == &act) {
                healthy.remove(pos);
                healthy.insert(0, act);
            }
        }
        healthy
    }

    /// 记录指定域名请求成功并设为当前激活域名
    fn mark_ok(&self, site_key: &str, domain: &str) {
        let mut map = self.states.lock().unwrap();
        let st = map.entry(site_key.to_string()).or_insert_with(|| DomainState {
            active: None,
            failed_at: HashMap::new(),
        });
        st.active = Some(domain.to_string());
        st.failed_at.remove(domain);
    }

    /// 记录指定域名请求失败并进入短暂冷却期
    fn mark_failed(&self, site_key: &str, domain: &str) {
        let mut map = self.states.lock().unwrap();
        let st = map.entry(site_key.to_string()).or_insert_with(|| DomainState {
            active: None,
            failed_at: HashMap::new(),
        });
        st.failed_at.insert(domain.to_string(), Instant::now());
    }
}

/// 蜘蛛首页抓取结果（分类树与推荐片单）
pub struct SpiderHomeResult {
    pub classes: Vec<SiteClass>,
    pub list: Vec<Vod>,
}

/// 蜘蛛分类分页抓取结果
pub struct SpiderCategoryResult {
    pub page: usize,
    pub page_count: usize,
    pub list: Vec<Vod>,
}

/// 检测页面文本是否命中常见 Cloudflare/WAF 验证页
fn is_waf_challenge(html: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    if html.len() > 24_000 {
        return false;
    }
    RE.get_or_init(|| {
        Regex::new(r"(?i)Just a moment\.\.\.|cf-browser-verification|_cf_chl_opt|Checking your browser").unwrap()
    })
    .is_match(html)
}

/// 将相对路径或跨域名路径拼接到当前候选域名基地址
fn resolve_target_url(base_url: &str, path_or_url: &str) -> String {
    let clean_base = base_url.trim_end_matches('/');
    let lower = path_or_url.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        if let (Ok(base), Ok(parsed)) = (Url::parse(clean_base), Url::parse(path_or_url)) {
            let base_path = base.path().trim_end_matches('/');
            let mut rel = parsed.path().to_string();
            if !base_path.is_empty() && (rel == base_path || rel.starts_with(&format!("{base_path}/"))) {
                rel = rel[base_path.len()..].to_string();
                if rel.is_empty() {
                    rel = "/".to_string();
                }
            }
            let query = parsed.query().map(|q| format!("?{q}")).unwrap_or_default();
            return format!("{clean_base}{rel}{query}");
        }
        return path_or_url.to_string();
    }
    let rel = if path_or_url.starts_with('/') {
        path_or_url.to_string()
    } else {
        format!("/{path_or_url}")
    };
    format!("{clean_base}{rel}")
}

/// 合并全局规则与站点自身请求头
fn build_spider_header(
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

/// 通过 `DomainPool` 按优先级依次尝试备用域名拉取 HTML
async fn fetch_html(
    domains: &DomainPool,
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    site: &Site,
    path_or_url: &str,
) -> Result<(String, String), String> {
    let candidates = domains.ordered_domains(site);
    if candidates.is_empty() {
        return Err("站点未配置可用域名（ext.site）".to_string());
    }
    let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
    let mut last_err = None;
    for base in candidates {
        let target = resolve_target_url(&base, path_or_url);
        let headers = build_spider_header(sources, store, site, &target);
        match http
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
            Ok(html) => {
                if html.trim().len() < 20 {
                    domains.mark_failed(&site.key, &base);
                    last_err = Some("返回页面为空".to_string());
                    continue;
                }
                if is_waf_challenge(&html) {
                    domains.mark_failed(&site.key, &base);
                    last_err = Some("命中站点安全验证页（WAF）".to_string());
                    continue;
                }
                domains.mark_ok(&site.key, &base);
                return Ok((html, base));
            }
            Err(e) => {
                domains.mark_failed(&site.key, &base);
                last_err = Some(e);
            }
        }
    }
    Err(last_err.unwrap_or_else(|| "所有备用域名均不可达".to_string()))
}

/// 从节点属性列表中选取首个非空且非占位 GIF 的图片地址
fn pick_attr(node: ElementRef<'_>, attrs: &[&str]) -> String {
    for &a in attrs {
        if let Some(v) = node.value().attr(a).map(str::trim) {
            if !v.is_empty() && !v.starts_with("data:image/gif") {
                return v.to_string();
            }
        }
    }
    String::new()
}

/// 从节点中提取首个匹配子元素的归一化文本
fn first_text(node: ElementRef<'_>, selector: &str) -> String {
    Selector::parse(selector)
        .ok()
        .and_then(|sel| node.select(&sel).next())
        .map(|el| collapse_ws(&el.text().collect::<String>()))
        .unwrap_or_default()
}

/// 从 Wogg/FishCloud 风格 HTML 页面解析影片卡片列表
pub fn parse_vod_cards(doc: &Html, base_url: &str, site: &Site) -> Vec<Vod> {
    static YEAR_RE: OnceLock<Regex> = OnceLock::new();
    let year_re = YEAR_RE.get_or_init(|| Regex::new(r"^(?:19|20)\d{2}$").unwrap());
    let selectors = [
        ".module-search-item",
        ".module-items .module-item",
        ".module-card-items .module-card-item",
        ".vodlist .vodlist_item",
        ".search-list .search-item",
    ];
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for sel in selectors {
        let nodes = select_doc(doc, sel);
        if nodes.is_empty() {
            continue;
        }
        for node in nodes {
            // 优先精确匹配详情页链接，避免先命中播放链接
            let detail_anchor = Selector::parse(r#"a[href*="/voddetail/"], a[href*="/detail/"]"#)
                .ok()
                .and_then(|s| node.select(&s).next());
            let anchor = detail_anchor.or_else(|| {
                Selector::parse("a")
                    .ok()
                    .and_then(|s| node.select(&s).next())
            });
            let href = anchor
                .and_then(|a| a.value().attr("href"))
                .or_else(|| node.value().attr("href"))
                .unwrap_or("")
                .trim();
            let title = {
                let t = first_text(
                    node,
                    ".module-poster-item-title, .module-card-item-title, .video-info-header h3, .vodlist_title, h3, h4",
                );
                if !t.is_empty() {
                    t
                } else if let Some(a) = anchor {
                    let at = a.value().attr("title").map(collapse_ws).unwrap_or_default();
                    if !at.is_empty() {
                        at
                    } else {
                        collapse_ws(&a.text().collect::<String>())
                    }
                } else {
                    String::new()
                }
            };
            if href.is_empty() || title.is_empty() {
                continue;
            }
            let vod_id = absolutize(href, base_url);
            if !seen.insert(vod_id.clone()) {
                continue;
            }
            let pic = Selector::parse("img")
                .ok()
                .and_then(|s| node.select(&s).next())
                .map(|img| absolutize(&pick_attr(img, &["data-original", "data-src", "src"]), base_url))
                .unwrap_or_default();
            let remarks = first_text(
                node,
                ".module-item-note, .module-item-caption, .video-serial, .pic-text, .remarks",
            );
            let aux_texts: Vec<String> = Selector::parse(".video-info-aux a")
                .ok()
                .map(|s| {
                    node.select(&s)
                        .map(|a| collapse_ws(&a.text().collect::<String>()))
                        .collect()
                })
                .unwrap_or_default();
            let type_name = aux_texts.first().cloned().unwrap_or_default();
            let vod_year = aux_texts
                .get(1)
                .filter(|y| year_re.is_match(y))
                .cloned()
                .unwrap_or_default();

            out.push(Vod {
                vod_id,
                vod_name: title,
                vod_pic: pic,
                vod_remarks: remarks,
                vod_year,
                vod_area: String::new(),
                vod_actor: String::new(),
                vod_director: String::new(),
                type_name,
                vod_score: String::new(),
                site_key: site.key.clone(),
                site_name: site.name.clone(),
                source_id: site.source_id.clone(),
            });
        }
        if !out.is_empty() {
            break;
        }
    }
    out
}

/// 从导航链接解析站点分类树
pub fn parse_classes(doc: &Html) -> Vec<SiteClass> {
    static ID_RE: OnceLock<Regex> = OnceLock::new();
    let re = ID_RE
        .get_or_init(|| Regex::new(r"(?i)/vod(?:type|show)/(\d+)|/vod/(?:show|type)/id/(\d+)").unwrap());
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for el in select_doc(
        doc,
        r#"a[href*="/vodtype/"], a[href*="/vodshow/"], a[href*="/vod/show/"], a[href*="/vod/type/"], nav a, .nav-menu-item a"#,
    ) {
        let href = el.value().attr("href").unwrap_or("");
        let Some(caps) = re.captures(href) else {
            continue;
        };
        let Some(id) = caps.get(1).or_else(|| caps.get(2)).map(|m| m.as_str()) else {
            continue;
        };
        let name = collapse_ws(&el.text().collect::<String>());
        if id.is_empty() || name.is_empty() || name.chars().count() > 16 || !seen.insert(id.to_string()) {
            continue;
        }
        out.push(SiteClass {
            id: id.to_string(),
            name,
            pid: "0".to_string(),
        });
    }
    out
}

/// 从 HTML 详情页文本中提取去重后的网盘分享链接
pub fn extract_share_links(raw_html: &str) -> Vec<String> {
    static SHARE_RE: OnceLock<Regex> = OnceLock::new();
    let re = SHARE_RE.get_or_init(|| {
        Regex::new(
            r#"(?i)https?://(?:(?:pan\.quark\.cn|drive\.uc\.cn|(?:www\.)?(?:alipan|aliyundrive)\.com|cloud\.189\.cn|(?:115|115cdn)\.com)/(?:s|t)/[a-zA-Z0-9_-]+|pan\.baidu\.com/(?:s/[a-zA-Z0-9_-]+|share/init\?[^\s"'<>)]*))(?:\?[^\s"'<>)]*)?"#,
        )
        .unwrap()
    });
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for m in re.find_iter(raw_html) {
        let u = m.as_str().to_string();
        if seen.insert(u.clone()) {
            out.push(u);
        }
    }
    out
}

/// 从 spider 返回的任意 JSON 结构中递归提取首个非回环可播 URL
pub fn first_playable(v: &Value) -> String {
    static LOCAL_RE: OnceLock<Regex> = OnceLock::new();
    let local_re =
        LOCAL_RE.get_or_init(|| Regex::new(r"(?i)^https?://(?:127\.0\.0\.1|localhost|\[::1\])").unwrap());
    let mut all = Vec::new();
    collect_playable(v, &mut all, 0);
    all.iter()
        .find(|u| !local_re.is_match(u))
        .or_else(|| all.first())
        .cloned()
        .unwrap_or_default()
}

/// 递归收集候选可播 URL（深度上限 3）
fn collect_playable(v: &Value, out: &mut Vec<String>, depth: usize) {
    if depth > 3 {
        return;
    }
    match v {
        Value::String(s) => {
            let t = s.trim();
            let l = t.to_ascii_lowercase();
            if l.starts_with("http://") || l.starts_with("https://") || t.starts_with("//") {
                out.push(t.to_string());
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_playable(item, out, depth + 1);
            }
        }
        Value::Object(obj) => {
            for key in ["url", "playUrl", "play_url"] {
                if let Some(val) = obj.get(key) {
                    collect_playable(val, out, depth + 1);
                }
            }
        }
        _ => {}
    }
}

/// 解包回环地址上的 base64url 代理参数（仅当解码结果是 `http(s)://` 时替换）
pub fn unwrap_local_proxy(u: &str) -> String {
    let Ok(parsed) = Url::parse(u) else {
        return u.to_string();
    };
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    if !matches!(host.as_str(), "127.0.0.1" | "localhost" | "[::1]") {
        return u.to_string();
    }
    let Some((_, raw)) = parsed.query_pairs().find(|(k, _)| k == "url") else {
        return u.to_string();
    };
    let mut b64 = raw.replace('-', "+").replace('_', "/");
    let rem = b64.len() % 4;
    if rem != 0 {
        b64.push_str(&"=".repeat(4 - rem));
    }
    let Ok(bytes) = BASE64_STD.decode(b64.as_bytes()) else {
        return u.to_string();
    };
    let decoded = String::from_utf8_lossy(&bytes).trim().to_string();
    let lower = decoded.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        decoded
    } else {
        u.to_string()
    }
}

/// 构造 T4 远程协议请求 URL
fn build_t4_url(site: &Site, params: &[(&str, &str)]) -> Result<String, String> {
    let mut u = Url::parse(&site.api).map_err(|e| format!("无效的 T4 接口地址: {e}"))?;
    {
        let mut pairs = u.query_pairs_mut();
        for &(k, v) in params {
            if !v.is_empty() {
                pairs.append_pair(k, v);
            }
        }
    }
    if let Some(ext) = site.ext.as_deref().filter(|s| !s.is_empty()) {
        let has_ext = u.query_pairs().any(|(k, _)| k == "ext");
        if !has_ext {
            u.query_pairs_mut().append_pair("ext", ext);
        }
    }
    Ok(u.to_string())
}

/// 从 JSON 对象中提取分页最大页数
fn parse_html_page_count(doc: &Html, page: usize, list_len: usize) -> usize {
    static PAGE_RE: OnceLock<Regex> = OnceLock::new();
    let re = PAGE_RE.get_or_init(|| Regex::new(r"(?i)---(\d+)---\.html|page[=/](\d+)").unwrap());
    let mut page_count = if list_len > 0 { page + 1 } else { page };
    for el in select_doc(doc, "#page a, .page a, .pagination a") {
        let href = el.value().attr("href").unwrap_or("");
        if let Some(caps) = re.captures(href) {
            if let Some(n) = caps
                .get(1)
                .or_else(|| caps.get(2))
                .and_then(|m| m.as_str().parse::<usize>().ok())
            {
                page_count = page_count.max(n);
            }
        }
    }
    page_count
}

/// 解析 `ext` JSON 配置中的自定义路径模板
fn ext_path(site: &Site, key: &str) -> Option<String> {
    let raw = site.ext.as_deref()?;
    let val: Value = serde_json::from_str(raw).ok()?;
    val.get("paths")
        .and_then(|p| p.get(key))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// 抓取蜘蛛站点首页（分类树与片单）
pub async fn spider_home(
    domains: &DomainPool,
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    site: &Site,
) -> Result<SpiderHomeResult, String> {
    if site.site_type.is_t4() {
        let url = build_t4_url(site, &[("ac", "list")])?;
        let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
        let data: Value = http
            .fetch_json(
                &url,
                RequestOptions {
                    headers: site.header.clone().unwrap_or_default(),
                    timeout_secs: Some(timeout),
                    ..Default::default()
                },
            )
            .await?;
        let classes = crate::category::normalize_classes(data.get("class"));
        let list = crate::cms::as_array(data.get("list"))
            .into_iter()
            .map(|v| crate::search::cms_item_to_vod(v, site))
            .collect();
        return Ok(SpiderHomeResult { classes, list });
    }
    let (html, base_url) = fetch_html(domains, sources, store, http, site, "/").await?;
    let doc = Html::parse_document(&html);
    Ok(SpiderHomeResult {
        classes: parse_classes(&doc),
        list: parse_vod_cards(&doc, &base_url, site),
    })
}

/// 抓取蜘蛛站点指定分类与页码的片单
pub async fn spider_category(
    domains: &DomainPool,
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    site: &Site,
    type_id: &str,
    page: usize,
) -> Result<SpiderCategoryResult, String> {
    if site.site_type.is_t4() {
        let url = build_t4_url(
            site,
            &[("ac", "detail"), ("t", type_id), ("pg", &page.to_string())],
        )?;
        let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
        let data: Value = http
            .fetch_json(
                &url,
                RequestOptions {
                    headers: site.header.clone().unwrap_or_default(),
                    timeout_secs: Some(timeout),
                    ..Default::default()
                },
            )
            .await?;
        let list: Vec<Vod> = crate::cms::as_array(data.get("list"))
            .into_iter()
            .map(|v| crate::search::cms_item_to_vod(v, site))
            .collect();
        let page_count = data
            .get("pagecount")
            .and_then(Value::as_u64)
            .map(|n| n as usize)
            .filter(|&n| n > 0)
            .unwrap_or_else(|| if list.is_empty() { page } else { page + 1 });
        return Ok(SpiderCategoryResult {
            page,
            page_count,
            list,
        });
    }

    let tpl = site.spider_template.as_deref().unwrap_or("wogg");
    let custom = ext_path(site, "category");
    let candidates: Vec<String> = if let Some(c) = custom {
        vec![c]
    } else if tpl == "fishcloud" {
        vec![
            "/index.php/vod/show/id/{tid}/page/{pg}.html".into(),
            "/index.php/vodshow/{tid}--------{pg}---.html".into(),
        ]
    } else {
        vec!["/index.php/vodshow/{tid}--------{pg}---.html".into()]
    };

    let enc_tid: String = url::form_urlencoded::byte_serialize(type_id.as_bytes()).collect();
    let mut last_err = None;
    for path_tpl in candidates {
        let path = path_tpl
            .replace("{tid}", &enc_tid)
            .replace("{pg}", &page.to_string());
        match fetch_html(domains, sources, store, http, site, &path).await {
            Ok((html, base_url)) => {
                let doc = Html::parse_document(&html);
                let list = parse_vod_cards(&doc, &base_url, site);
                let page_count = parse_html_page_count(&doc, page, list.len());
                return Ok(SpiderCategoryResult {
                    page,
                    page_count,
                    list,
                });
            }
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| "分类页加载失败".to_string()))
}

/// 在蜘蛛站点上执行关键词搜索
pub async fn spider_search(
    domains: &DomainPool,
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    site: &Site,
    wd: &str,
    limit: usize,
) -> Result<Vec<Vod>, String> {
    if site.site_type.is_t4() {
        let url = build_t4_url(site, &[("wd", wd), ("pg", "1")])?;
        let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
        let data: Value = http
            .fetch_json(
                &url,
                RequestOptions {
                    headers: site.header.clone().unwrap_or_default(),
                    timeout_secs: Some(timeout),
                    ..Default::default()
                },
            )
            .await?;
        let mut list: Vec<Vod> = crate::cms::as_array(data.get("list"))
            .into_iter()
            .map(|v| crate::search::cms_item_to_vod(v, site))
            .collect();
        list.truncate(limit);
        return Ok(list);
    }

    let tpl = site.spider_template.as_deref().unwrap_or("wogg");
    let custom = ext_path(site, "search");
    let candidates: Vec<String> = if let Some(c) = custom {
        vec![c]
    } else if tpl == "fishcloud" {
        vec![
            "/index.php/vod/search/wd/{wd}.html".into(),
            "/index.php/vodsearch/-------------.html?wd={wd}".into(),
        ]
    } else {
        vec![
            "/index.php/vodsearch/-------------.html?wd={wd}".into(),
            "/vodsearch/-------------.html?wd={wd}".into(),
        ]
    };

    let enc_wd: String = url::form_urlencoded::byte_serialize(wd.as_bytes()).collect();
    let count = candidates.len();
    let mut last_err = None;
    for path_tpl in candidates {
        let path = path_tpl
            .replace("{wd}", &enc_wd)
            .replace("{kw}", &enc_wd)
            .replace("{keyword}", &enc_wd);
        match fetch_html(domains, sources, store, http, site, &path).await {
            Ok((html, base_url)) => {
                let doc = Html::parse_document(&html);
                let mut list = parse_vod_cards(&doc, &base_url, site);
                if !list.is_empty() || count == 1 {
                    list.truncate(limit);
                    return Ok(list);
                }
            }
            Err(e) => last_err = Some(e),
        }
    }
    if let Some(err) = last_err {
        Err(err)
    } else {
        Ok(Vec::new())
    }
}

/// 网盘蜘蛛详情页提取出的影片元信息集合
struct SpiderDetailMeta {
    vod_remarks: String,
    vod_year: String,
    vod_area: String,
    vod_actor: String,
    vod_director: String,
    type_name: String,
    vod_score: String,
    vod_content: String,
}

/// 递归收集元素内文本并跳过展开/收起按钮、链接、脚本与样式节点
fn collect_clean_intro_text(node: ElementRef<'_>, out: &mut String) {
    for child in node.children() {
        if let Some(text) = child.value().as_text() {
            out.push_str(text);
        } else if let Some(el_ref) = ElementRef::wrap(child) {
            let tag = el_ref.value().name();
            if matches!(tag, "a" | "script" | "style") {
                continue;
            }
            let cls = el_ref.value().attr("class").unwrap_or("");
            if cls.split_whitespace().any(|c| c == "zk_jj" || c == "sq_jj") {
                continue;
            }
            collect_clean_intro_text(el_ref, out);
        }
    }
}

/// 从玩偶/木偶/鱼云等网盘蜘蛛详情页 HTML 提取年代、地区、演职员、评分与剧情简介
fn parse_spider_detail_meta(doc: &Html) -> SpiderDetailMeta {
    static YEAR_RE: OnceLock<Regex> = OnceLock::new();
    static SCORE_RE: OnceLock<Regex> = OnceLock::new();
    static FOLD_RE: OnceLock<Regex> = OnceLock::new();
    let year_re = YEAR_RE.get_or_init(|| Regex::new(r"^(19|20)\d{2}$").unwrap());
    let score_re = SCORE_RE.get_or_init(|| Regex::new(r"\d+(?:\.\d+)?").unwrap());
    let fold_re = FOLD_RE.get_or_init(|| Regex::new(r"\[(?:展开全部|收起部分)\]").unwrap());

    let mut vod_remarks = select_doc(doc, ".module-info-tag-link")
        .into_iter()
        .next()
        .map(|el| collapse_ws(&el.text().collect::<String>()))
        .unwrap_or_default();
    let mut vod_year = String::new();
    let mut vod_area = String::new();
    let mut vod_actor = String::new();
    let mut vod_director = String::new();
    let mut type_name = String::new();
    let mut vod_score = String::new();
    let mut vod_content = select_doc(
        doc,
        ".module-info-introduction-content, .vod_content, .detail-content",
    )
    .into_iter()
    .next()
    .map(|el| collapse_ws(&el.text().collect::<String>()))
    .unwrap_or_default();

    let aux_tags: Vec<String> = select_doc(doc, ".video-info-aux a, .module-info-tag-link a")
        .into_iter()
        .map(|el| collapse_ws(&el.text().collect::<String>()))
        .filter(|s| !s.is_empty())
        .collect();
    if !aux_tags.is_empty() {
        let year_idx = aux_tags.iter().position(|t| year_re.is_match(t));
        if let Some(yi) = year_idx {
            vod_year = aux_tags[yi].clone();
            if let Some(area) = aux_tags.get(yi + 1) {
                vod_area = area.clone();
            }
        }
        let types: Vec<String> = aux_tags
            .iter()
            .enumerate()
            .filter(|(i, _)| year_idx.map(|yi| *i != yi && *i != yi + 1).unwrap_or(true))
            .map(|(_, t)| t.clone())
            .take(3)
            .collect();
        if !types.is_empty() {
            type_name = types.join(" / ");
        }
    }

    for row in select_doc(doc, ".video-info-items, .module-info-item") {
        let label = select_all(row, Some(".video-info-itemtitle, .module-info-item-title"))
            .into_iter()
            .next()
            .map(|el| collapse_ws(&el.text().collect::<String>()))
            .unwrap_or_default();
        if label.is_empty() {
            continue;
        }
        let Some(val_node) = select_all(row, Some(".video-info-item, .module-info-item-content"))
            .into_iter()
            .next()
        else {
            continue;
        };

        let join_links = || -> String {
            let links: Vec<String> = select_all(val_node, Some("a"))
                .into_iter()
                .map(|a| collapse_ws(&a.text().collect::<String>()))
                .filter(|s| !s.is_empty())
                .collect();
            if !links.is_empty() {
                links.join(" / ")
            } else {
                collapse_ws(&val_node.text().collect::<String>())
                    .trim_matches('/')
                    .trim()
                    .to_string()
            }
        };

        if label.contains("导演") {
            vod_director = join_links();
        } else if label.contains("主演") || label.contains("演员") {
            vod_actor = join_links();
        } else if label.contains("年代") || label.contains("年份") || label.contains("上映") {
            let v = join_links();
            if !v.is_empty() {
                vod_year = v;
            }
        } else if label.contains("地区") {
            let v = join_links();
            if !v.is_empty() {
                vod_area = v;
            }
        } else if label.contains("备注") || label.contains("更新") || label.contains("状态") {
            let v = collapse_ws(&val_node.text().collect::<String>());
            if !v.is_empty() {
                vod_remarks = v;
            }
        } else if label.contains("豆瓣") || label.contains("评分") {
            let raw = val_node.text().collect::<String>();
            if let Some(m) = score_re.find(&raw) {
                vod_score = m.as_str().to_string();
            }
        } else if label.contains("剧情") || label.contains("简介") {
            let target = select_all(val_node, Some(".sqjj_a"))
                .into_iter()
                .next()
                .unwrap_or(val_node);
            let mut raw = String::new();
            collect_clean_intro_text(target, &mut raw);
            let cleaned = fold_re.replace_all(&collapse_ws(&raw), "").trim().to_string();
            if !cleaned.is_empty() {
                vod_content = cleaned;
            }
        }
    }

    SpiderDetailMeta {
        vod_remarks,
        vod_year,
        vod_area,
        vod_actor,
        vod_director,
        type_name,
        vod_score,
        vod_content,
    }
}

/// 抓取蜘蛛站点影片详情并将网盘分享链接解析为可播线路
pub async fn spider_detail(
    domains: &DomainPool,
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    netdisk: &NetdiskManager,
    site: &Site,
    vod_id: &str,
) -> Result<VodDetail, String> {
    if site.site_type.is_t4() {
        let url = build_t4_url(site, &[("ac", "detail"), ("ids", vod_id)])?;
        let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
        let data: Value = http
            .fetch_json(
                &url,
                RequestOptions {
                    headers: site.header.clone().unwrap_or_default(),
                    timeout_secs: Some(timeout),
                    ..Default::default()
                },
            )
            .await?;
        let raw = crate::cms::as_array(data.get("list"))
            .into_iter()
            .next()
            .unwrap_or(&data);
        let base = crate::search::cms_item_to_vod(raw, site);
        let from = raw.get("vod_play_from").and_then(Value::as_str).unwrap_or("");
        let play_url = raw.get("vod_play_url").and_then(Value::as_str).unwrap_or("");
        let note = raw.get("vod_play_note").and_then(Value::as_str).unwrap_or("");
        let mut lines = crate::detail::parse_lines(from, play_url, note);
        let mut notice_msgs = Vec::new();
        let shares = netdisk.shares_from_play_urls(from, play_url);
        if !shares.is_empty() {
            let (nd_lines, nd_notices) = netdisk.resolve_shares_to_lines(store, http, &shares).await;
            if !nd_lines.is_empty() {
                lines = nd_lines;
            }
            notice_msgs.extend(nd_notices.into_iter().map(|n| n.message));
        }
        return Ok(VodDetail {
            vod_id: base.vod_id,
            vod_name: base.vod_name,
            vod_pic: base.vod_pic,
            vod_remarks: base.vod_remarks,
            vod_year: base.vod_year,
            vod_area: base.vod_area,
            vod_actor: base.vod_actor,
            vod_director: base.vod_director,
            type_name: base.type_name,
            vod_score: base.vod_score,
            vod_content: raw
                .get("vod_content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            site_key: base.site_key,
            site_name: base.site_name,
            source_id: base.source_id,
            lines,
            netdisk_notices: if notice_msgs.is_empty() {
                None
            } else {
                Some(notice_msgs)
            },
        });
    }

    let tpl = site.spider_template.as_deref().unwrap_or("wogg");
    let target = if vod_id.to_ascii_lowercase().starts_with("http") {
        vod_id.to_string()
    } else if tpl == "fishcloud" {
        format!("/index.php/vod/detail/id/{vod_id}.html")
    } else {
        format!("/index.php/voddetail/{vod_id}.html")
    };
    let (html, base_url) = fetch_html(domains, sources, store, http, site, &target).await?;
    let (title, pic, meta) = {
        let doc = Html::parse_document(&html);
        let title = select_doc(&doc, ".module-info-heading h1, h1.page-title, .detail-title, h1")
            .into_iter()
            .next()
            .map(|el| collapse_ws(&el.text().collect::<String>()))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                select_doc(&doc, "title")
                    .into_iter()
                    .next()
                    .map(|el| collapse_ws(el.text().collect::<String>().split('-').next().unwrap_or("")))
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| vod_id.to_string());
        let pic = select_doc(&doc, ".module-info-poster img, .poster img, .module-item-pic img")
            .into_iter()
            .next()
            .map(|img| absolutize(&pick_attr(img, &["data-original", "data-src", "src"]), &base_url))
            .unwrap_or_default();
        let meta = parse_spider_detail_meta(&doc);
        (title, pic, meta)
    };

    let share_urls = extract_share_links(&html);
    let shares = netdisk.match_share_urls(&share_urls);
    let (lines, notices): (Vec<Line>, Vec<String>) = if !shares.is_empty() {
        let (nd_lines, nd_notices) = netdisk.resolve_shares_to_lines(store, http, &shares).await;
        (
            nd_lines,
            nd_notices.into_iter().map(|n| n.message).collect(),
        )
    } else {
        (Vec::new(), Vec::new())
    };

    Ok(VodDetail {
        vod_id: vod_id.to_string(),
        vod_name: title,
        vod_pic: pic,
        vod_remarks: meta.vod_remarks,
        vod_year: meta.vod_year,
        vod_area: meta.vod_area,
        vod_actor: meta.vod_actor,
        vod_director: meta.vod_director,
        type_name: meta.type_name,
        vod_score: meta.vod_score,
        vod_content: meta.vod_content,
        site_key: site.key.clone(),
        site_name: site.name.clone(),
        source_id: site.source_id.clone(),
        lines,
        netdisk_notices: if notices.is_empty() { None } else { Some(notices) },
    })
}

/// 调用 T4 接口将播放标识换算为真实播放地址
pub async fn spider_play_t4(
    store: &Store,
    http: &HttpClient,
    site: &Site,
    play_url: &str,
    flag: Option<&str>,
) -> Result<(String, HashMap<String, String>), String> {
    let url = build_t4_url(
        site,
        &[("play", play_url), ("flag", flag.unwrap_or(""))],
    )?;
    let timeout = site.timeout.unwrap_or_else(|| get_settings(store).timeout as u64);
    let data: Value = http
        .fetch_json(
            &url,
            RequestOptions {
                headers: site.header.clone().unwrap_or_default(),
                timeout_secs: Some(timeout),
                ..Default::default()
            },
        )
        .await?;
    let picked = data
        .get("url")
        .map(first_playable)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| play_url.to_string());
    let unwrapped = unwrap_local_proxy(&picked);
    let headers: HashMap<String, String> = data
        .get("header")
        .and_then(Value::as_object)
        .map(|obj| {
            obj.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default();
    Ok((unwrapped, headers))
}

/// 对蜘蛛站点执行一次首页抓取连通性测试
pub async fn spider_test(
    domains: &DomainPool,
    sources: &SourceManager,
    store: &Store,
    http: &HttpClient,
    site: &Site,
) -> TestResult {
    let start = Instant::now();
    match spider_home(domains, sources, store, http, site).await {
        Ok(home) => {
            let ms = start.elapsed().as_millis() as u64;
            let host = domains
                .active_domain(site)
                .and_then(|d| Url::parse(&d).ok().and_then(|u| u.host_str().map(str::to_string)))
                .unwrap_or_default();
            if home.list.is_empty() && home.classes.is_empty() {
                TestResult {
                    ok: false,
                    ms,
                    message: format!("页面可访问({host})，但未解析出片单或分类"),
                    sample: None,
                }
            } else {
                TestResult {
                    ok: true,
                    ms,
                    message: format!(
                        "正常({host}) · {} 条片单 / {} 个分类",
                        home.list.len(),
                        home.classes.len()
                    ),
                    sample: home.list.first().map(|v| v.vod_name.clone()),
                }
            }
        }
        Err(e) => TestResult {
            ok: false,
            ms: start.elapsed().as_millis() as u64,
            message: e,
            sample: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extracts_first_non_local_playable_and_unwraps_b64_proxy() {
        let b64 = BASE64_STD.encode("https://cdn.example/video.m3u8");
        let proxy = format!("http://127.0.0.1:9997/download?url={b64}");
        assert_eq!(unwrap_local_proxy(&proxy), "https://cdn.example/video.m3u8");
        let v = json!(["标清", proxy, "原画", "https://real.example/4k.mp4"]);
        assert_eq!(first_playable(&v), "https://real.example/4k.mp4");
    }

    #[test]
    fn extracts_unique_netdisk_share_urls() {
        let html = r#"
            <a href="https://pan.quark.cn/s/abc123">quark</a>
            <span>https://pan.quark.cn/s/abc123</span>
            <div>https://www.alipan.com/s/xyz789</div>
        "#;
        let shares = extract_share_links(html);
        assert_eq!(shares.len(), 2);
    }

    #[test]
    fn parses_wogg_detail_metadata_and_intro() {
        let html = r##"
            <div class="video-info-aux">
                <a href="#">动画</a><a href="#">2025</a><a href="#">中国大陆</a>
            </div>
            <div class="video-info-items">
                <span class="video-info-itemtitle">导演：</span>
                <div class="video-info-item"><a href="#">张导</a></div>
            </div>
            <div class="video-info-items">
                <span class="video-info-itemtitle">主演：</span>
                <div class="video-info-item"><a href="#">张三</a><a href="#">李四</a></div>
            </div>
            <div class="video-info-items">
                <span class="video-info-itemtitle">豆瓣：</span>
                <div class="video-info-item">8.9分</div>
            </div>
            <div class="video-info-items">
                <span class="video-info-itemtitle">剧情：</span>
                <div class="video-info-item">
                    <span class="sqjj_a">这是一段完整剧情简介[收起部分]<a class="sq_jj">收起</a></span>
                </div>
            </div>
        "##;
        let doc = Html::parse_document(html);
        let meta = parse_spider_detail_meta(&doc);
        assert_eq!(meta.vod_year, "2025");
        assert_eq!(meta.vod_area, "中国大陆");
        assert_eq!(meta.type_name, "动画");
        assert_eq!(meta.vod_director, "张导");
        assert_eq!(meta.vod_actor, "张三 / 李四");
        assert_eq!(meta.vod_score, "8.9");
        assert_eq!(meta.vod_content, "这是一段完整剧情简介");
    }
}
