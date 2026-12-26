//! TMDB 剧照解析客户端（内置公开 Key + CheckTMDB 进程内动态 IP 解析 + 本地磁盘缓存）

use regex::Regex;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;

const TMDB_API_KEY: &str = "f4e6cb562855574dff73c7801d4cebbf";
const TMDB_API_HOST: &str = "api.themoviedb.org";
const TMDB_IMAGE_HOST: &str = "image.tmdb.org";
const TMDB_IMAGE_BASE: &str = "https://image.tmdb.org/t/p/w1280";

const CHECK_TMDB_URLS: &[&str] = &[
    "https://cdn.jsdelivr.net/gh/cnwikee/CheckTMDB@main/Tmdb_host_ipv4",
    "https://raw.githubusercontent.com/cnwikee/CheckTMDB/refs/heads/main/Tmdb_host_ipv4",
];

const HOSTS_TTL_SECS: u64 = 12 * 3600;
const POSITIVE_CACHE_TTL_SECS: u64 = 30 * 24 * 3600;
const NEGATIVE_CACHE_TTL_SECS: u64 = 24 * 3600;
const PROXY_DETECT_TTL_SECS: u64 = 5 * 60;
const MAX_CACHE_ENTRIES: usize = 500;
const CACHE_VERSION: u32 = 2;

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct CachedBackdrop {
    url: Option<String>,
    fetched_at: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct TmdbCacheFile {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    hosts_fetched_at: u64,
    #[serde(default)]
    hosts: HashMap<String, String>,
    #[serde(default)]
    backdrops: HashMap<String, CachedBackdrop>,
}

struct TmdbInner {
    cache: TmdbCacheFile,
    client: Client,
    proxy_checked_at: u64,
    proxy_client: Option<Client>,
    loaded: bool,
}

/// 进程内 TMDB 剧照解析器（优先 CheckTMDB IP 直连，失败时自动回退系统代理，不改动系统 `hosts`）
pub struct TmdbClient {
    cache_path: PathBuf,
    bootstrap_client: Client,
    inner: Mutex<TmdbInner>,
}

impl TmdbClient {
    /// 创建 TMDB 解析器；磁盘缓存与网络拉取均在首次调用时惰性执行
    pub fn new(data_dir: PathBuf) -> Arc<Self> {
        let bootstrap_client = build_client(&HashMap::new());
        Arc::new(Self {
            cache_path: data_dir.join("tmdb_cache.json"),
            bootstrap_client: bootstrap_client.clone(),
            inner: Mutex::new(TmdbInner {
                cache: TmdbCacheFile::default(),
                client: bootstrap_client,
                proxy_checked_at: 0,
                proxy_client: None,
                loaded: false,
            }),
        })
    }

    /// 返回已注入 CheckTMDB 动态 IP 解析规则的 HTTP 客户端（供本地图片代理复用）
    pub async fn image_client(&self) -> Client {
        self.ensure_ready().await
    }

    /// 若检测到环境变量或 Windows 系统代理，返回走系统代理的备用 HTTP 客户端
    pub async fn system_proxy_client(&self) -> Option<Client> {
        let mut inner = self.inner.lock().await;
        if inner.proxy_checked_at > 0
            && now_secs().saturating_sub(inner.proxy_checked_at) < PROXY_DETECT_TTL_SECS
        {
            return inner.proxy_client.clone();
        }
        inner.proxy_checked_at = now_secs();
        let proxy_url = detect_system_proxy();
        let next = proxy_url.and_then(|u| build_proxy_client(&u));
        inner.proxy_client = next.clone();
        next
    }

    /// 根据片名与可选年份解析 TMDB 16:9 横版剧照（失败或无结果时静默返回 `None`）
    pub async fn resolve_backdrop(&self, title: &str, year: Option<&str>) -> Option<String> {
        let cleaned = clean_title(title);
        if cleaned.is_empty() {
            return None;
        }
        let year_norm = year.and_then(extract_year);
        let cache_key = format!(
            "{}|{}",
            cleaned.to_lowercase(),
            year_norm.as_deref().unwrap_or("")
        );

        let client = self.ensure_ready().await;

        {
            let inner = self.inner.lock().await;
            if let Some(hit) = inner.cache.backdrops.get(&cache_key) {
                let ttl = if hit.url.is_some() {
                    POSITIVE_CACHE_TTL_SECS
                } else {
                    NEGATIVE_CACHE_TTL_SECS
                };
                if now_secs().saturating_sub(hit.fetched_at) < ttl {
                    return hit.url.clone();
                }
            }
        }

        let first = self
            .search_backdrop(&client, &cleaned, year_norm.as_deref())
            .await;
        let (active_client, mut backdrop_url) = match first {
            Some(v) => (client, v),
            None => {
                // 直连失败时若检测到系统代理，自动切到系统代理重试一次
                let proxy_client = self.system_proxy_client().await?;
                let retried = self
                    .search_backdrop(&proxy_client, &cleaned, year_norm.as_deref())
                    .await?;
                (proxy_client, retried)
            }
        };

        // 首轮未命中时，用去掉尾部年份/季数数字/副标题的宽松词再补查一次（不干扰《复仇者联盟2》等精确续作）
        if backdrop_url.is_none() {
            if let Some(fallback) = relaxed_title_fallback(&cleaned) {
                backdrop_url = self
                    .search_backdrop(&active_client, &fallback, year_norm.as_deref())
                    .await?;
            }
        }

        let snapshot = {
            let mut inner = self.inner.lock().await;
            inner.cache.backdrops.insert(
                cache_key,
                CachedBackdrop {
                    url: backdrop_url.clone(),
                    fetched_at: now_secs(),
                },
            );
            prune_cache(&mut inner.cache.backdrops, MAX_CACHE_ENTRIES);
            inner.cache.clone()
        };
        self.persist_cache(&snapshot).await;
        backdrop_url
    }

    async fn search_backdrop(
        &self,
        client: &Client,
        query: &str,
        year_norm: Option<&str>,
    ) -> Option<Option<String>> {
        let res = client
            .get(format!("https://{TMDB_API_HOST}/3/search/multi"))
            .query(&[
                ("api_key", TMDB_API_KEY),
                ("query", query),
                ("language", "zh-CN"),
                ("include_adult", "false"),
            ])
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .ok()?;

        if !res.status().is_success() {
            return None;
        }
        let text = res.text().await.ok()?;
        let body: Value = serde_json::from_str(&text).ok()?;
        let results = body
            .get("results")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        let Some(best) = pick_best_candidate(results, query, year_norm.as_deref()) else {
            return Some(None);
        };

        // 对多季剧集/动漫，若请求的是具体续季（年份不同或标题含季/篇章副标题），优先取对应季的 16:9 剧照
        if best.media_type == "tv" && should_check_season(&best, query, year_norm.as_deref()) {
            if let Some(season_still) = self
                .fetch_season_still(client, best.id, query, &best.name, year_norm.as_deref())
                .await
            {
                return Some(Some(season_still));
            }
        }

        Some(Some(best.backdrop_url))
    }

    async fn fetch_season_still(
        &self,
        client: &Client,
        tv_id: u64,
        raw_query: &str,
        show_name: &str,
        year_norm: Option<&str>,
    ) -> Option<String> {
        let res = client
            .get(format!("https://{TMDB_API_HOST}/3/tv/{tv_id}"))
            .query(&[("api_key", TMDB_API_KEY), ("language", "zh-CN")])
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .ok()?;
        if !res.status().is_success() {
            return None;
        }
        let text = res.text().await.ok()?;
        let body: Value = serde_json::from_str(&text).ok()?;
        let seasons = body.get("seasons").and_then(Value::as_array)?;
        let season_num = pick_matching_season(seasons, raw_query, show_name, year_norm)?;
        if season_num <= 1 {
            return None;
        }

        let s_res = client
            .get(format!(
                "https://{TMDB_API_HOST}/3/tv/{tv_id}/season/{season_num}"
            ))
            .query(&[("api_key", TMDB_API_KEY), ("language", "zh-CN")])
            .header("Accept", "application/json")
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .ok()?;
        if !s_res.status().is_success() {
            return None;
        }
        let s_text = s_res.text().await.ok()?;
        let s_body: Value = serde_json::from_str(&s_text).ok()?;
        let episodes = s_body.get("episodes").and_then(Value::as_array)?;
        for ep in episodes {
            if let Some(still) = ep
                .get("still_path")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                return Some(format!("{TMDB_IMAGE_BASE}{still}"));
            }
        }
        None
    }

    async fn ensure_ready(&self) -> Client {
        let need_refresh = {
            let mut inner = self.inner.lock().await;
            if !inner.loaded {
                inner.loaded = true;
                if let Ok(raw) = std::fs::read_to_string(&self.cache_path) {
                    if let Ok(mut parsed) = serde_json::from_str::<TmdbCacheFile>(&raw) {
                        if parsed.version != CACHE_VERSION {
                            parsed.version = CACHE_VERSION;
                            parsed.backdrops.clear();
                        }
                        inner.cache = parsed;
                        let ip_map = parse_cached_ip_map(&inner.cache.hosts);
                        if !ip_map.is_empty() {
                            inner.client = build_client(&ip_map);
                        }
                    }
                }
                inner.cache.version = CACHE_VERSION;
            }
            let expired = now_secs().saturating_sub(inner.cache.hosts_fetched_at) >= HOSTS_TTL_SECS;
            let missing = !inner.cache.hosts.contains_key(TMDB_API_HOST)
                || !inner.cache.hosts.contains_key(TMDB_IMAGE_HOST);
            if !expired && !missing {
                return inner.client.clone();
            }
            true
        };

        if need_refresh {
            if let Some(fresh_ips) = fetch_check_tmdb_hosts(&self.bootstrap_client).await {
                let fresh_client = build_client(&fresh_ips);
                let snapshot = {
                    let mut inner = self.inner.lock().await;
                    inner.cache.hosts_fetched_at = now_secs();
                    inner.cache.hosts = fresh_ips
                        .into_iter()
                        .map(|(k, v)| (k, v.to_string()))
                        .collect();
                    inner.client = fresh_client.clone();
                    inner.cache.clone()
                };
                self.persist_cache(&snapshot).await;
                return fresh_client;
            }
        }

        self.inner.lock().await.client.clone()
    }

    async fn persist_cache(&self, cache: &TmdbCacheFile) {
        let Some(parent) = self.cache_path.parent() else {
            return;
        };
        let _ = tokio::fs::create_dir_all(parent).await;
        let Ok(bytes) = serde_json::to_vec(cache) else {
            return;
        };
        let tmp = self.cache_path.with_extension("json.tmp");
        if tokio::fs::write(&tmp, bytes).await.is_ok() {
            for _ in 0..3 {
                if tokio::fs::rename(&tmp, &self.cache_path).await.is_ok() {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(60)).await;
            }
            let _ = tokio::fs::remove_file(&tmp).await;
        }
    }
}

