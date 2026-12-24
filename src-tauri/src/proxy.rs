//! 本地回环 HTTP 代理服务，用于替代 `session.webRequest` 注入请求头并转发图片、HLS 与媒体流

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use regex::Regex;
use reqwest::Client;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, OnceCell};
use url::{form_urlencoded, Url};

/// 代理令牌默认有效期（2 小时）
const DEFAULT_TTL: Duration = Duration::from_secs(2 * 60 * 60);
/// 检测防和谐伪装前缀时扫描的开头最大字节数
const PROBE_BYTES: usize = 512;
/// 本地代理向源站转发图片与 HLS 请求时的默认 User-Agent
const PROXY_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// 校验 URL 是否为受支持的 `http` 或 `https` 协议
fn is_http_url(raw: &str) -> bool {
    Url::parse(raw)
        .map(|u| u.scheme() == "http" || u.scheme() == "https")
        .unwrap_or(false)
}

/// 清理文件名中的非法路径与控制字符
pub fn sanitize_file_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "stream.mp4".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 检测媒体流开头的伪装前缀字节偏移与识别出的 MIME 类型
pub fn detect_fake_prefix(buf: &[u8]) -> (usize, Option<&'static str>) {
    let match_at = |offset: usize| -> Option<&'static str> {
        if offset + 8 <= buf.len() && &buf[offset + 4..offset + 8] == b"ftyp" {
            let box_size = u32::from_be_bytes([
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
            ]);
            if (8..=128).contains(&box_size) {
                return Some("video/mp4");
            }
        }
        if offset + 4 <= buf.len() && &buf[offset..offset + 4] == [0x1a, 0x45, 0xdf, 0xa3] {
            return Some("video/x-matroska");
        }
        if offset + 4 <= buf.len() && &buf[offset..offset + 4] == [0x46, 0x4c, 0x56, 0x01] {
            return Some("video/x-flv");
        }
        None
    };

    if let Some(mime) = match_at(0) {
        return (0, Some(mime));
    }
    let limit = buf.len().min(PROBE_BYTES).saturating_sub(4);
    for i in 1..=limit {
        if let Some(mime) = match_at(i) {
            return (i, Some(mime));
        }
    }
    (0, None)
}

