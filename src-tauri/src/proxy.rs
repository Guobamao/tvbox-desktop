//! 本地回环 HTTP 代理服务，用于注入请求头、并发分片预读加速并转发图片、HLS 与媒体流

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use bytes::Bytes;
use futures_core::Stream;
use regex::Regex;
use reqwest::Client;
use serde::Deserialize;
use std::collections::{HashMap, VecDeque};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Notify, OnceCell, RwLock, Semaphore};
use url::{form_urlencoded, Url};

/// 代理令牌默认有效期（2 小时）
const DEFAULT_TTL: Duration = Duration::from_secs(2 * 60 * 60);
/// 检测防和谐伪装前缀时扫描的开头最大字节数
const PROBE_BYTES: usize = 512;
/// 探测结果缓存有效期（10 分钟）
const PROBE_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
/// 探测结果缓存最大条数
const PROBE_CACHE_MAX: usize = 200;
/// 多连接并发预读单片字节大小（1 MiB）
pub const PREFETCH_CHUNK_SIZE: u64 = 1024 * 1024;
/// 单条流内存中最多缓存的预读分片数量（32 MiB）
const PREFETCH_MAX_CACHED: usize = 32;
/// 每次读取分片时异步向前预读的分片数量
const PREFETCH_AHEAD: usize = 8;
/// 单分片拉取超时时间（25 秒）
const CHUNK_TIMEOUT: Duration = Duration::from_secs(25);
/// 单分片网络失败或上游 5xx 最大重试次数
const MAX_CHUNK_RETRIES: usize = 2;
/// 本地代理向源站转发图片与 HLS 请求时的默认 User-Agent
const PROXY_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// 校验 URL 是否为受支持的 `http` 或 `https` 协议
fn is_http_url(raw: &str) -> bool {
    Url::parse(raw)
        .map(|u| u.scheme() == "http" || u.scheme() == "https")
        .unwrap_or(false)
}

/// 根据文件名扩展名推断媒体 MIME 类型
fn guess_mime(file_name: &str) -> &'static str {
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".mp4") || lower.ends_with(".m4v") {
        "video/mp4"
    } else if lower.ends_with(".mkv") {
        "video/x-matroska"
    } else if lower.ends_with(".webm") {
        "video/webm"
    } else if lower.ends_with(".flv") {
        "video/x-flv"
    } else if lower.ends_with(".ts") {
        "video/mp2t"
    } else if lower.ends_with(".m3u8") {
        "application/vnd.apple.mpegurl"
    } else {
        "application/octet-stream"
    }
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

/// 解析 HTTP `Range` 请求头并返回闭区间 `(start, end)` 与是否为 Range 请求
fn parse_byte_range(raw: &str, total_size: u64) -> Result<Option<(u64, u64)>, ()> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let rest = trimmed
        .strip_prefix("bytes=")
        .or_else(|| trimmed.strip_prefix("BYTES="))
        .ok_or(())?;
    let first = rest.split(',').next().unwrap_or("").trim();
    let (s_part, e_part) = first.split_once('-').ok_or(())?;
    if s_part.is_empty() && e_part.is_empty() {
        return Err(());
    }
    if total_size == 0 {
        return Err(());
    }
    let (start, end) = if !s_part.is_empty() {
        let start = s_part.parse::<u64>().map_err(|_| ())?;
        let end = if !e_part.is_empty() {
            e_part.parse::<u64>().map_err(|_| ())?.min(total_size - 1)
        } else {
            total_size - 1
        };
        (start, end)
    } else {
        let suffix = e_part.parse::<u64>().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        let start = total_size.saturating_sub(suffix);
        (start, total_size - 1)
    };
    if start >= total_size || start > end {
        return Err(());
    }
    Ok(Some((start, end)))
}