/// 判断图片 URL 是否指向 TMDB 图片域名（用于决定是否走 CheckTMDB 解析客户端）
pub fn is_tmdb_image_url(url: &str) -> bool {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .is_some_and(|h| h == TMDB_IMAGE_HOST || h.ends_with(".tmdb.org"))
}

fn parse_cached_ip_map(map: &HashMap<String, String>) -> HashMap<String, IpAddr> {
    map.iter()
        .filter_map(|(k, v)| v.parse::<IpAddr>().ok().map(|ip| (k.clone(), ip)))
        .collect()
}

fn build_client(hosts: &HashMap<String, IpAddr>) -> Client {
    let mut builder = Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(15))
        .user_agent("TVBox-Desktop/2.0");
    for (host, ip) in hosts {
        if host == TMDB_API_HOST || host == TMDB_IMAGE_HOST || host == "images.tmdb.org" {
            builder = builder.resolve(host, SocketAddr::new(*ip, 443));
        }
    }
    builder.build().unwrap_or_else(|_| Client::new())
}

fn build_proxy_client(proxy_url: &str) -> Option<Client> {
    let proxy = reqwest::Proxy::all(proxy_url).ok()?;
    Client::builder()
        .proxy(proxy)
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(15))
        .user_agent("TVBox-Desktop/2.0")
        .build()
        .ok()
}

