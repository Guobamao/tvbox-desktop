//! 统一 HTTP 网络层，提供自定义请求头、自动编码解码、宽松 JSON 解析与 host 规则匹配

use encoding_rs::Encoding;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, USER_AGENT};
use reqwest::{redirect::Policy, Client, Method};
use serde::de::DeserializeOwned;
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;
use url::Url;

/// 默认桌面浏览器 User-Agent 请求头
pub const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

/// 单次 HTTP 请求的可选配置参数
#[derive(Debug, Clone, Default)]
pub struct RequestOptions {
    pub headers: HashMap<String, String>,
    pub timeout_secs: Option<u64>,
    pub method: Option<String>,
    pub body: Option<String>,
    pub encoding: Option<String>,
    pub allow_http_error: bool,
}

/// 原始 HTTP 响应结果（含最终跳转地址与未解码字节体）
#[derive(Debug, Clone)]
pub struct RawResponse {
    pub ok: bool,
    pub status: u16,
    pub final_url: String,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}

/// 封装连接池与统一请求逻辑的 HTTP 客户端
#[derive(Clone)]
pub struct HttpClient {
    client: Client,
}

impl Default for HttpClient {
    fn default() -> Self {
        Self::new()
    }
}

impl HttpClient {
    /// 创建默认 `HttpClient` 实例
    pub fn new() -> Self {
        let client = Client::builder()
            .redirect(Policy::limited(10))
            .connect_timeout(Duration::from_secs(10))
            .pool_max_idle_per_host(32)
            .build()
            .expect("构建 HTTP 客户端失败");
        Self { client }
    }

    /// 返回底层可复用的 `reqwest::Client` 引用
    pub fn inner(&self) -> &Client {
        &self.client
    }

    /// 发送 HTTP 请求并返回原始状态码、响应头与字节体
    pub async fn request(&self, url: &str, opts: RequestOptions) -> Result<RawResponse, String> {
        let timeout = Duration::from_secs(opts.timeout_secs.unwrap_or(20).max(1));
        let method = match opts.method.as_deref() {
            Some(m) => Method::from_bytes(m.to_ascii_uppercase().as_bytes())
                .map_err(|e| format!("无效的 HTTP 方法: {e}"))?,
            None => Method::GET,
        };

        let mut hdrs = HeaderMap::new();
        hdrs.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_UA));
        hdrs.insert(ACCEPT, HeaderValue::from_static("*/*"));
        for (k, v) in opts.headers {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(&v),
            ) {
                hdrs.insert(name, val);
            }
        }

        let mut req = self.client.request(method, url).headers(hdrs).timeout(timeout);
        if let Some(body) = opts.body {
            req = req.body(body);
        }

        let res = req.send().await.map_err(|e| {
            if e.is_timeout() {
                format!("请求超时（{}s）", timeout.as_secs())
            } else {
                format!("网络请求失败: {e}")
            }
        })?;

        let status = res.status().as_u16();
        let ok = res.status().is_success();
        let final_url = res.url().to_string();
        let mut flat = HashMap::new();
        for (k, v) in res.headers() {
            if let Ok(s) = v.to_str() {
                flat.insert(k.as_str().to_ascii_lowercase(), s.to_string());
            }
        }
        let body = res
            .bytes()
            .await
            .map_err(|e| format!("读取响应体失败: {e}"))?
            .to_vec();

        if !ok && !opts.allow_http_error {
            return Err(format!("HTTP {status}"));
        }

        Ok(RawResponse {
            ok,
            status,
            final_url,
            headers: flat,
            body,
        })
    }

    /// 请求 URL 并按响应头或页面声明编码解码为文本
    pub async fn fetch_text(&self, url: &str, opts: RequestOptions) -> Result<String, String> {
        let enc = opts.encoding.clone();
        let res = self.request(url, opts).await?;
        Ok(decode_response(&res, enc.as_deref()))
    }

    /// 请求 URL 并使用宽松规则解析为 JSON
    pub async fn fetch_json<T: DeserializeOwned>(
        &self,
        url: &str,
        opts: RequestOptions,
    ) -> Result<T, String> {
        let text = self.fetch_text(url, opts).await?;
        parse_loose_json(&text)
    }
}

/// 从 `Content-Type` 响应头中提取 charset
fn charset_from_header(content_type: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r#"(?i)charset=["']?([\w-]+)"#).unwrap());
    re.captures(content_type)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_ascii_lowercase())
}

