//! 播放地址解析模块，识别直链媒体、调用 T4 接口及轮询配置的解析接口提取真实流地址

use crate::http::{decode_response, parse_loose_json, HttpClient, RequestOptions};
use crate::netdisk::NetdiskManager;
use crate::proxy::LocalProxy;
use crate::sites::get_site;
use crate::sources::SourceManager;
use crate::spider::{spider_play_t4, DomainPool};
use crate::store::Store;
use crate::types::{ParseItem, ParseResult};
use regex::Regex;
use serde_json::Value;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use url::form_urlencoded;

/// 单条解析接口超时秒数
const PARSE_TIMEOUT_SECS: u64 = 8;
/// 单次轮询解析的总时间预算（24 秒）
const PARSE_BUDGET: Duration = Duration::from_secs(24);
/// JSON 中常见的播放地址键名
const URL_KEYS: &[&str] = &["url", "playurl", "play_url", "m3u8", "src", "video", "link", "address"];

/// 判断地址是否为可直接交给播放器的媒体直链
pub fn is_direct_media(raw: &str) -> bool {
    static MEDIA_RE: OnceLock<Regex> = OnceLock::new();
    let url = raw.trim();
    if url.is_empty() {
        return false;
    }
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("rtmp:") || lower.starts_with("rtsp:") || lower.starts_with("file:") {
        return true;
    }
    MEDIA_RE
        .get_or_init(|| Regex::new(r"(?i)\.(?:m3u8|mp4|flv|mkv|ts|mov|avi|webm|m4v|mpd|mp3|m4a)(?:\?|#|$)").unwrap())
        .is_match(url)
}

/// 将目标播放页 URL 拼接到解析接口模板上
pub fn build_parse_url(template: &str, target: &str) -> Result<String, String> {
    static PLACEHOLDER_RE: OnceLock<Regex> = OnceLock::new();
    static TRAILING_EQ_RE: OnceLock<Regex> = OnceLock::new();
    let tpl = template.trim();
    if tpl.is_empty() {
        return Err("解析接口地址为空".to_string());
    }
    let enc: String = form_urlencoded::byte_serialize(target.as_bytes()).collect();
    let re = PLACEHOLDER_RE.get_or_init(|| Regex::new(r"(?i)\{url\}").unwrap());
    if re.is_match(tpl) {
        return Ok(re.replace_all(tpl, enc.as_str()).into_owned());
    }
    if TRAILING_EQ_RE
        .get_or_init(|| Regex::new(r"[?&][^=&]*=$").unwrap())
        .is_match(tpl)
    {
        return Ok(format!("{tpl}{enc}"));
    }
    let sep = if tpl.contains('?') { '&' } else { '?' };
    Ok(format!("{tpl}{sep}url={enc}"))
}

/// 反转义 JSON/HTML 中的 URL 转义字符
fn unescape_url(raw: &str) -> String {
    raw.replace(r"\/", "/")
        .replace(r"\u002f", "/")
        .replace(r"\u002F", "/")
        .replace(r"\u0026", "&")
        .replace("&amp;", "&")
        .trim()
        .to_string()
}

/// 过滤明显不是音视频流的静态资源扩展名
fn looks_like_stream(url: &str) -> bool {
    static NON_MEDIA_RE: OnceLock<Regex> = OnceLock::new();
    if is_direct_media(url) {
        return true;
    }
    !NON_MEDIA_RE
        .get_or_init(|| {
            Regex::new(r"(?i)\.(?:js|mjs|cjs|css|json|xml|html?|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|map|txt|apk|zip)(?:\?|#|$)").unwrap()
        })
        .is_match(url)
}

/// 校验字符串是否为完整无空格的媒体 URL
fn as_playable(raw: &str) -> Option<String> {
    let url = unescape_url(raw);
    let lower = url.to_ascii_lowercase();
    if (lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("rtmp://"))
        && !url.chars().any(char::is_whitespace)
    {
        Some(url)
    } else {
        None
    }
}