fn normalize_proxy_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Windows ProxyServer 可能形如 "http=127.0.0.1:7897;https=127.0.0.1:7897"
    let picked = if trimmed.contains('=') {
        let mut https = None;
        let mut http = None;
        for part in trimmed.split(';') {
            if let Some((k, v)) = part.trim().split_once('=') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim();
                if !val.is_empty() {
                    if key == "https" {
                        https = Some(val);
                    } else if key == "http" {
                        http = Some(val);
                    }
                }
            }
        }
        https.or(http)?
    } else {
        trimmed
    };
    if picked.contains("://") {
        Some(picked.to_string())
    } else {
        Some(format!("http://{picked}"))
    }
}

fn detect_system_proxy() -> Option<String> {
    for key in ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"] {
        if let Ok(val) = std::env::var(key) {
            if let Some(url) = normalize_proxy_url(&val) {
                return Some(url);
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("reg")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let mut enabled = false;
        let mut server: Option<String> = None;
        for line in text.lines() {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 3 && parts[0].eq_ignore_ascii_case("ProxyEnable") {
                enabled = parts[2] == "0x1" || parts[2] == "1";
            } else if parts.len() >= 3 && parts[0].eq_ignore_ascii_case("ProxyServer") {
                server = Some(parts[2..].join(" "));
            }
        }
        if enabled {
            return server.as_deref().and_then(normalize_proxy_url);
        }
    }
    None
}

/// 裁剪本地缓存条目至上限：优先按时间淘汰负缓存，其次淘汰最旧的正缓存
fn prune_cache(map: &mut HashMap<String, CachedBackdrop>, max_entries: usize) {
    if map.len() <= max_entries {
        return;
    }
    let remove_count = map.len() - max_entries;
    let mut keys: Vec<(String, bool, u64)> = map
        .iter()
        .map(|(k, v)| (k.clone(), v.url.is_some(), v.fetched_at))
        .collect();
    keys.sort_by_key(|(_, is_pos, ts)| (*is_pos, *ts));
    for (k, _, _) in keys.into_iter().take(remove_count) {
        map.remove(&k);
    }
}

async fn fetch_check_tmdb_hosts(client: &Client) -> Option<HashMap<String, IpAddr>> {
    for url in CHECK_TMDB_URLS {
        let Ok(res) = client
            .get(*url)
            .timeout(Duration::from_secs(6))
            .send()
            .await
        else {
            continue;
        };
        if !res.status().is_success() {
            continue;
        }
        let Ok(text) = res.text().await else {
            continue;
        };
        let parsed = parse_hosts_ipv4(&text);
        if parsed.contains_key(TMDB_API_HOST) && parsed.contains_key(TMDB_IMAGE_HOST) {
            return Some(parsed);
        }
    }
    None
}

/// 解析 CheckTMDB `Tmdb_host_ipv4` 文本，仅保留需要的 TMDB 域名 IPv4 映射
pub fn parse_hosts_ipv4(text: &str) -> HashMap<String, IpAddr> {
    let mut out = HashMap::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(ip_str) = parts.next() else {
            continue;
        };
        let Some(domain) = parts.next() else {
            continue;
        };
        let host = domain.to_ascii_lowercase();
        if host != TMDB_API_HOST && host != TMDB_IMAGE_HOST && host != "images.tmdb.org" {
            continue;
        }
        if let Ok(ip) = ip_str.parse::<IpAddr>() {
            out.entry(host).or_insert(ip);
        }
    }
    out
}