/// 从响应体前 4KB 的 meta 或 XML 声明中嗅探 charset
fn charset_from_head(bytes: &[u8]) -> Option<String> {
    static META_RE: OnceLock<Regex> = OnceLock::new();
    static XML_RE: OnceLock<Regex> = OnceLock::new();
    let head_len = bytes.len().min(4096);
    let head: String = bytes[..head_len].iter().map(|&b| b as char).collect();
    let meta = META_RE.get_or_init(|| Regex::new(r#"(?i)<meta[^>]+charset=["']?([\w-]+)"#).unwrap());
    if let Some(m) = meta.captures(&head).and_then(|c| c.get(1)) {
        return Some(m.as_str().to_ascii_lowercase());
    }
    let xml = XML_RE.get_or_init(|| Regex::new(r#"(?i)<\?xml[^>]+encoding=["']([\w-]+)["']"#).unwrap());
    xml.captures(&head)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_ascii_lowercase())
}

/// 按强制指定、响应头、内容嗅探顺序决定响应文本编码
pub fn detect_encoding(bytes: &[u8], content_type: &str, forced: Option<&str>) -> String {
    if let Some(f) = forced {
        return f.to_ascii_lowercase();
    }
    if let Some(ct) = charset_from_header(content_type) {
        return ct;
    }
    if let Some(head) = charset_from_head(bytes) {
        return head;
    }
    "utf-8".to_string()
}

/// 将 `RawResponse` 字节体按检测或指定编码解码为 UTF-8 字符串
pub fn decode_response(res: &RawResponse, forced: Option<&str>) -> String {
    let ct = res
        .headers
        .get("content-type")
        .map(String::as_str)
        .unwrap_or("");
    let label = detect_encoding(&res.body, ct, forced);
    if label == "utf-8" || label == "utf8" {
        return String::from_utf8_lossy(&res.body).into_owned();
    }
    match Encoding::for_label(label.as_bytes()) {
        Some(enc) => {
            let (cow, _, _) = enc.decode(&res.body);
            cow.into_owned()
        }
        None => String::from_utf8_lossy(&res.body).into_owned(),
    }
}

/// 剥离 BOM 并支持截取首尾 `{...}` 容错解析 JSON
pub fn parse_loose_json<T: DeserializeOwned>(text: &str) -> Result<T, String> {
    let cleaned = text.trim_start_matches('\u{feff}').trim();
    if let Ok(val) = serde_json::from_str::<T>(cleaned) {
        return Ok(val);
    }
    if let (Some(start), Some(end)) = (cleaned.find('{'), cleaned.rfind('}')) {
        if end > start {
            if let Ok(val) = serde_json::from_str::<T>(&cleaned[start..=end]) {
                return Ok(val);
            }
        }
    }
    Err("返回内容不是合法 JSON".to_string())
}

/// 按域名通配符匹配的请求头注入规则
#[derive(Debug, Clone)]
pub struct HeaderRule {
    pub host: String,
    pub header: HashMap<String, String>,
}

/// 按 host 通配规则（如 `*.example.com`）匹配并合并请求头
pub fn match_header_rules(url: &str, rules: &[HeaderRule]) -> HashMap<String, String> {
    let host = match Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)) {
        Some(h) => h,
        None => return HashMap::new(),
    };
    let mut merged = HashMap::new();
    for rule in rules {
        let pattern = rule.host.trim();
        if pattern.is_empty() {
            continue;
        }
        let escaped = regex::escape(pattern).replace(r"\*", ".*");
        if let Ok(re) = Regex::new(&format!("(?i)^{escaped}$")) {
            if re.is_match(&host) {
                for (k, v) in &rule.header {
                    merged.insert(k.clone(), v.clone());
                }
            }
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;
    use encoding_rs::GBK;

    #[test]
    fn decodes_gbk_from_meta_and_header() {
        let (bytes, _, _) = GBK.encode("<html><head><meta charset=\"gbk\"></head>你好世界</html>");
        let res = RawResponse {
            ok: true,
            status: 200,
            final_url: "https://example.com".into(),
            headers: HashMap::new(),
            body: bytes.into_owned(),
        };
        assert!(decode_response(&res, None).contains("你好世界"));
    }

    #[test]
    fn loose_json_handles_bom_and_wrapper_noise() {
        let raw = "\u{feff}callback({\"a\": 1, \"b\": \"ok\"});";
        let val: serde_json::Value = parse_loose_json(raw).unwrap();
        assert_eq!(val["a"], 1);
        assert_eq!(val["b"], "ok");
    }

    #[test]
    fn matches_wildcard_host_rules() {
        let rules = vec![HeaderRule {
            host: "*.example.com".into(),
            header: HashMap::from([("Referer".into(), "https://example.com/".into())]),
        }];
        let matched = match_header_rules("https://cdn.example.com/v.m3u8", &rules);
        assert_eq!(matched.get("Referer").map(String::as_str), Some("https://example.com/"));
        assert!(match_header_rules("https://other.org/v.m3u8", &rules).is_empty());
    }
}