/// 在任意响应文本中直接扫描 m3u8 或常见视频文件地址
pub fn scan_media_url(text: &str) -> Option<String> {
    static HLS_RE: OnceLock<Regex> = OnceLock::new();
    static OTHER_RE: OnceLock<Regex> = OnceLock::new();
    let flat = unescape_url(text);
    if let Some(m) = HLS_RE
        .get_or_init(|| Regex::new(r#"(?i)https?://[^\s'"<>()]+\.m3u8(?:\?[^\s'"<>()]*)?"#).unwrap())
        .find(&flat)
    {
        return Some(m.as_str().to_string());
    }
    OTHER_RE
        .get_or_init(|| {
            Regex::new(r#"(?i)https?://[^\s'"<>()]+\.(?:mp4|flv|mkv|mov|webm|m4v|mpd)(?:\?[^\s'"<>()]*)?"#).unwrap()
        })
        .find(&flat)
        .map(|m| m.as_str().to_string())
}

/// 递归在 JSON 对象中按常见键名查找可播放地址
pub fn deep_find_url(node: &Value, depth: usize) -> Option<String> {
    if depth > 4 {
        return None;
    }
    match node {
        Value::String(s) => as_playable(s).filter(|u| looks_like_stream(u)),
        Value::Array(arr) => arr.iter().find_map(|item| deep_find_url(item, depth + 1)),
        Value::Object(obj) => {
            for (k, v) in obj {
                if URL_KEYS.contains(&k.to_ascii_lowercase().as_str()) {
                    if let Some(hit) = deep_find_url(v, depth + 1) {
                        return Some(hit);
                    }
                }
            }
            obj.values().find_map(|v| deep_find_url(v, depth + 1))
        }
        _ => None,
    }
}

/// 收集当前全部启用配置源中的 HTTP 解析接口
fn list_http_parses(sources: &SourceManager, store: &Store) -> Vec<ParseItem> {
    let mut out = Vec::new();
    for src in sources.list_with_store(store) {
        if !src.enabled {
            continue;
        }
        if let Some(parsed) = sources.get_parsed(&src.id) {
            for p in parsed.parses {
                if p.parse_type == 1 || p.parse_type == 2 {
                    out.push(p);
                }
            }
        }
    }
    out
}

/// 解析原始剧集地址（含直链、网盘、T4 与外置解析接口）为可播流地址
pub async fn resolve_play_url(
    sources: &SourceManager,
    domains: &DomainPool,
    store: &Store,
    http: &HttpClient,
    proxy: &LocalProxy,
    netdisk: &NetdiskManager,
    raw_url: &str,
    site_key: Option<&str>,
    flag: Option<&str>,
) -> ParseResult {
    let trimmed = raw_url.trim();
    if trimmed.starts_with("netdisk://") {
        return match netdisk.resolve_netdisk_play(store, http, proxy, trimmed).await {
            Ok(res) => ParseResult {
                ok: true,
                url: res.transcode_url.unwrap_or(res.url),
                source: format!("netdisk:{}", res.provider.as_str()),
                headers: None,
                message: None,
            },
            Err(err) => ParseResult {
                ok: false,
                url: trimmed.to_string(),
                source: "netdisk".into(),
                headers: None,
                message: Some(err),
            },
        };
    }
    if is_direct_media(trimmed) {
        return ParseResult {
            ok: true,
            url: trimmed.to_string(),
            source: "direct".into(),
            headers: None,
            message: None,
        };
    }

    if let Some(sk) = site_key {
        if let Some(site) = get_site(sources, domains, store, sk) {
            if site.site_type.is_t4() {
                return match spider_play_t4(store, http, &site, trimmed, flag).await {
                    Ok((url, headers)) => ParseResult {
                        ok: true,
                        url,
                        source: "t4".into(),
                        headers: if headers.is_empty() { None } else { Some(headers) },
                        message: None,
                    },
                    Err(err) => ParseResult {
                        ok: false,
                        url: trimmed.to_string(),
                        source: "t4".into(),
                        headers: None,
                        message: Some(err),
                    },
                };
            }
        }
    }

    let parses = list_http_parses(sources, store);
    let started = Instant::now();
    for parser in parses {
        if started.elapsed() >= PARSE_BUDGET {
            break;
        }
        let Ok(req_url) = build_parse_url(&parser.url, trimmed) else {
            continue;
        };
        let Ok(res) = http
            .request(
                &req_url,
                RequestOptions {
                    timeout_secs: Some(PARSE_TIMEOUT_SECS),
                    allow_http_error: true,
                    ..Default::default()
                },
            )
            .await
        else {
            continue;
        };
        if is_direct_media(&res.final_url) {
            return ParseResult {
                ok: true,
                url: res.final_url,
                source: parser.name,
                headers: None,
                message: None,
            };
        }
        let body = decode_response(&res, None);
        if let Ok(json) = parse_loose_json::<Value>(&body) {
            if let Some(hit) = deep_find_url(&json, 0) {
                return ParseResult {
                    ok: true,
                    url: hit,
                    source: parser.name,
                    headers: None,
                    message: None,
                };
            }
        }
        if let Some(hit) = scan_media_url(&body) {
            return ParseResult {
                ok: true,
                url: hit,
                source: parser.name,
                headers: None,
                message: None,
            };
        }
    }

    ParseResult {
        ok: false,
        url: trimmed.to_string(),
        source: "fallback".into(),
        headers: None,
        message: Some("未找到可用的解析接口或未能解析出媒体直链".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn builds_parse_url_and_extracts_media_url() {
        assert!(is_direct_media("https://cdn.example/a/index.m3u8?k=1"));
        assert!(!is_direct_media("https://play.example/share/123"));
        assert_eq!(
            build_parse_url("https://jx.example/?url=", "https://p/1").unwrap(),
            "https://jx.example/?url=https%3A%2F%2Fp%2F1"
        );
        let j = json!({ "data": { "url": "https://cdn.example/v.mp4" } });
        assert_eq!(deep_find_url(&j, 0).as_deref(), Some("https://cdn.example/v.mp4"));
        assert_eq!(
            scan_media_url(r#"const vid = "https:\/\/cdn.example\/live\/a.m3u8?t=1";"#).as_deref(),
            Some("https://cdn.example/live/a.m3u8?t=1")
        );
    }
}