fn extract_year(raw: &str) -> Option<String> {
    static RE_YEAR: OnceLock<Regex> = OnceLock::new();
    let re = RE_YEAR.get_or_init(|| Regex::new(r"(19|20)\d{2}").unwrap());
    re.find(raw).map(|m| m.as_str().to_string())
}

/// 清洗采集站标题里的清晰度、版本、括注与季数后缀以提高 TMDB 检索命中率
pub fn clean_title(raw: &str) -> String {
    static RE_BRACKETS: OnceLock<Regex> = OnceLock::new();
    static RE_SEASON: OnceLock<Regex> = OnceLock::new();
    static RE_NOISE: OnceLock<Regex> = OnceLock::new();
    static RE_SPACES: OnceLock<Regex> = OnceLock::new();

    let re_brackets =
        RE_BRACKETS.get_or_init(|| Regex::new(r"【[^】]*】|\[[^\]]*\]|\([^)]*\)|（[^）]*）").unwrap());
    let re_season = RE_SEASON.get_or_init(|| {
        Regex::new(r"(?i)\s*(?:第[一二三四五六七八九十\d]+[季部]|Season\s*\d+|S\d{1,2})\s*$").unwrap()
    });
    let re_noise = RE_NOISE.get_or_init(|| {
        Regex::new(r"(?i)\b(?:4K|2160P|1080P|720P|UHD|HDR|REMUX|BD|HD|WEB-?DL)\b|国语|粤语|中字|原声版|未删减|重映|加长版|导演剪辑版")
            .unwrap()
    });
    let re_spaces = RE_SPACES.get_or_init(|| Regex::new(r"\s+").unwrap());

    let cleaned_zw = raw.replace(['\u{200B}', '\u{200C}', '\u{200D}', '\u{FEFF}'], "");
    let s = re_brackets.replace_all(&cleaned_zw, " ");
    let s = re_season.replace_all(&s, "");
    let s = re_noise.replace_all(&s, " ");
    re_spaces.replace_all(s.trim(), " ").to_string()
}

