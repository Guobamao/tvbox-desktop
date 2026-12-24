//! TVBox 配置源解析与站点类型归一化模块（兼容标准 TVBox 与桌面简洁方言，首版禁用 `js_spider`）

use crate::http::{parse_loose_json, HttpClient, RequestOptions};
use crate::types::{
    ConfigHeaderRule, ConfigSource, HtmlRules, LiveSource, ParseItem, ParsedConfig, Site,
    SiteStyle, SiteType,
};
use regex::Regex;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

/// 站点归一化时传入的来源上下文与默认请求配置
#[derive(Debug, Clone, Default)]
pub struct SiteNormalizeContext {
    pub source_id: String,
    pub source_name: String,
    pub default_timeout: Option<u64>,
    pub default_header: HashMap<String, String>,
}

/// 生成 FNV-1a 稳定短哈希，用于在站点缺少 `key` 时构造唯一标识
fn short_hash(input: &str) -> String {
    let mut h: u32 = 0x811c9dc5;
    for b in input.bytes() {
        h ^= b as u32;
        h = h.wrapping_mul(0x01000193);
    }
    radix36(h)
}

/// 将 `u32` 转换为小写 36 进制字符串
fn radix36(mut n: u32) -> String {
    if n == 0 {
        return "0".to_string();
    }
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize] as char);
        n /= 36;
    }
    out.into_iter().rev().collect()
}

/// 规范化 HTTP(S) 域名或完整 URL 并去除末尾斜杠
fn normalize_http_url(raw: &str) -> String {
    static BARE_DOMAIN_RE: OnceLock<Regex> = OnceLock::new();
    let s = raw.trim().trim_end_matches('/');
    if s.is_empty() {
        return String::new();
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return s.to_string();
    }
    if BARE_DOMAIN_RE
        .get_or_init(|| Regex::new(r"(?i)^[\w.-]+\.[a-z]{2,}").unwrap())
        .is_match(s)
    {
        return format!("https://{s}");
    }
    String::new()
}

/// 将 `ext` 对象或 JSON 字符串解析为键值对映射
fn parse_ext_object(raw_ext: Option<&Value>) -> Option<Map<String, Value>> {
    match raw_ext {
        Some(Value::Object(map)) => Some(map.clone()),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.starts_with('{') {
                serde_json::from_str::<Value>(trimmed)
                    .ok()
                    .and_then(|v| v.as_object().cloned())
            } else {
                None
            }
        }
        _ => None,
    }
}

/// 从 `ext.site` / `ext.domains` 或 API 地址中提取去重后的备用域名列表
pub fn parse_ext_sites(raw_ext: Option<&Value>, raw_api: &str) -> Vec<String> {
    let mut out = Vec::new();
    let push_val = |v: &Value, buf: &mut Vec<String>| {
        fn inner(val: &Value, buf: &mut Vec<String>) {
            match val {
                Value::Array(arr) => {
                    for item in arr {
                        inner(item, buf);
                    }
                }
                Value::String(s) => {
                    for part in s.split(|c| matches!(c, ',' | '\n' | '|' | ';')) {
                        let u = normalize_http_url(part);
                        if !u.is_empty() {
                            buf.push(u);
                        }
                    }
                }
                _ => {}
            }
        }
        inner(v, buf);
    };

    if let Some(obj) = parse_ext_object(raw_ext) {
        for key in ["site", "sites", "domains", "domain", "url"] {
            if let Some(v) = obj.get(key) {
                push_val(v, &mut out);
            }
        }
    } else if let Some(Value::String(s)) = raw_ext {
        let u = normalize_http_url(s);
        if !u.is_empty() {
            out.push(u);
        }
    }

    if out.is_empty() {
        let u = normalize_http_url(raw_api);
        if !u.is_empty() && raw_api.to_ascii_lowercase().starts_with("http") {
            out.push(u);
        }
    }

    let mut seen = HashSet::new();
    out.into_iter().filter(|u| seen.insert(u.clone())).collect()
}

/// 映射已知内置 `csp_*` 蜘蛛名称至原生模板名
fn csp_template(api_lower: &str) -> Option<&'static str> {
    match api_lower {
        "csp_wogg" | "csp_wogg4k" | "csp_woggpan" => Some("wogg"),
        "csp_fishcloud" | "csp_muou" | "csp_mogg" | "csp_labi" | "csp_zhizhen" | "csp_duoduo"
        | "csp_erxiao" | "csp_huban" | "csp_huajuan" | "csp_shayang" | "csp_baling" | "csp_ouge"
        | "csp_xiaomi" => Some("fishcloud"),
        _ => None,
    }
}