/// 将 M3U8 中的分片地址与 `URI="..."` 属性重写为本地代理地址
pub fn rewrite_m3u8(body: &str, base_url: &str, proxy_endpoint: &str) -> String {
    static URI_RE: OnceLock<Regex> = OnceLock::new();
    let uri_re = URI_RE.get_or_init(|| Regex::new(r#"(?i)URI="([^"]+)""#).unwrap());
    let base = Url::parse(base_url).ok();

    let to_proxy = |raw: &str| -> String {
        let abs = match &base {
            Some(b) => match b.join(raw.trim()) {
                Ok(u) => u.to_string(),
                Err(_) => return raw.to_string(),
            },
            None => return raw.to_string(),
        };
        let encoded: String = form_urlencoded::byte_serialize(abs.as_bytes()).collect();
        format!("{proxy_endpoint}?u={encoded}")
    };

    body.split('\n')
        .map(|raw_line| {
            let line = raw_line.trim_end_matches('\r');
            let trimmed = line.trim();
            if trimmed.is_empty() {
                return line.to_string();
            }
            if trimmed.starts_with('#') {
                return uri_re
                    .replace_all(line, |caps: &regex::Captures| {
                        format!(r#"URI="{}""#, to_proxy(&caps[1]))
                    })
                    .into_owned();
            }
            to_proxy(trimmed)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// 直链媒体流代理令牌对应的上游信息、静态响应体与字节计数
struct StreamEntry {
    url: String,
    headers: HashMap<String, String>,
    expires_at: Instant,
    bytes_downloaded: Arc<AtomicU64>,
    static_body: Option<bytes::Bytes>,
    content_type: Option<String>,
}

/// HLS 代理令牌对应的入口地址与请求头
struct HlsEntry {
    url: String,
    headers: HashMap<String, String>,
    expires_at: Instant,
}

/// 代理路由共享的运行态（HTTP 客户端、端口与令牌表）
#[derive(Clone)]
struct ProxyState {
    client: Client,
    port: u16,
    streams: Arc<Mutex<HashMap<String, StreamEntry>>>,
    hls: Arc<Mutex<HashMap<String, HlsEntry>>>,
}

/// 管理本地代理惰性启动与令牌注册的句柄
#[derive(Clone)]
pub struct LocalProxy {
    client: Client,
    state: Arc<OnceCell<ProxyState>>,
}

impl LocalProxy {
    /// 创建尚未启动的本地代理实例（首次请求时惰性监听端口）
    pub fn new(client: Client) -> Self {
        Self {
            client,
            state: Arc::new(OnceCell::new()),
        }
    }

    /// 确保本地代理已绑定 `127.0.0.1` 随机端口并返回端口号
    pub async fn ensure_started(&self) -> Result<u16, String> {
        let state = self
            .state
            .get_or_try_init(|| async {
                let listener = TcpListener::bind("127.0.0.1:0")
                    .await
                    .map_err(|e| format!("绑定本地代理端口失败: {e}"))?;
                let port = listener
                    .local_addr()
                    .map_err(|e| format!("读取本地代理端口失败: {e}"))?
                    .port();
                let st = ProxyState {
                    client: self.client.clone(),
                    port,
                    streams: Arc::new(Mutex::new(HashMap::new())),
                    hls: Arc::new(Mutex::new(HashMap::new())),
                };
                let app = build_router(st.clone());
                tokio::spawn(async move {
                    let _ = axum::serve(listener, app).await;
                });
                Ok::<ProxyState, String>(st)
            })
            .await?;
        Ok(state.port)
    }

    /// 注册直链媒体流令牌并返回本地代理播放 URL
    pub async fn register_stream(
        &self,
        url: String,
        headers: HashMap<String, String>,
        file_name: Option<String>,
        ttl_secs: Option<u64>,
    ) -> Result<String, String> {
        if !is_http_url(&url) {
            return Err("仅支持 http/https 流地址".to_string());
        }
        let port = self.ensure_started().await?;
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            &uuid::Uuid::new_v4().simple().to_string()[..16]
        );
        let name = sanitize_file_name(file_name.as_deref().unwrap_or("stream.mp4"));
        let encoded_name: String = form_urlencoded::byte_serialize(name.as_bytes()).collect();
        let entry = StreamEntry {
            url,
            headers,
            expires_at: Instant::now() + ttl_secs.map(Duration::from_secs).unwrap_or(DEFAULT_TTL),
            bytes_downloaded: Arc::new(AtomicU64::new(0)),
            static_body: None,
            content_type: None,
        };
        let state = self.state.get().unwrap();
        state.streams.lock().await.insert(token.clone(), entry);
        Ok(format!("http://127.0.0.1:{port}/stream/{token}/{encoded_name}"))
    }

    /// 注册静态内存内容流令牌（如百度网盘预取的转码 m3u8）
    pub async fn register_static_stream(
        &self,
        url: String,
        headers: HashMap<String, String>,
        file_name: Option<String>,
        body: Vec<u8>,
        content_type: &str,
        ttl_secs: Option<u64>,
    ) -> Result<String, String> {
        let port = self.ensure_started().await?;
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            &uuid::Uuid::new_v4().simple().to_string()[..16]
        );
        let name = sanitize_file_name(file_name.as_deref().unwrap_or("transcode.m3u8"));
        let encoded_name: String = form_urlencoded::byte_serialize(name.as_bytes()).collect();
        let entry = StreamEntry {
            url,
            headers,
            expires_at: Instant::now() + ttl_secs.map(Duration::from_secs).unwrap_or(DEFAULT_TTL),
            bytes_downloaded: Arc::new(AtomicU64::new(0)),
            static_body: Some(bytes::Bytes::from(body)),
            content_type: Some(content_type.to_string()),
        };
        let state = self.state.get().unwrap();
        state.streams.lock().await.insert(token.clone(), entry);
        Ok(format!("http://127.0.0.1:{port}/stream/{token}/{encoded_name}"))
    }

    /// 注册 HLS 代理令牌并返回本地 `index.m3u8` URL
    pub async fn register_hls(
        &self,
        url: String,
        headers: HashMap<String, String>,
        ttl_secs: Option<u64>,
    ) -> Result<String, String> {
        if !is_http_url(&url) {
            return Err("仅支持 http/https HLS 地址".to_string());
        }
        let port = self.ensure_started().await?;
        let token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        );
        let entry = HlsEntry {
            url,
            headers,
            expires_at: Instant::now() + ttl_secs.map(Duration::from_secs).unwrap_or(DEFAULT_TTL),
        };
        let state = self.state.get().unwrap();
        state.hls.lock().await.insert(token.clone(), entry);
        Ok(format!("http://127.0.0.1:{port}/hls/{token}/index.m3u8"))
    }

    /// 构造带可选 `Referer` 的本地图片代理 URL
    pub async fn image_url(&self, url: &str, referer: Option<&str>) -> Result<String, String> {
        if !is_http_url(url) {
            return Err("仅支持 http/https 图片地址".to_string());
        }
        let port = self.ensure_started().await?;
        let mut qs = form_urlencoded::Serializer::new(String::new());
        qs.append_pair("u", url);
        if let Some(r) = referer.filter(|s| !s.is_empty()) {
            qs.append_pair("r", r);
        }
        Ok(format!("http://127.0.0.1:{port}/img?{}", qs.finish()))
    }
}

/// 构建本地代理的 `axum` 路由表
fn build_router(state: ProxyState) -> Router {
    Router::new()
        .route("/img", get(handle_image))
        .route("/stats/{token}", get(handle_stats))
        .route("/stream/{token}/{*rest}", get(handle_stream).head(handle_stream))
        .route("/hls/{token}/index.m3u8", get(handle_hls_index))
        .route("/hls/{token}/item", get(handle_hls_item).head(handle_hls_item))
        .with_state(state)
}

/// `/img` 接口查询参数（目标地址 `u` 与可选 `Referer` `r`）
#[derive(Deserialize)]
struct ImgQuery {
    u: String,
    r: Option<String>,
}

/// `/hls/{token}/item` 接口查询参数（可选子地址 `u`）
#[derive(Deserialize)]
struct HlsQuery {
    u: Option<String>,
}

/// 构造带 CORS 放行头的纯文本响应
fn cors_text(status: StatusCode, msg: &str) -> Response {
    (
        status,
        [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
        msg.to_string(),
    )
        .into_response()
}

/// 处理 `/img` 图片反代请求，按需注入 `Referer` 并透传响应
async fn handle_image(State(state): State<ProxyState>, Query(q): Query<ImgQuery>) -> Response {
    if !is_http_url(&q.u) {
        return cors_text(StatusCode::BAD_REQUEST, "Invalid URL");
    }
    let mut req = state
        .client
        .get(&q.u)
        .header(header::USER_AGENT, PROXY_UA)
        .timeout(Duration::from_secs(15));
    if let Some(r) = q.r.filter(|s| is_http_url(s)) {
        req = req.header(header::REFERER, r);
    }
    let Ok(res) = req.send().await else {
        return cors_text(StatusCode::BAD_GATEWAY, "Image fetch failed");
    };
    let status = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let ct = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let mut builder = Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "public, max-age=3600")
        .header(header::CONTENT_TYPE, ct);
    if let Some(len) = res.headers().get(header::CONTENT_LENGTH) {
        builder = builder.header(header::CONTENT_LENGTH, len.clone());
    }
    builder
        .body(Body::from_stream(res.bytes_stream()))
        .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"))
}

/// 处理 `/stats/{token}` 请求，返回该流累计下载字节数
async fn handle_stats(State(state): State<ProxyState>, Path(token): Path<String>) -> Response {
    let mut map = state.streams.lock().await;
    if let Some(entry) = map.get(&token) {
        if entry.expires_at <= Instant::now() {
            map.remove(&token);
            return (
                StatusCode::NOT_FOUND,
                [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
                r#"{"bytes":0}"#,
            )
                .into_response();
        }
        let bytes = entry.bytes_downloaded.load(Ordering::Relaxed);
        return (
            StatusCode::OK,
            [
                (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
                (header::CACHE_CONTROL, "no-store"),
                (header::CONTENT_TYPE, "application/json; charset=utf-8"),
            ],
            format!(r#"{{"bytes":{bytes}}}"#),
        )
            .into_response();
    }
    (
        StatusCode::NOT_FOUND,
        [(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
        r#"{"bytes":0}"#,
    )
        .into_response()
}

/// 处理 `/stream/{token}/{*rest}` 直链转发请求，支持 `HEAD` 与 `Range` 透传
async fn handle_stream(
    State(state): State<ProxyState>,
    Path((token, _rest)): Path<(String, String)>,
    method: Method,
    req_headers: HeaderMap,
) -> Response {
    let (target_url, headers, counter, static_body, static_ct) = {
        let mut map = state.streams.lock().await;
        match map.get(&token) {
            Some(entry) if entry.expires_at > Instant::now() => (
                entry.url.clone(),
                entry.headers.clone(),
                entry.bytes_downloaded.clone(),
                entry.static_body.clone(),
                entry.content_type.clone(),
            ),
            Some(_) => {
                map.remove(&token);
                return cors_text(StatusCode::GONE, "Stream token expired");
            }
            None => return cors_text(StatusCode::GONE, "Stream token expired"),
        }
    };

    if let Some(body) = static_body {
        let ct = static_ct.unwrap_or_else(|| "application/octet-stream".to_string());
        let len = body.len();
        let builder = Response::builder()
            .status(StatusCode::OK)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-store")
            .header(header::CONTENT_TYPE, ct)
            .header(header::CONTENT_LENGTH, len.to_string());
        if method == Method::HEAD {
            return builder
                .body(Body::empty())
                .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"));
        }
        counter.fetch_add(len as u64, Ordering::Relaxed);
        return builder
            .body(Body::from(body))
            .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"));
    }

    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let mut req = state
        .client
        .request(req_method.clone(), &target_url)
        .timeout(Duration::from_secs(25));
    for (k, v) in &headers {
        if k.eq_ignore_ascii_case("host") || v.is_empty() {
            continue;
        }
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            req = req.header(name, val);
        }
    }
    if let Some(range) = req_headers.get(header::RANGE) {
        req = req.header(header::RANGE, range.clone());
    }
    if let Some(if_range) = req_headers.get(header::IF_RANGE) {
        req = req.header(header::IF_RANGE, if_range.clone());
    }

    let Ok(res) = req.send().await else {
        return cors_text(StatusCode::BAD_GATEWAY, "Upstream request failed");
    };
    let status = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut builder = Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        );
    for key in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
        header::ETAG,
        header::LAST_MODIFIED,
        header::CACHE_CONTROL,
    ] {
        if let Some(v) = res.headers().get(&key) {
            builder = builder.header(key, v.clone());
        }
    }
    if req_method == reqwest::Method::HEAD {
        return builder
            .body(Body::empty())
            .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"));
    }

    let stream = res.bytes_stream();
    let range_is_start = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().starts_with("bytes=0-"))
        .unwrap_or(true);
    let body_stream: Body = if req_method == reqwest::Method::GET && range_is_start {
        Body::from_stream(StripPrefixStream::new(stream, counter))
    } else {
        Body::from_stream(futures_counted(stream, counter))
    };
    builder
        .body(body_stream)
        .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"))
}

/// 在流首块自动检测并剥离伪装前缀字节，同时累加已传输字节数
struct StripPrefixStream<S> {
    inner: S,
    counter: Arc<AtomicU64>,
    checked: bool,
    probe: Vec<u8>,
}

impl<S> StripPrefixStream<S> {
    /// 创建带首块伪装头检测的流包装器
    fn new(inner: S, counter: Arc<AtomicU64>) -> Self {
        Self {
            inner,
            counter,
            checked: false,
            probe: Vec::new(),
        }
    }
}

impl<S> futures_core::Stream for StripPrefixStream<S>
where
    S: futures_core::Stream<Item = Result<bytes::Bytes, reqwest::Error>> + Unpin,
{
    type Item = Result<bytes::Bytes, reqwest::Error>;

    /// 轮询底层字节流并在首块凑够探测长度后剔除伪装前缀
    fn poll_next(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Self::Item>> {
        use std::task::Poll;
        loop {
            match std::pin::Pin::new(&mut self.inner).poll_next(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(None) => {
                    if !self.checked && !self.probe.is_empty() {
                        self.checked = true;
                        let buf = std::mem::take(&mut self.probe);
                        let (offset, _) = detect_fake_prefix(&buf);
                        let out = if offset > 0 && offset < buf.len() {
                            bytes::Bytes::copy_from_slice(&buf[offset..])
                        } else {
                            bytes::Bytes::from(buf)
                        };
                        self.counter.fetch_add(out.len() as u64, Ordering::Relaxed);
                        return Poll::Ready(Some(Ok(out)));
                    }
                    return Poll::Ready(None);
                }
                Poll::Ready(Some(Err(e))) => return Poll::Ready(Some(Err(e))),
                Poll::Ready(Some(Ok(chunk))) => {
                    if self.checked {
                        self.counter.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                        return Poll::Ready(Some(Ok(chunk)));
                    }
                    self.probe.extend_from_slice(&chunk);
                    if self.probe.len() >= PROBE_BYTES {
                        self.checked = true;
                        let buf = std::mem::take(&mut self.probe);
                        let (offset, _) = detect_fake_prefix(&buf);
                        let out = if offset > 0 && offset < buf.len() {
                            bytes::Bytes::copy_from_slice(&buf[offset..])
                        } else {
                            bytes::Bytes::from(buf)
                        };
                        self.counter.fetch_add(out.len() as u64, Ordering::Relaxed);
                        return Poll::Ready(Some(Ok(out)));
                    }
                }
            }
        }
    }
}

/// 将响应字节流包装为带累计字节计数的流
fn futures_counted<S>(
    mut inner: S,
    counter: Arc<AtomicU64>,
) -> impl futures_core::Stream<Item = Result<bytes::Bytes, reqwest::Error>> + Send + 'static
where
    S: futures_core::Stream<Item = Result<bytes::Bytes, reqwest::Error>> + Send + Unpin + 'static,
{
    let _ = &mut inner;
    CounterStream { inner, counter }
}

/// 在透传分块时原子累加下载字节数的包装流
struct CounterStream<S> {
    inner: S,
    counter: Arc<AtomicU64>,
}

impl<S> futures_core::Stream for CounterStream<S>
where
    S: futures_core::Stream<Item = Result<bytes::Bytes, reqwest::Error>> + Unpin,
{
    type Item = Result<bytes::Bytes, reqwest::Error>;

    /// 轮询底层字节流并累加已传输字节数
    fn poll_next(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Self::Item>> {
        let poll = std::pin::Pin::new(&mut self.inner).poll_next(cx);
        if let std::task::Poll::Ready(Some(Ok(ref chunk))) = poll {
            self.counter.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        }
        poll
    }
}

/// 处理 `/hls/{token}/index.m3u8` 入口播放列表代理请求
async fn handle_hls_index(
    State(state): State<ProxyState>,
    Path(token): Path<String>,
    req_headers: HeaderMap,
) -> Response {
    proxy_hls(state, token, None, req_headers).await
}

/// 处理 `/hls/{token}/item` 分片或子播放列表代理请求
async fn handle_hls_item(
    State(state): State<ProxyState>,
    Path(token): Path<String>,
    Query(q): Query<HlsQuery>,
    req_headers: HeaderMap,
) -> Response {
    proxy_hls(state, token, q.u, req_headers).await
}

/// 执行 HLS 上游请求转发，并在返回播放列表时重写内部地址
async fn proxy_hls(
    state: ProxyState,
    token: String,
    override_url: Option<String>,
    req_headers: HeaderMap,
) -> Response {
    let (target_url, headers) = {
        let mut map = state.hls.lock().await;
        match map.get(&token) {
            Some(entry) if entry.expires_at > Instant::now() => {
                (override_url.unwrap_or_else(|| entry.url.clone()), entry.headers.clone())
            }
            Some(_) => {
                map.remove(&token);
                return cors_text(StatusCode::GONE, "HLS proxy token expired");
            }
            None => return cors_text(StatusCode::GONE, "HLS proxy token expired"),
        }
    };
    if !is_http_url(&target_url) {
        return cors_text(StatusCode::BAD_REQUEST, "Invalid URL");
    }

    let mut req = state
        .client
        .get(&target_url)
        .header(header::USER_AGENT, PROXY_UA)
        .timeout(Duration::from_secs(20));
    for (k, v) in &headers {
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(k.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            req = req.header(name, val);
        }
    }
    if let Some(range) = req_headers.get(header::RANGE) {
        req = req.header(header::RANGE, range.clone());
    }

    let Ok(res) = req.send().await else {
        return cors_text(StatusCode::BAD_GATEWAY, "HLS upstream failed");
    };
    let final_url = res.url().to_string();
    let ct = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let is_playlist = final_url.to_ascii_lowercase().contains(".m3u8")
        || ct.to_ascii_lowercase().contains("mpegurl");

    if is_playlist && res.status().is_success() {
        let Ok(text) = res.text().await else {
            return cors_text(StatusCode::BAD_GATEWAY, "Read playlist failed");
        };
        let endpoint = format!("http://127.0.0.1:{}/hls/{token}/item", state.port);
        let rewritten = rewrite_m3u8(&text, &final_url, &endpoint);
        return (
            StatusCode::OK,
            [
                (header::ACCESS_CONTROL_ALLOW_ORIGIN, "*"),
                (header::CACHE_CONTROL, "no-cache"),
                (
                    header::CONTENT_TYPE,
                    "application/vnd.apple.mpegurl; charset=utf-8",
                ),
            ],
            rewritten,
        )
            .into_response();
    }

    let status = StatusCode::from_u16(res.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut builder = Response::builder()
        .status(status)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::CONTENT_TYPE,
            if ct.is_empty() {
                "application/octet-stream".to_string()
            } else {
                ct
            },
        );
    for key in [header::CONTENT_LENGTH, header::CONTENT_RANGE, header::ACCEPT_RANGES] {
        if let Some(v) = res.headers().get(&key) {
            builder = builder.header(key, v.clone());
        }
    }
    builder
        .body(Body::from_stream(res.bytes_stream()))
        .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::routing::get;
    use tokio::net::TcpListener;

    #[test]
    fn rewrites_m3u8_segments_and_key_uris() {
        let input = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:5,\nseg/0.ts\n";
        let out = rewrite_m3u8(
            input,
            "https://cdn.example.com/vod/index.m3u8",
            "http://127.0.0.1:12345/hls/abc/item",
        );
        assert!(out.contains("URI=\"http://127.0.0.1:12345/hls/abc/item?u=https%3A%2F%2Fcdn.example.com%2Fvod%2Fkey.bin\""));
        assert!(out.contains("\nhttp://127.0.0.1:12345/hls/abc/item?u=https%3A%2F%2Fcdn.example.com%2Fvod%2Fseg%2F0.ts\n"));
    }

    #[test]
    fn detects_fake_png_prefix_before_mp4() {
        let mut buf = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        buf.extend_from_slice(&[0x00, 0x00, 0x00, 0x20, b'f', b't', b'y', b'p']);
        assert_eq!(detect_fake_prefix(&buf), (8, Some("video/mp4")));
    }

    #[tokio::test]
    async fn local_proxy_rewrites_hls_and_forwards_stream_stats() {
        // 启动本地上游桩服务器
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = upstream_listener.local_addr().unwrap().port();
        let up_app = Router::new()
            .route(
                "/test.m3u8",
                get(|| async {
                    (
                        [(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")],
                        "#EXTM3U\n#EXTINF:4,\npart.ts\n#EXT-X-ENDLIST\n",
                    )
                }),
            )
            .route(
                "/video.bin",
                get(|| async { ([(header::CONTENT_TYPE, "video/mp4")], "0123456789abcdef") }),
            )
            .route(
                "/check-ref",
                get(|headers: HeaderMap| async move {
                    let ref_val = headers
                        .get(header::REFERER)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    ref_val
                }),
            );
        tokio::spawn(async move {
            let _ = axum::serve(upstream_listener, up_app).await;
        });

        let client = Client::new();
        let proxy = LocalProxy::new(client.clone());

        // 1. HLS 代理重写
        let hls_url = proxy
            .register_hls(format!("http://127.0.0.1:{up_port}/test.m3u8"), HashMap::new(), None)
            .await
            .unwrap();
        let body = client.get(&hls_url).send().await.unwrap().text().await.unwrap();
        assert!(body.contains("/item?u=http%3A%2F%2F127.0.0.1%3A"));
        assert!(body.contains("part.ts"));

        // 2. 流代理与字节统计
        let stream_url = proxy
            .register_stream(
                format!("http://127.0.0.1:{up_port}/video.bin"),
                HashMap::new(),
                Some("demo.mp4".into()),
                None,
            )
            .await
            .unwrap();
        let data = client.get(&stream_url).send().await.unwrap().text().await.unwrap();
        assert_eq!(data, "0123456789abcdef");

        let token = stream_url.split("/stream/").nth(1).unwrap().split('/').next().unwrap();
        let port = proxy.ensure_started().await.unwrap();
        let stats = client
            .get(format!("http://127.0.0.1:{port}/stats/{token}"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(stats, r#"{"bytes":16}"#);

        // 3. 图片/防盗链 Referer 注入代理
        let img_proxy_url = proxy
            .image_url(
                &format!("http://127.0.0.1:{up_port}/check-ref"),
                Some("https://referer.example/"),
            )
            .await
            .unwrap();
        let echoed_ref = client.get(&img_proxy_url).send().await.unwrap().text().await.unwrap();
        assert_eq!(echoed_ref, "https://referer.example/");

        // 4. 拒绝非 http/https 协议
        assert!(proxy.register_hls("file:///C:/secret.txt".into(), HashMap::new(), None).await.is_err());
    }
}