/// 宽松回退检索词：仅在首轮无结果时剥离尾部年份、季数数字或 `-` 副标题
pub fn relaxed_title_fallback(cleaned: &str) -> Option<String> {
    static RE_TAIL: OnceLock<Regex> = OnceLock::new();
    let re_tail = RE_TAIL.get_or_init(|| {
        Regex::new(r"(?:\s*[-－–—:：].*|\s*(?:19|20)\d{2}|\s*\d{1,2})\s*$").unwrap()
    });
    let candidate = re_tail.replace(cleaned.trim(), "").trim().to_string();
    if candidate.chars().count() >= 2 && candidate != cleaned.trim() {
        Some(candidate)
    } else {
        None
    }
}

struct Candidate {
    id: u64,
    media_type: String,
    name: String,
    first_air_date: String,
    backdrop_url: String,
}

fn should_check_season(best: &Candidate, query: &str, year: Option<&str>) -> bool {
    if let Some(y) = year {
        if !best.first_air_date.is_empty() && !best.first_air_date.starts_with(y) {
            return true;
        }
    }
    let q = query.trim().to_lowercase();
    let n = best.name.trim().to_lowercase();
    !n.is_empty() && q != n && q.len() > n.len() && q.contains(&n)
}

/// 在 TMDB `/tv/{id}` 的 `seasons` 中匹配最贴合标题与年份的季号（仅返回 `season_number > 0`）
pub fn pick_matching_season(
    seasons: &[Value],
    query: &str,
    show_name: &str,
    year: Option<&str>,
) -> Option<u64> {
    let q = query.trim().to_lowercase();
    let show = show_name.trim().to_lowercase();
    let arc = q
        .strip_prefix(&show)
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    let mut best: Option<(i64, u64)> = None;
    for s in seasons {
        let num = s.get("season_number").and_then(Value::as_u64).unwrap_or(0);
        if num == 0 {
            continue;
        }
        let s_name = s
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let air_date = s.get("air_date").and_then(Value::as_str).unwrap_or("");

        let mut score: i64 = 0;
        if !q.is_empty() && s_name == q {
            score += 1200;
        } else if !arc.is_empty() && s_name.contains(&arc) {
            score += 800;
        } else if !s_name.is_empty() && q.contains(&s_name) && s_name != show {
            score += 600;
        }

        if let Some(y) = year {
            if air_date.starts_with(y) {
                score += 500;
            }
        }

        if score <= 0 {
            continue;
        }
        match best {
            Some((best_score, _)) if score <= best_score => {}
            _ => best = Some((score, num)),
        }
    }
    best.map(|(_, num)| num)
}