/// 将字符串站点类型别名映射为标准 `SiteType`
fn map_string_type(type_key: &str) -> Option<SiteType> {
    match type_key {
        "cms" | "maccms" | "apple" | "apples" | "苹果cms" => Some(SiteType::Code(3)),
        "api" | "json" => Some(SiteType::Code(4)),
        "html" | "web" | "rule" | "rules" | "page" => Some(SiteType::Code(1)),
        "spider" | "jar" | "aggregate" => Some(SiteType::Code(0)),
        "other" => Some(SiteType::Code(2)),
        "netdisk_spider" | "netdisk" | "pan" => Some(SiteType::Kind("netdisk_spider".into())),
        "js_spider" | "js" => Some(SiteType::Kind("js_spider".into())),
        "t4" => Some(SiteType::Kind("t4".into())),
        _ => None,
    }
}

/// 规范化站点 `api` 字段（补全裸域名协议）
fn normalize_api(raw: &str) -> String {
    static SPECIAL_RE: OnceLock<Regex> = OnceLock::new();
    let api = raw.trim();
    if api.is_empty() {
        return String::new();
    }
    let lower = api.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("csp_")
        || lower.ends_with(".js")
        || SPECIAL_RE
            .get_or_init(|| Regex::new(r"(?i)^(?:proxy|file|assets|clan|to)://").unwrap())
            .is_match(api)
    {
        return api.to_string();
    }
    let normalized = normalize_http_url(api);
    if !normalized.is_empty() {
        normalized
    } else {
        api.to_string()
    }
}

/// 将布尔、数字或常见字符串标记归一化为 `bool`
fn flag(raw: Option<&Value>, fallback: bool) -> bool {
    match raw {
        None | Some(Value::Null) => fallback,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|v| v != 0.0).unwrap_or(fallback),
        Some(Value::String(s)) => {
            if let Ok(n) = s.trim().parse::<f64>() {
                n != 0.0
            } else {
                matches!(s.trim().to_ascii_lowercase().as_str(), "true" | "yes" | "1")
            }
        }
        _ => fallback,
    }
}