/// 解析响应头 `Content-Range: bytes a-b/total` 中的总字节数
fn parse_content_range_total(raw: &str) -> Option<u64> {
    let (_, total_str) = raw.trim().rsplit_once('/')?;
    total_str.trim().parse::<u64>().ok()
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

/// 流探测缓存结果（伪装前缀偏移、真实 MIME、是否支持 Range 及逻辑总长度）
#[derive(Clone)]
struct ProbeInfo {
    strip_offset: u64,
    detected_mime: Option<&'static str>,
    accepts_ranges: bool,
    total_size: Option<u64>,
    resolved_url: Option<String>,
    expires_at: Instant,
}

/// 多连接分片预读器内部 LRU 缓存与单飞表
struct PrefetchStore {
    cache: HashMap<usize, Bytes>,
    lru: VecDeque<usize>,
    inflight: HashMap<usize, Arc<Notify>>,
    errors: HashMap<usize, String>,
}

/// 多连接并发分片预读器（按 1 MiB 切块并提前预读后续分片以突破单连接限速）
struct ChunkPrefetcher {
    client: Client,
    url: String,
    resolved_url: RwLock<Option<String>>,
    headers: HashMap<String, String>,
    strip_offset: u64,
    total_size: u64,
    total_chunks: usize,
    bytes_downloaded: Arc<AtomicU64>,
    sem: Arc<Semaphore>,
    store: Mutex<PrefetchStore>,
}

impl ChunkPrefetcher {
    /// 创建多连接分片预读器实例
    fn new(
        client: Client,
        url: String,
        resolved_url: Option<String>,
        headers: HashMap<String, String>,
        strip_offset: u64,
        total_size: u64,
        concurrency: usize,
        bytes_downloaded: Arc<AtomicU64>,
    ) -> Arc<Self> {
        let total_chunks = total_size.div_ceil(PREFETCH_CHUNK_SIZE) as usize;
        Arc::new(Self {
            client,
            url,
            resolved_url: RwLock::new(resolved_url),
            headers,
            strip_offset,
            total_size,
            total_chunks,
            bytes_downloaded,
            sem: Arc::new(Semaphore::new(concurrency.max(1))),
            store: Mutex::new(PrefetchStore {
                cache: HashMap::new(),
                lru: VecDeque::new(),
                inflight: HashMap::new(),
                errors: HashMap::new(),
            }),
        })
    }

    /// 写入分片到 LRU 缓存并在超出上限时淘汰最旧分片
    async fn put_cache(&self, index: usize, data: Bytes) {
        let mut st = self.store.lock().await;
        st.lru.retain(|&k| k != index);
        st.lru.push_back(index);
        st.cache.insert(index, data);
        while st.cache.len() > PREFETCH_MAX_CACHED {
            if let Some(oldest) = st.lru.pop_front() {
                st.cache.remove(&oldest);
            } else {
                break;
            }
        }
    }

    /// 带退避重试地从上游拉取单个分片字节范围
    async fn fetch_chunk_upstream(&self, index: usize) -> Result<Bytes, String> {
        let logical_start = (index as u64) * PREFETCH_CHUNK_SIZE;
        let logical_end = (logical_start + PREFETCH_CHUNK_SIZE - 1).min(self.total_size - 1);
        let upstream_start = logical_start + self.strip_offset;
        let upstream_end = logical_end + self.strip_offset;
        let range_val = format!("bytes={upstream_start}-{upstream_end}");

        let mut last_err = String::from("分片拉取失败");
        for attempt in 0..=MAX_CHUNK_RETRIES {
            let target = {
                let guard = self.resolved_url.read().await;
                guard.clone().unwrap_or_else(|| self.url.clone())
            };
            let mut req = self
                .client
                .get(&target)
                .timeout(CHUNK_TIMEOUT)
                .header(header::RANGE, &range_val);
            for (k, v) in &self.headers {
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

            match req.send().await {
                Ok(res) => {
                    let status = res.status().as_u16();
                    let final_url = res.url().to_string();
                    if status == 200 || status == 206 {
                        if final_url != target && is_http_url(&final_url) {
                            *self.resolved_url.write().await = Some(final_url);
                        }
                        match res.bytes().await {
                            Ok(bytes) => {
                                self.bytes_downloaded
                                    .fetch_add(bytes.len() as u64, Ordering::Relaxed);
                                return Ok(bytes);
                            }
                            Err(e) => {
                                last_err = format!("读取分片响应体失败: {e}");
                            }
                        }
                    } else {
                        last_err = format!("上游返回 HTTP {status}");
                        if status != 502 && status != 503 && status != 429 && status != 403 {
                            return Err(last_err);
                        }
                    }
                }
                Err(e) => {
                    last_err = format!("分片请求失败: {e}");
                }
            }

            if attempt < MAX_CHUNK_RETRIES {
                *self.resolved_url.write().await = None;
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
        Err(last_err)
    }

    /// 加载指定分片（命中缓存直接返回，并发请求共享同一次上游拉取）
    async fn load_chunk(self: &Arc<Self>, index: usize) -> Result<Bytes, String> {
        loop {
            let wait_notify = {
                let mut st = self.store.lock().await;
                if let Some(hit) = st.cache.get(&index).cloned() {
                    st.lru.retain(|&k| k != index);
                    st.lru.push_back(index);
                    return Ok(hit);
                }
                if let Some(notify) = st.inflight.get(&index).cloned() {
                    Some(notify)
                } else {
                    st.errors.remove(&index);
                    let notify = Arc::new(Notify::new());
                    st.inflight.insert(index, notify);
                    None
                }
            };

            if let Some(notify) = wait_notify {
                notify.notified().await;
                let st = self.store.lock().await;
                if let Some(hit) = st.cache.get(&index).cloned() {
                    return Ok(hit);
                }
                if let Some(err) = st.errors.get(&index).cloned() {
                    return Err(err);
                }
                continue;
            }

            let permit = self
                .sem
                .clone()
                .acquire_owned()
                .await
                .map_err(|_| "并发信号量已关闭".to_string())?;
            let result = self.fetch_chunk_upstream(index).await;
            drop(permit);

            match result {
                Ok(data) => {
                    self.put_cache(index, data.clone()).await;
                    let notify = self.store.lock().await.inflight.remove(&index);
                    if let Some(n) = notify {
                        n.notify_waiters();
                    }
                    return Ok(data);
                }
                Err(err) => {
                    let notify = {
                        let mut st = self.store.lock().await;
                        st.errors.insert(index, err.clone());
                        st.inflight.remove(&index)
                    };
                    if let Some(n) = notify {
                        n.notify_waiters();
                    }
                    return Err(err);
                }
            }
        }
    }

    /// 获取目标分片并异步触发后续分片预读
    async fn get_chunk(self: &Arc<Self>, index: usize) -> Result<Bytes, String> {
        let max_ahead = self.total_chunks.saturating_sub(1).min(index + PREFETCH_AHEAD);
        for next_idx in (index + 1)..=max_ahead {
            let should_spawn = {
                let st = self.store.lock().await;
                !st.cache.contains_key(&next_idx) && !st.inflight.contains_key(&next_idx)
            };
            if should_spawn {
                let this = Arc::clone(self);
                tokio::spawn(async move {
                    let _ = this.load_chunk(next_idx).await;
                });
            }
        }
        self.load_chunk(index).await
    }
}

/// 直链媒体流代理令牌对应的上游信息、探测状态与预读器
struct StreamEntry {
    url: String,
    headers: HashMap<String, String>,
    file_name: String,
    expires_at: Instant,
    bytes_downloaded: Arc<AtomicU64>,
    static_body: Option<Bytes>,
    content_type: Option<String>,
    accelerate: bool,
    concurrency: usize,
    probe: OnceCell<ProbeInfo>,
    prefetcher: OnceCell<Arc<ChunkPrefetcher>>,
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
    tmdb: Arc<crate::tmdb::TmdbClient>,
    port: u16,
    streams: Arc<Mutex<HashMap<String, Arc<StreamEntry>>>>,
    hls: Arc<Mutex<HashMap<String, HlsEntry>>>,
    probe_cache: Arc<Mutex<HashMap<String, ProbeInfo>>>,
}

/// 管理本地代理惰性启动与令牌注册的句柄
#[derive(Clone)]
pub struct LocalProxy {
    client: Client,
    tmdb: Arc<crate::tmdb::TmdbClient>,
    state: Arc<OnceCell<ProxyState>>,
}

impl LocalProxy {
    /// 创建尚未启动的本地代理实例（首次请求时惰性监听端口）
    pub fn new(client: Client, tmdb: Arc<crate::tmdb::TmdbClient>) -> Self {
        Self {
            client,
            tmdb,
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
                    tmdb: Arc::clone(&self.tmdb),
                    port,
                    streams: Arc::new(Mutex::new(HashMap::new())),
                    hls: Arc::new(Mutex::new(HashMap::new())),
                    probe_cache: Arc::new(Mutex::new(HashMap::new())),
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

    /// 注册直链媒体流令牌并返回本地代理播放 URL（默认透传）
    pub async fn register_stream(
        &self,
        url: String,
        headers: HashMap<String, String>,
        file_name: Option<String>,
        ttl_secs: Option<u64>,
    ) -> Result<String, String> {
        self.register_stream_with_options(url, headers, file_name, ttl_secs, false, 4)
            .await
    }

    /// 注册直链媒体流令牌并按需启用多连接并发分片预读加速
    pub async fn register_stream_with_options(
        &self,
        url: String,
        headers: HashMap<String, String>,
        file_name: Option<String>,
        ttl_secs: Option<u64>,
        accelerate: bool,
        concurrency: usize,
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
        let entry = Arc::new(StreamEntry {
            url,
            headers,
            file_name: name,
            expires_at: Instant::now() + ttl_secs.map(Duration::from_secs).unwrap_or(DEFAULT_TTL),
            bytes_downloaded: Arc::new(AtomicU64::new(0)),
            static_body: None,
            content_type: None,
            accelerate,
            concurrency: concurrency.max(1),
            probe: OnceCell::new(),
            prefetcher: OnceCell::new(),
        });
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
        let entry = Arc::new(StreamEntry {
            url,
            headers,
            file_name: name,
            expires_at: Instant::now() + ttl_secs.map(Duration::from_secs).unwrap_or(DEFAULT_TTL),
            bytes_downloaded: Arc::new(AtomicU64::new(0)),
            static_body: Some(Bytes::from(body)),
            content_type: Some(content_type.to_string()),
            accelerate: false,
            concurrency: 1,
            probe: OnceCell::new(),
            prefetcher: OnceCell::new(),
        });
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
        .route("/hls/{token}/index.m3u8", get(handle_hls_index).head(handle_hls_index))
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
    let is_tmdb = crate::tmdb::is_tmdb_image_url(&q.u);
    let img_client = if is_tmdb {
        state.tmdb.image_client().await
    } else {
        state.client.clone()
    };
    let send_with = |c: Client| {
        let mut req = c
            .get(&q.u)
            .header(header::USER_AGENT, PROXY_UA)
            .timeout(Duration::from_secs(15));
        if let Some(ref r) = q.r {
            if is_http_url(r) {
                req = req.header(header::REFERER, r);
            }
        }
        req.send()
    };
    let res = match send_with(img_client).await {
        Ok(r) => r,
        Err(_) if is_tmdb => {
            let Some(proxy_client) = state.tmdb.system_proxy_client().await else {
                return cors_text(StatusCode::BAD_GATEWAY, "Image fetch failed");
            };
            let Ok(r) = send_with(proxy_client).await else {
                return cors_text(StatusCode::BAD_GATEWAY, "Image fetch failed");
            };
            r
        }
        Err(_) => return cors_text(StatusCode::BAD_GATEWAY, "Image fetch failed"),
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

/// 探测直链前 512 字节以确定伪装前缀偏移、MIME、Range 支持与逻辑总长度
async fn ensure_stream_probed(state: &ProxyState, entry: &Arc<StreamEntry>) -> ProbeInfo {
    entry
        .probe
        .get_or_init(|| async {
            let lower_name = entry.file_name.to_ascii_lowercase();
            if entry.static_body.is_some()
                || lower_name.ends_with(".m3u8")
                || lower_name.ends_with(".srt")
                || lower_name.ends_with(".ass")
                || lower_name.ends_with(".ssa")
                || lower_name.ends_with(".vtt")
            {
                return ProbeInfo {
                    strip_offset: 0,
                    detected_mime: None,
                    accepts_ranges: false,
                    total_size: None,
                    resolved_url: None,
                    expires_at: Instant::now() + PROBE_CACHE_TTL,
                };
            }

            {
                let cache = state.probe_cache.lock().await;
                if let Some(hit) = cache.get(&entry.url) {
                    if hit.expires_at > Instant::now() {
                        return hit.clone();
                    }
                }
            }

            let mut info = ProbeInfo {
                strip_offset: 0,
                detected_mime: None,
                accepts_ranges: false,
                total_size: None,
                resolved_url: None,
                expires_at: Instant::now() + PROBE_CACHE_TTL,
            };

            let probe_range = format!("bytes=0-{}", PROBE_BYTES - 1);
            for attempt in 0..2 {
                let mut req = state
                    .client
                    .get(&entry.url)
                    .timeout(Duration::from_secs(8))
                    .header(header::RANGE, &probe_range);
                for (k, v) in &entry.headers {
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

                let Ok(mut res) = req.send().await else {
                    if attempt == 0 {
                        continue;
                    }
                    break;
                };
                let status = res.status().as_u16();
                if status >= 500 && attempt == 0 {
                    continue;
                }
                if !res.status().is_success() {
                    break;
                }

                let final_url = res.url().to_string();
                if is_http_url(&final_url) {
                    info.resolved_url = Some(final_url);
                }

                let cr_total = res
                    .headers()
                    .get(header::CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(parse_content_range_total);
                let accept_ranges_bytes = res
                    .headers()
                    .get(header::ACCEPT_RANGES)
                    .and_then(|v| v.to_str().ok())
                    .map(|s| s.to_ascii_lowercase().contains("bytes"))
                    .unwrap_or(false);
                let cl_total = res
                    .headers()
                    .get(header::CONTENT_LENGTH)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| s.parse::<u64>().ok());

                let mut buf = Vec::with_capacity(PROBE_BYTES);
                while buf.len() < PROBE_BYTES {
                    match res.chunk().await {
                        Ok(Some(chunk)) => {
                            let need = PROBE_BYTES - buf.len();
                            buf.extend_from_slice(&chunk[..chunk.len().min(need)]);
                        }
                        _ => break,
                    }
                }

                let (offset, mime) = detect_fake_prefix(&buf);
                info.strip_offset = offset as u64;
                info.detected_mime = mime;

                if status == 206 {
                    if let Some(up_total) = cr_total {
                        info.accepts_ranges = true;
                        info.total_size = Some(up_total.saturating_sub(info.strip_offset));
                    }
                } else if accept_ranges_bytes {
                    if let Some(up_total) = cl_total.filter(|&n| n > 0) {
                        info.accepts_ranges = true;
                        info.total_size = Some(up_total.saturating_sub(info.strip_offset));
                    }
                }
                break;
            }

            {
                let mut cache = state.probe_cache.lock().await;
                if cache.len() >= PROBE_CACHE_MAX {
                    cache.clear();
                }
                cache.insert(entry.url.clone(), info.clone());
            }
            info
        })
        .await
        .clone()
}

/// 基于 `ChunkPrefetcher` 按字节区间流式输出的异步响应体
struct AcceleratedRangeStream {
    prefetcher: Arc<ChunkPrefetcher>,
    pos: u64,
    end: u64,
    fut: Option<Pin<Box<dyn std::future::Future<Output = Result<Bytes, String>> + Send>>>,
}

impl Stream for AcceleratedRangeStream {
    type Item = Result<Bytes, std::io::Error>;

    /// 按需逐片读取预读缓存并切片输出目标字节范围
    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        if self.pos > self.end {
            return Poll::Ready(None);
        }
        if self.fut.is_none() {
            let chunk_index = (self.pos / PREFETCH_CHUNK_SIZE) as usize;
            let prefetcher = Arc::clone(&self.prefetcher);
            self.fut = Some(Box::pin(async move { prefetcher.get_chunk(chunk_index).await }));
        }
        let fut = self.fut.as_mut().unwrap();
        match fut.as_mut().poll(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Err(e)) => {
                self.fut = None;
                self.pos = self.end.saturating_add(1);
                Poll::Ready(Some(Err(std::io::Error::other(e))))
            }
            Poll::Ready(Ok(chunk_buf)) => {
                self.fut = None;
                let chunk_index = self.pos / PREFETCH_CHUNK_SIZE;
                let chunk_origin = chunk_index * PREFETCH_CHUNK_SIZE;
                let slice_start = (self.pos - chunk_origin) as usize;
                let slice_end = (chunk_buf.len() as u64)
                    .min(self.end - chunk_origin + 1) as usize;
                if slice_start >= slice_end {
                    self.pos = self.end.saturating_add(1);
                    return Poll::Ready(None);
                }
                let out = chunk_buf.slice(slice_start..slice_end);
                self.pos += out.len() as u64;
                Poll::Ready(Some(Ok(out)))
            }
        }
    }
}

/// 使用多连接分片预读响应直链 Range 或全量媒体请求
async fn serve_accelerated(
    state: &ProxyState,
    entry: &Arc<StreamEntry>,
    probe: &ProbeInfo,
    method: &Method,
    raw_range: &str,
) -> Response {
    let total_size = probe.total_size.unwrap_or(0);
    let parsed_range = match parse_byte_range(raw_range, total_size) {
        Ok(r) => r,
        Err(()) => {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(header::CONTENT_RANGE, format!("bytes */{total_size}"))
                .body(Body::empty())
                .unwrap_or_else(|_| cors_text(StatusCode::RANGE_NOT_SATISFIABLE, "Invalid Range"));
        }
    };
    let is_range = parsed_range.is_some();
    let (start, end) = parsed_range.unwrap_or((0, total_size.saturating_sub(1)));
    let content_len = end - start + 1;
    let mime = probe
        .detected_mime
        .unwrap_or_else(|| guess_mime(&entry.file_name));

    let mut builder = Response::builder()
        .status(if is_range {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        )
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, content_len.to_string());
    if is_range {
        builder = builder.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{end}/{total_size}"),
        );
    }
    if *method == Method::HEAD {
        return builder
            .body(Body::empty())
            .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"));
    }

    let prefetcher = entry
        .prefetcher
        .get_or_init(|| async {
            ChunkPrefetcher::new(
                state.client.clone(),
                entry.url.clone(),
                probe.resolved_url.clone(),
                entry.headers.clone(),
                probe.strip_offset,
                total_size,
                entry.concurrency,
                entry.bytes_downloaded.clone(),
            )
        })
        .await
        .clone();

    let stream = AcceleratedRangeStream {
        prefetcher,
        pos: start,
        end,
        fut: None,
    };
    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"))
}

/// 处理 `/stream/{token}/{*rest}` 直链转发请求，支持多连接加速、`HEAD` 与 `Range` 偏移修正
async fn handle_stream(
    State(state): State<ProxyState>,
    Path((token, _rest)): Path<(String, String)>,
    method: Method,
    req_headers: HeaderMap,
) -> Response {
    let entry = {
        let mut map = state.streams.lock().await;
        match map.get(&token) {
            Some(e) if e.expires_at > Instant::now() => Arc::clone(e),
            Some(_) => {
                map.remove(&token);
                return cors_text(StatusCode::GONE, "Stream token expired");
            }
            None => return cors_text(StatusCode::GONE, "Stream token expired"),
        }
    };

    if let Some(ref body) = entry.static_body {
        let ct = entry
            .content_type
            .clone()
            .unwrap_or_else(|| "application/octet-stream".to_string());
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
        entry
            .bytes_downloaded
            .fetch_add(len as u64, Ordering::Relaxed);
        return builder
            .body(Body::from(body.clone()))
            .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"));
    }

    let probe = ensure_stream_probed(&state, &entry).await;
    let raw_range = req_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    // 启用多连接加速且上游支持 Range 并且已知总大小时走并发分片预读
    if entry.accelerate && probe.accepts_ranges && probe.total_size.unwrap_or(0) > 0 {
        return serve_accelerated(&state, &entry, &probe, &method, raw_range).await;
    }

    // 透传模式（不设整包超时以免大视频播放 25 秒后被强断，并精确修正伪装前缀偏移）
    let target_url = probe
        .resolved_url
        .clone()
        .unwrap_or_else(|| entry.url.clone());
    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let mut req = state.client.request(req_method.clone(), &target_url);
    for (k, v) in &entry.headers {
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

    let mut requested_logical_range: Option<(u64, u64)> = None;
    if probe.strip_offset > 0 && probe.accepts_ranges && probe.total_size.unwrap_or(0) > 0 {
        let total = probe.total_size.unwrap();
        let (start, end) = match parse_byte_range(raw_range, total) {
            Ok(Some(r)) => {
                requested_logical_range = Some(r);
                r
            }
            Ok(None) => (0, total - 1),
            Err(()) => {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                    .body(Body::empty())
                    .unwrap_or_else(|_| cors_text(StatusCode::RANGE_NOT_SATISFIABLE, "Invalid Range"));
            }
        };
        let up_start = start + probe.strip_offset;
        let up_end = end + probe.strip_offset;
        req = req.header(header::RANGE, format!("bytes={up_start}-{up_end}"));
    } else if let Some(range) = req_headers.get(header::RANGE) {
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
        .status(if probe.strip_offset > 0 && requested_logical_range.is_none() && status == StatusCode::PARTIAL_CONTENT {
            StatusCode::OK
        } else {
            status
        })
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        );

    let up_ct = res
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let final_ct = if let Some(m) = probe.detected_mime {
        m.to_string()
    } else if up_ct.is_empty() || up_ct.starts_with("application/octet-stream") {
        guess_mime(&entry.file_name).to_string()
    } else {
        up_ct.to_string()
    };
    builder = builder.header(header::CONTENT_TYPE, final_ct);

    if probe.strip_offset > 0 && probe.total_size.unwrap_or(0) > 0 {
        let total = probe.total_size.unwrap();
        if let Some((start, end)) = requested_logical_range {
            builder = builder
                .header(header::CONTENT_LENGTH, (end - start + 1).to_string())
                .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total}"));
        } else {
            builder = builder.header(header::CONTENT_LENGTH, total.to_string());
        }
        builder = builder.header(header::ACCEPT_RANGES, "bytes");
    } else {
        for key in [
            header::CONTENT_LENGTH,
            header::CONTENT_RANGE,
            header::ACCEPT_RANGES,
        ] {
            if let Some(v) = res.headers().get(&key) {
                builder = builder.header(key, v.clone());
            }
        }
    }

    for key in [header::ETAG, header::LAST_MODIFIED, header::CACHE_CONTROL] {
        if let Some(v) = res.headers().get(&key) {
            builder = builder.header(key, v.clone());
        }
    }
    if req_method == reqwest::Method::HEAD {
        return builder
            .body(Body::empty())
            .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"));
    }

    let body_stream = Body::from_stream(CounterStream {
        inner: res.bytes_stream(),
        counter: entry.bytes_downloaded.clone(),
    });
    builder
        .body(body_stream)
        .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"))
}

/// 在透传分块时原子累加下载字节数的包装流
struct CounterStream<S> {
    inner: S,
    counter: Arc<AtomicU64>,
}

impl<S> Stream for CounterStream<S>
where
    S: Stream<Item = Result<Bytes, reqwest::Error>> + Unpin,
{
    type Item = Result<Bytes, reqwest::Error>;

    /// 轮询底层字节流并累加已传输字节数
    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let poll = Pin::new(&mut self.inner).poll_next(cx);
        if let Poll::Ready(Some(Ok(ref chunk))) = poll {
            self.counter.fetch_add(chunk.len() as u64, Ordering::Relaxed);
        }
        poll
    }
}

/// 处理 `/hls/{token}/index.m3u8` 入口播放列表代理请求
async fn handle_hls_index(
    State(state): State<ProxyState>,
    Path(token): Path<String>,
    method: Method,
    req_headers: HeaderMap,
) -> Response {
    proxy_hls(state, token, None, method, req_headers).await
}

/// 处理 `/hls/{token}/item` 分片或子播放列表代理请求
async fn handle_hls_item(
    State(state): State<ProxyState>,
    Path(token): Path<String>,
    Query(q): Query<HlsQuery>,
    method: Method,
    req_headers: HeaderMap,
) -> Response {
    proxy_hls(state, token, q.u, method, req_headers).await
}

/// 执行 HLS 上游请求转发，并在返回播放列表时重写内部地址
async fn proxy_hls(
    state: ProxyState,
    token: String,
    override_url: Option<String>,
    method: Method,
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

    let req_method = if method == Method::HEAD {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };
    let mut req = state
        .client
        .request(req_method.clone(), &target_url)
        .header(header::USER_AGENT, PROXY_UA);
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
        if req_method == reqwest::Method::HEAD {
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
                Body::empty(),
            )
                .into_response();
        }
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
    if req_method == reqwest::Method::HEAD {
        return builder
            .body(Body::empty())
            .unwrap_or_else(|_| cors_text(StatusCode::INTERNAL_SERVER_ERROR, "Body error"));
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

    #[test]
    fn parses_byte_range_boundaries() {
        assert_eq!(parse_byte_range("bytes=0-99", 1000), Ok(Some((0, 99))));
        assert_eq!(parse_byte_range("bytes=500-", 1000), Ok(Some((500, 999))));
        assert_eq!(parse_byte_range("bytes=-100", 1000), Ok(Some((900, 999))));
        assert!(parse_byte_range("bytes=1000-1200", 1000).is_err());
    }

    #[tokio::test]
    async fn local_proxy_rewrites_hls_and_forwards_stream_stats() {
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
        let proxy = LocalProxy::new(
            client.clone(),
            crate::tmdb::TmdbClient::new(std::env::temp_dir().join("tvbox-test-tmdb")),
        );

        let hls_url = proxy
            .register_hls(format!("http://127.0.0.1:{up_port}/test.m3u8"), HashMap::new(), None)
            .await
            .unwrap();
        let m3u8_text = client.get(&hls_url).send().await.unwrap().text().await.unwrap();
        assert!(m3u8_text.contains("/hls/"));
        assert!(m3u8_text.contains("part.ts"));

        let stream_url = proxy
            .register_stream(
                format!("http://127.0.0.1:{up_port}/video.bin"),
                HashMap::new(),
                Some("demo.mp4".into()),
                None,
            )
            .await
            .unwrap();
        let body = client.get(&stream_url).send().await.unwrap().text().await.unwrap();
        assert_eq!(body, "0123456789abcdef");

        let token = stream_url.split("/stream/").nth(1).unwrap().split('/').next().unwrap();
        let port = proxy.ensure_started().await.unwrap();
        let stats_raw = client
            .get(format!("http://127.0.0.1:{port}/stats/{token}"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        let stats: serde_json::Value = serde_json::from_str(&stats_raw).unwrap();
        assert_eq!(stats["bytes"].as_u64(), Some(16));

        let img_url = proxy
            .image_url(
                &format!("http://127.0.0.1:{up_port}/check-ref"),
                Some("https://ref.example.com/"),
            )
            .await
            .unwrap();
        let echoed_ref = client.get(&img_url).send().await.unwrap().text().await.unwrap();
        assert_eq!(echoed_ref, "https://ref.example.com/");
    }

    #[tokio::test]
    async fn accelerated_proxy_strips_fake_prefix_and_serves_ranges() {
        let mut payload = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        let mut mp4_real = vec![0x00, 0x00, 0x00, 0x20, b'f', b't', b'y', b'p'];
        mp4_real.extend_from_slice(&vec![0xAB; 2048]);
        payload.extend_from_slice(&mp4_real);
        let shared = Arc::new(payload);

        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_port = upstream_listener.local_addr().unwrap().port();
        let data = Arc::clone(&shared);
        let up_app = Router::new().route(
            "/fake.mp4",
            get(move |headers: HeaderMap| {
                let data = Arc::clone(&data);
                async move {
                    let total = data.len() as u64;
                    let raw = headers
                        .get(header::RANGE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if let Ok(Some((s, e))) = parse_byte_range(raw, total) {
                        let slice = data[s as usize..=e as usize].to_vec();
                        return Response::builder()
                            .status(StatusCode::PARTIAL_CONTENT)
                            .header(header::CONTENT_TYPE, "application/octet-stream")
                            .header(header::ACCEPT_RANGES, "bytes")
                            .header(header::CONTENT_LENGTH, slice.len().to_string())
                            .header(header::CONTENT_RANGE, format!("bytes {s}-{e}/{total}"))
                            .body(Body::from(slice))
                            .unwrap();
                    }
                    Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "application/octet-stream")
                        .header(header::ACCEPT_RANGES, "bytes")
                        .header(header::CONTENT_LENGTH, total.to_string())
                        .body(Body::from((*data).clone()))
                        .unwrap()
                }
            }),
        );
        tokio::spawn(async move {
            let _ = axum::serve(upstream_listener, up_app).await;
        });

        let client = Client::new();
        let proxy = LocalProxy::new(
            client.clone(),
            crate::tmdb::TmdbClient::new(std::env::temp_dir().join("tvbox-test-tmdb")),
        );
        let stream_url = proxy
            .register_stream_with_options(
                format!("http://127.0.0.1:{up_port}/fake.mp4"),
                HashMap::new(),
                Some("demo.mp4".into()),
                None,
                true,
                4,
            )
            .await
            .unwrap();

        let res = client
            .get(&stream_url)
            .header(header::RANGE, "bytes=0-15")
            .send()
            .await
            .unwrap();
        assert_eq!(res.status().as_u16(), 206);
        assert_eq!(res.headers().get(header::CONTENT_TYPE).unwrap(), "video/mp4");
        assert_eq!(
            res.headers().get(header::CONTENT_RANGE).unwrap(),
            &format!("bytes 0-15/{}", mp4_real.len())
        );
        let body = res.bytes().await.unwrap();
        assert_eq!(&body[..], &mp4_real[..16]);
    }
}