fn pick_best_candidate(
    results: &[Value],
    cleaned_title: &str,
    year: Option<&str>,
) -> Option<Candidate> {
    let target = cleaned_title.trim().to_lowercase();
    let mut best: Option<(i64, Candidate)> = None;

    for item in results {
        let media_type = item.get("media_type").and_then(Value::as_str).unwrap_or("");
        if media_type != "movie" && media_type != "tv" {
            continue;
        }
        let Some(id) = item.get("id").and_then(Value::as_u64) else {
            continue;
        };
        let Some(path) = item
            .get("backdrop_path")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let raw_name = item
            .get("title")
            .or_else(|| item.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let title = raw_name.to_lowercase();
        let orig_title = item
            .get("original_title")
            .or_else(|| item.get("original_name"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let date = item
            .get("release_date")
            .or_else(|| item.get("first_air_date"))
            .and_then(Value::as_str)
            .unwrap_or("");

        let mut score: i64 = 0;
        if title == target || orig_title == target {
            score += 1000;
        } else if !target.is_empty() && (title.contains(&target) || orig_title.contains(&target)) {
            score += 400;
        }

        if let Some(y) = year {
            if date.starts_with(y) {
                score += 500;
            }
        }

        let pop = item.get("popularity").and_then(Value::as_f64).unwrap_or(0.0);
        score += (pop.min(200.0) * 1.0) as i64;

        let candidate = Candidate {
            id,
            media_type: media_type.to_string(),
            name: raw_name.to_string(),
            first_air_date: date.to_string(),
            backdrop_url: format!("{TMDB_IMAGE_BASE}{path}"),
        };
        match &best {
            Some((best_score, _)) if score <= *best_score => {}
            _ => best = Some((score, candidate)),
        }
    }

    best.map(|(_, c)| c)
}

/// 从 TMDB `/search/multi` 结果中挑选最匹配的 `movie`/`tv` 条目并拼接 `w1280` 剧照地址
pub fn pick_best_backdrop(results: &[Value], cleaned_title: &str, year: Option<&str>) -> Option<String> {
    pick_best_candidate(results, cleaned_title, year).map(|c| c.backdrop_url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_check_tmdb_hosts_ipv4() {
        let sample = "\
# Tmdb Hosts Start
18.160.200.103              tmdb.org
13.249.141.55               api.themoviedb.org
143.244.60.196              image.tmdb.org
# comment line
not-an-ip                   api.themoviedb.org
# Tmdb Hosts End
";
        let map = parse_hosts_ipv4(sample);
        assert_eq!(map.get("api.themoviedb.org").map(|i| i.to_string()).as_deref(), Some("13.249.141.55"));
        assert_eq!(map.get("image.tmdb.org").map(|i| i.to_string()).as_deref(), Some("143.244.60.196"));
        assert!(!map.contains_key("tmdb.org"));
    }

    #[test]
    fn cleans_noisy_vod_titles() {
        assert_eq!(clean_title("【4K】星际穿越(原声版)"), "星际穿越");
        assert_eq!(clean_title("北派笔记 第二季"), "北派笔记");
        assert_eq!(clean_title("斗破苍穹 [1080P] 国语"), "斗破苍穹");
    }

    #[test]
    fn builds_relaxed_fallback_for_year_and_season_suffixes() {
        assert_eq!(relaxed_title_fallback("笑有新生2026").as_deref(), Some("笑有新生"));
        assert_eq!(relaxed_title_fallback("偏爱之恋2").as_deref(), Some("偏爱之恋"));
        assert_eq!(relaxed_title_fallback("心脏信号5").as_deref(), Some("心脏信号"));
        assert_eq!(relaxed_title_fallback("任何事都为你做-秘书镇2").as_deref(), Some("任何事都为你做"));
        assert_eq!(clean_title("斗破苍穹剧场版 双帝之战\u{200B}"), "斗破苍穹剧场版 双帝之战");
    }

    #[test]
    fn prunes_negative_entries_before_oldest_positive_entries() {
        let mut map = HashMap::new();
        map.insert("pos_old".into(), CachedBackdrop { url: Some("u1".into()), fetched_at: 10 });
        map.insert("pos_new".into(), CachedBackdrop { url: Some("u2".into()), fetched_at: 30 });
        map.insert("neg_old".into(), CachedBackdrop { url: None, fetched_at: 5 });
        map.insert("neg_new".into(), CachedBackdrop { url: None, fetched_at: 20 });
        prune_cache(&mut map, 2);
        assert_eq!(map.len(), 2);
        assert!(map.contains_key("pos_old"));
        assert!(map.contains_key("pos_new"));
    }

    #[test]
    fn normalizes_windows_proxy_server_formats() {
        assert_eq!(
            normalize_proxy_url("127.0.0.1:7897").as_deref(),
            Some("http://127.0.0.1:7897")
        );
        assert_eq!(
            normalize_proxy_url("http=127.0.0.1:8080;https=127.0.0.1:8443").as_deref(),
            Some("http://127.0.0.1:8443")
        );
        assert_eq!(
            normalize_proxy_url("socks5://127.0.0.1:1080").as_deref(),
            Some("socks5://127.0.0.1:1080")
        );
    }

    #[test]
    fn matches_specific_tv_season_by_arc_and_year() {
        let seasons = vec![
            json!({ "season_number": 0, "name": "特别篇", "air_date": "2012-10-24" }),
            json!({ "season_number": 1, "name": "刀剑神域", "air_date": "2012-07-08" }),
            json!({ "season_number": 3, "name": "刀剑神域 爱丽丝篇", "air_date": "2018-10-07" }),
            json!({ "season_number": 4, "name": "刀剑神域 爱丽丝篇 异界战争", "air_date": "2019-10-13" }),
        ];
        assert_eq!(
            pick_matching_season(&seasons, "刀剑神域 爱丽丝篇 异界战争", "刀剑神域", Some("2019")),
            Some(4)
        );
    }

    #[test]
    fn picks_exact_title_and_year_backdrop() {
        let results = vec![
            json!({
                "id": 1,
                "media_type": "movie",
                "title": "走进《星际穿越》",
                "release_date": "2015-03-31",
                "backdrop_path": "/doc.jpg",
                "popularity": 1.4
            }),
            json!({
                "id": 2,
                "media_type": "movie",
                "title": "星际穿越",
                "release_date": "2014-11-04",
                "backdrop_path": "/main.jpg",
                "popularity": 78.5
            }),
            json!({
                "id": 3,
                "media_type": "person",
                "name": "星际穿越",
                "backdrop_path": "/person.jpg",
                "popularity": 99.0
            }),
        ];
        assert_eq!(
            pick_best_backdrop(&results, "星际穿越", Some("2014")),
            Some("https://image.tmdb.org/t/p/w1280/main.jpg".to_string())
        );
    }
}