/// 归一化网页规则站的 `rules` 字段映射
fn normalize_rules(raw: Option<&Value>) -> Option<HtmlRules> {
    let obj = raw?.as_object()?;
    let pick = |keys: &[&str]| -> Option<String> {
        keys.iter().find_map(|k| {
            obj.get(*k)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
    };
    let rules = HtmlRules {
        list: pick(&["list", "vodList", "listRule"]),
        name: pick(&["name", "vodName", "title"]),
        link: pick(&["link", "vodLink", "href"]),
        pic: pick(&["pic", "vodPic", "image"]),
        remarks: pick(&["remarks", "vodRemarks", "note"]),
        search: pick(&["search", "searchUrl"]),
        detail_name: pick(&["detailName"]),
        detail_content: pick(&["detailContent", "content"]),
        play_list: pick(&["playList", "playFrom"]),
        play_item: pick(&["playItem", "playUrl"]),
    };
    if rules == HtmlRules::default() {
        None
    } else {
        Some(rules)
    }
}

/// 根据原始类型、API 名称及 `ext.template` 判定最终站点分类与不可用原因
fn classify_site(
    raw_type: Option<&Value>,
    api: &str,
    ext_obj: Option<&Map<String, Value>>,
    rules: Option<&HtmlRules>,
) -> (SiteType, Option<String>, Option<String>) {
    static CMS_HINT_RE: OnceLock<Regex> = OnceLock::new();
    let api_lower = api.trim().to_ascii_lowercase();
    let ext_tpl = ext_obj
        .and_then(|o| o.get("template"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase());
    let type_key = raw_type
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();

    if type_key == "js_spider" || type_key == "js" || api_lower.ends_with(".js") || api_lower.contains(".js?") {
        return (
            SiteType::Kind("js_spider".into()),
            Some(api.to_string()),
            Some("2.0 首版暂不支持外置 JS 蜘蛛（js_spider）".into()),
        );
    }
    if type_key == "t4" {
        return (SiteType::Kind("t4".into()), None, None);
    }
    if matches!(type_key.as_str(), "netdisk_spider" | "netdisk" | "pan") {
        let tpl = ext_tpl
            .or_else(|| csp_template(&api_lower).map(str::to_string))
            .unwrap_or_else(|| "fishcloud".into());
        return (SiteType::Kind("netdisk_spider".into()), Some(tpl), None);
    }
    if api_lower.starts_with("csp_") {
        if let Some(tpl) = ext_tpl.as_deref().filter(|t| *t == "wogg" || *t == "fishcloud") {
            return (SiteType::Kind("netdisk_spider".into()), Some(tpl.into()), None);
        }
        if let Some(tpl) = csp_template(&api_lower) {
            return (SiteType::Kind("netdisk_spider".into()), Some(tpl.into()), None);
        }
        return (
            SiteType::Code(0),
            None,
            Some(format!("该站点为未适配的 Java Spider（{api}），桌面端不依赖 .jar/.so")),
        );
    }
    if let Some(tpl) = ext_tpl.as_deref().filter(|t| *t == "wogg" || *t == "fishcloud") {
        return (SiteType::Kind("netdisk_spider".into()), Some(tpl.into()), None);
    }
    if let Some(n) = raw_type.and_then(Value::as_u64).filter(|&n| n <= 4) {
        return (SiteType::Code(n as u8), None, None);
    }
    if !type_key.is_empty() {
        if let Some(mapped) = map_string_type(&type_key) {
            return (mapped, None, None);
        }
        if let Ok(n) = type_key.parse::<u8>() {
            if n <= 4 {
                return (SiteType::Code(n), None, None);
            }
        }
        return (SiteType::Code(2), None, None);
    }
    if rules.map(|r| r.list.is_some() || r.search.is_some()).unwrap_or(false) {
        return (SiteType::Code(1), None, None);
    }
    if CMS_HINT_RE
        .get_or_init(|| Regex::new(r"(?i)provide/vod|api\.php|/vod/").unwrap())
        .is_match(api)
    {
        return (SiteType::Code(3), None, None);
    }
    if !api.is_empty() {
        (SiteType::Code(4), None, None)
    } else {
        (SiteType::Code(2), None, None)
    }
}

/// 将原始 JSON 对象转换为标准 `Site` 结构
pub fn normalize_site(input: &Value, ctx: &SiteNormalizeContext) -> Option<Site> {
    static LOCAL_PROTO_RE: OnceLock<Regex> = OnceLock::new();
    let raw = input.as_object()?;
    let name = raw
        .get("name")
        .or_else(|| raw.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let raw_api = raw
        .get("api")
        .or_else(|| raw.get("url"))
        .and_then(Value::as_str)
        .or_else(|| {
            raw.get("ext")
                .and_then(Value::as_object)
                .and_then(|e| e.get("api"))
                .and_then(Value::as_str)
        })
        .unwrap_or("");
    let api = normalize_api(raw_api);
    if name.is_empty() && api.is_empty() {
        return None;
    }

    let ext_obj = parse_ext_object(raw.get("ext"));
    let rules = normalize_rules(
        raw.get("rules")
            .or_else(|| ext_obj.as_ref().and_then(|o| o.get("rules"))),
    );
    let key = raw
        .get("key")
        .or_else(|| raw.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("csp_{}", short_hash(&format!("{name}|{api}"))));

    let (site_type, spider_template, mut unsupported) =
        classify_site(raw.get("type"), &api, ext_obj.as_ref(), rules.as_ref());
    let sites = if matches!(&site_type, SiteType::Kind(k) if k == "netdisk_spider" || k == "js_spider")
    {
        let raw_http = if api.to_ascii_lowercase().starts_with("http") {
            api.as_str()
        } else {
            ""
        };
        let list = parse_ext_sites(raw.get("ext"), raw_http);
        if list.is_empty() {
            None
        } else {
            Some(list)
        }
    } else {
        None
    };

    let mut header = ctx.default_header.clone();
    if let Some(hobj) = raw.get("header").and_then(Value::as_object) {
        for (k, v) in hobj {
            if let Some(vs) = v.as_str() {
                header.insert(k.clone(), vs.to_string());
            }
        }
    }

    let mut searchable = flag(raw.get("searchable"), true);
    let mut quick_search = flag(raw.get("quickSearch"), searchable);
    let filterable = flag(
        raw.get("filterable"),
        site_type.is_cms() || site_type.is_spider(),
    );

    if unsupported.is_none() {
        if matches!(&site_type, SiteType::Kind(k) if k == "netdisk_spider") && sites.is_none() {
            unsupported = Some("网盘蜘蛛缺少站点域名（请在 ext.site 配置至少一个网址）".into());
        } else if site_type.is_t4() && !api.to_ascii_lowercase().starts_with("http") {
            unsupported = Some("T4 站点需要 http(s):// 接口地址".into());
        } else if !site_type.is_spider()
            && (api.is_empty()
                || LOCAL_PROTO_RE
                    .get_or_init(|| Regex::new(r"(?i)^(?:proxy|assets|file|clan|to):").unwrap())
                    .is_match(&api))
        {
            unsupported = Some("该站点依赖内置 Spider 或本地资源，桌面端无法直接请求".into());
        } else if matches!(site_type, SiteType::Code(0)) {
            unsupported = Some("需要配套 Spider（jar/dex），桌面端无法运行".into());
        } else if matches!(site_type, SiteType::Code(2)) {
            unsupported = Some("未知站点类型，暂不支持".into());
        }
    }
    if unsupported.is_some() {
        searchable = false;
        quick_search = false;
    }

    let ext_str = match raw.get("ext") {
        Some(Value::String(s)) => Some(s.clone()),
        Some(v) if !v.is_null() => serde_json::to_string(v).ok(),
        _ => None,
    };
    let categories = raw.get("categories").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect()
    });
    let style = raw.get("style").and_then(Value::as_object).map(|s| SiteStyle {
        style_type: s.get("type").and_then(Value::as_str).map(str::to_string),
        ratio: s.get("ratio").and_then(Value::as_f64),
    });

    Some(Site {
        name: if name.is_empty() { key.clone() } else { name },
        key,
        site_type,
        api,
        ext: ext_str,
        jar: raw.get("jar").and_then(Value::as_str).map(str::to_string),
        searchable,
        quick_search,
        filterable,
        player_type: raw
            .get("playerType")
            .and_then(Value::as_u64)
            .map(|n| n as u32)
            .unwrap_or(1),
        categories,
        style,
        header: if header.is_empty() { None } else { Some(header) },
        timeout: raw
            .get("timeout")
            .and_then(Value::as_u64)
            .filter(|&n| n > 0)
            .or(ctx.default_timeout),
        source_id: ctx.source_id.clone(),
        source_name: ctx.source_name.clone(),
        enabled: flag(raw.get("enabled"), true),
        rules,
        spider_template,
        sites,
        active_site: None,
        health: None,
        unsupported,
    })
}

/// 归一化配置中的解析接口列表
fn normalize_parses(raw: Option<&Value>) -> Vec<ParseItem> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let url = obj.get("url")?.as_str()?.trim().to_string();
            if url.is_empty() {
                return None;
            }
            Some(ParseItem {
                name: obj
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("未命名解析")
                    .to_string(),
                parse_type: obj
                    .get("type")
                    .and_then(Value::as_u64)
                    .map(|n| n as u32)
                    .unwrap_or(1),
                url,
                ext: obj.get("ext").cloned(),
            })
        })
        .collect()
}

/// 归一化配置中的直播源列表并过滤本地伪协议
fn normalize_lives(raw: Option<&Value>) -> Vec<LiveSource> {
    static LOCAL_PROTO_RE: OnceLock<Regex> = OnceLock::new();
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        if let Some(s) = item.as_str() {
            out.push(LiveSource {
                name: "直播源".into(),
                live_type: Value::from(0),
                url: s.to_string(),
                epg: None,
            });
            continue;
        }
        let Some(obj) = item.as_object() else {
            continue;
        };
        let url = obj
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if url.is_empty()
            || LOCAL_PROTO_RE
                .get_or_init(|| Regex::new(r"(?i)^(?:proxy|assets|clan|file|to):").unwrap())
                .is_match(&url)
        {
            continue;
        }
        out.push(LiveSource {
            name: obj
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("直播源")
                .to_string(),
            live_type: obj.get("type").cloned().unwrap_or_else(|| Value::from(0)),
            url,
            epg: obj.get("epg").and_then(Value::as_str).map(str::to_string),
        });
    }
    out
}

/// 归一化全局域名请求头注入规则
fn normalize_header_rules(raw: Option<&Value>) -> Vec<ConfigHeaderRule> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let host = obj.get("host")?.as_str()?.trim().to_string();
            let hobj = obj.get("header")?.as_object()?;
            let header: HashMap<String, String> = hobj
                .iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect();
            Some(ConfigHeaderRule { host, header })
        })
        .collect()
}

/// 将任意兼容的配置 JSON 归一化为内部 `ParsedConfig`
pub fn parse_config(raw_input: &Value, ctx: &SiteNormalizeContext) -> ParsedConfig {
    let raw = raw_input.as_object();
    let ext = raw.and_then(|o| o.get("tvboxDesktop")).and_then(Value::as_object);
    let settings = raw.and_then(|o| o.get("settings")).and_then(Value::as_object);

    let mut default_header = ctx.default_header.clone();
    if let Some(hobj) = raw.and_then(|o| o.get("header")).and_then(Value::as_object) {
        for (k, v) in hobj {
            if let Some(s) = v.as_str() {
                default_header.insert(k.clone(), s.to_string());
            }
        }
    }
    let default_timeout = ext
        .and_then(|o| o.get("timeout"))
        .or_else(|| settings.and_then(|o| o.get("timeout")))
        .and_then(Value::as_u64)
        .filter(|&n| n > 0)
        .or(ctx.default_timeout);
    let site_ctx = SiteNormalizeContext {
        source_id: ctx.source_id.clone(),
        source_name: ctx.source_name.clone(),
        default_timeout,
        default_header,
    };

    let mut seen = HashSet::new();
    let mut sites = Vec::new();
    if let Some(arr) = raw.and_then(|o| o.get("sites")).and_then(Value::as_array) {
        for item in arr {
            if let Some(site) = normalize_site(item, &site_ctx) {
                if seen.insert(site.key.clone()) {
                    sites.push(site);
                }
            }
        }
    }

    let name = raw
        .and_then(|o| o.get("name"))
        .or_else(|| ext.and_then(|o| o.get("name")))
        .and_then(Value::as_str)
        .unwrap_or_else(|| {
            if ctx.source_name.is_empty() {
                "未命名配置"
            } else {
                ctx.source_name.as_str()
            }
        })
        .to_string();

    ParsedConfig {
        name,
        notice: raw
            .and_then(|o| o.get("notice"))
            .and_then(Value::as_str)
            .map(str::to_string),
        sites,
        parses: normalize_parses(raw.and_then(|o| o.get("parses"))),
        lives: normalize_lives(raw.and_then(|o| o.get("lives"))),
        flags: raw
            .and_then(|o| o.get("flags"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        headers: normalize_header_rules(
            raw.and_then(|o| o.get("headers"))
                .or_else(|| settings.and_then(|o| o.get("headers"))),
        ),
        raw: raw_input.clone(),
    }
}

/// 从远程 URL 或本地 JSON 文件加载并解析配置源
pub async fn load_config_source(
    http: &HttpClient,
    source: &ConfigSource,
    timeout_secs: u64,
) -> Result<ParsedConfig, String> {
    let json: Value = if source.kind == "file" {
        let text = tokio::fs::read_to_string(&source.url)
            .await
            .map_err(|e| format!("读取本地配置失败: {e}"))?;
        parse_loose_json(&text)?
    } else {
        http.fetch_json(
            &source.url,
            RequestOptions {
                timeout_secs: Some(timeout_secs),
                ..Default::default()
            },
        )
        .await?
    };
    let ctx = SiteNormalizeContext {
        source_id: source.id.clone(),
        source_name: source.name.clone(),
        default_timeout: Some(timeout_secs),
        default_header: HashMap::new(),
    };
    Ok(parse_config(&json, &ctx))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn normalizes_site_types_and_flags_js_spider_unsupported() {
        let ctx = SiteNormalizeContext {
            source_id: "s1".into(),
            source_name: "测试源".into(),
            ..Default::default()
        };
        let cfg = parse_config(
            &json!({
                "name": "测试订阅",
                "sites": [
                    { "key": "c1", "name": "CMS", "type": "cms", "api": "https://a.example/vod" },
                    { "key": "h1", "name": "HTML", "type": "html", "api": "https://b.example/s?wd={wd}", "rules": { "list": ".item" } },
                    { "key": "w1", "name": "Wogg", "type": 3, "api": "csp_Wogg", "ext": { "site": ["https://w1.example", "https://w2.example"] } },
                    { "key": "j1", "name": "JS", "type": "js_spider", "api": "demo.js" },
                    { "key": "u1", "name": "Java", "type": 3, "api": "csp_UnknownJar" }
                ]
            }),
            &ctx,
        );
        assert_eq!(cfg.sites.len(), 5);
        assert_eq!(cfg.sites[0].site_type, SiteType::Code(3));
        assert_eq!(cfg.sites[1].site_type, SiteType::Code(1));
        assert_eq!(cfg.sites[2].site_type, SiteType::Kind("netdisk_spider".into()));
        assert_eq!(cfg.sites[2].spider_template.as_deref(), Some("wogg"));
        assert_eq!(cfg.sites[2].sites.as_ref().unwrap().len(), 2);
        assert!(cfg.sites[3].unsupported.is_some());
        assert!(!cfg.sites[3].searchable);
        assert!(cfg.sites[4].unsupported.is_some());
    }
}
