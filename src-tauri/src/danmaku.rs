//! 弹幕检索、自动匹配、解析（XML/JSON/zlib）与多源连通性检测模块

use crate::http::HttpClient;
use crate::settings::get_settings;
use crate::store::Store;
use crate::types::{
    DanmakuAnimeOption, DanmakuEpisodeOption, DanmakuItem, DanmakuLoadResult, DanmakuSource,
    TestResult,
};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use flate2::read::ZlibDecoder;
use regex::Regex;
use reqwest::header::{CONTENT_TYPE, COOKIE, ORIGIN, REFERER, SET_COOKIE, USER_AGENT};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::Read;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Semaphore;

/// 弹幕接口默认浏览器 User-Agent
const DANMAKU_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
/// 单次弹幕请求超时时长（10 秒）
const REQ_TIMEOUT: Duration = Duration::from_secs(10);
/// 爱奇艺单次最多拉取的分片数（每片 5 分钟，覆盖 120 分钟正片）
const IQIYI_MAX_PARTS: usize = 24;
/// 腾讯分片拉取并发上限
const TENCENT_SEG_CONCURRENCY: usize = 6;
/// 优酷签名常量后缀
const YOUKU_SIGN_SALT: &str = "MkmCflSGuxKZSWut";

/// 去除字符串中的 HTML 标签
fn strip_html(s: &str) -> String {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    TAG_RE
        .get_or_init(|| Regex::new(r"<[^>]+>").unwrap())
        .replace_all(s, "")
        .trim()
        .to_string()
}

/// 解码常见 XML 实体字符（包含十进制数字实体）
fn decode_xml_entities(s: &str) -> String {
    static NUM_RE: OnceLock<Regex> = OnceLock::new();
    let step1 = s
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'");
    let step2 = NUM_RE
        .get_or_init(|| Regex::new(r"&#(\d+);").unwrap())
        .replace_all(&step1, |caps: &regex::Captures| {
            caps[1]
                .parse::<u32>()
                .ok()
                .and_then(char::from_u32)
                .map(|c| c.to_string())
                .unwrap_or_default()
        });
    step2.replace("&amp;", "&")
}

/// 清理剧名中的画质、括号备注与末尾年份
pub fn clean_title(raw: &str) -> String {
    static BRACKET_RE: OnceLock<Regex> = OnceLock::new();
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    static UPD_RE: OnceLock<Regex> = OnceLock::new();
    static YEAR_RE: OnceLock<Regex> = OnceLock::new();
    static WS_RE: OnceLock<Regex> = OnceLock::new();

    let s1 = BRACKET_RE
        .get_or_init(|| Regex::new(r"[【\[（(][^】\]）)]*[】\]）)]").unwrap())
        .replace_all(raw, " ");
    let s2 = TAG_RE
        .get_or_init(|| {
            Regex::new(r"(?i)\b(4K|2160P|1080P|720P|HDR|DV|HQ|高码|原画|国语|粤语|双语|中字|完结|全\d+集)\b")
                .unwrap()
        })
        .replace_all(&s1, " ");
    let s3 = UPD_RE
        .get_or_init(|| Regex::new(r"更新至?\d+[集话期]?").unwrap())
        .replace_all(&s2, " ");
    let s4 = YEAR_RE
        .get_or_init(|| Regex::new(r"\b(19|20)\d{2}\b$").unwrap())
        .replace_all(&s3, "");
    WS_RE
        .get_or_init(|| Regex::new(r"\s+").unwrap())
        .replace_all(&s4, " ")
        .trim()
        .to_string()
}

/// 归一化剧名用于标题相似度打分
pub fn normalize_title(s: &str) -> String {
    static PUNCT_RE: OnceLock<Regex> = OnceLock::new();
    let cleaned = clean_title(s).to_lowercase();
    PUNCT_RE
        .get_or_init(|| Regex::new(r#"[\s·•:：\-_—《》"'.,!?！？]"#).unwrap())
        .replace_all(&cleaned, "")
        .into_owned()
}

/// 计算查询剧名与候选剧名的匹配得分（0-100）
pub fn score_title_match(query: &str, candidate: &str) -> i32 {
    let q = normalize_title(query);
    let c = normalize_title(candidate);
    if q.is_empty() || c.is_empty() {
        return 0;
    }
    if q == c {
        return 100;
    }
    let q_len = q.chars().count() as i32;
    let c_len = c.chars().count() as i32;
    if c.starts_with(&q) {
        return 85 - (c_len - q_len).clamp(0, 20);
    }
    if q.starts_with(&c) {
        return 75 - (q_len - c_len).clamp(0, 20);
    }
    if c.contains(&q) {
        return 65 - (c_len - q_len).clamp(0, 20);
    }
    if q.contains(&c) && c_len >= 2 {
        return 55;
    }
    0
}

/// 从剧集名或索引提取正整数集号
pub fn extract_episode_number(ep_name: Option<&str>, ep_index: Option<usize>) -> usize {
    static PATS: OnceLock<Vec<Regex>> = OnceLock::new();
    let pats = PATS.get_or_init(|| {
        vec![
            Regex::new(r"(?i)第\s*0*(\d{1,4})\s*[集话期回]").unwrap(),
            Regex::new(r"(?i)S\d{1,2}E0*(\d{1,4})").unwrap(),
            Regex::new(r"(?i)(?:EP|E)\s*0*(\d{1,4})\b").unwrap(),
            Regex::new(r"(?i)\b0*(\d{1,4})\s*[集话期]\b").unwrap(),
            Regex::new(r"(?i)(?:^|[^\d])0*(\d{1,4})(?:\s*\.(?:mp4|mkv|ts|avi|flv))?$").unwrap(),
        ]
    });
    let text = ep_name.unwrap_or("").trim();
    if !text.is_empty() {
        for re in pats {
            if let Some(caps) = re.captures(text) {
                if let Ok(n) = caps[1].parse::<usize>() {
                    if n > 0 && n < 5000 {
                        return n;
                    }
                }
            }
        }
    }
    ep_index.map(|i| i + 1).unwrap_or(1)
}

/// 将颜色值归一化为 `#rrggbb` 格式
fn to_hex_color(val: Option<&Value>) -> String {
    match val {
        Some(Value::String(s)) => to_hex_color_str(s),
        Some(Value::Number(n)) => {
            if let Some(u) = n.as_u64() {
                if u > 0 {
                    return format!("#{:06x}", u & 0xffffff);
                }
            } else if let Some(f) = n.as_f64() {
                if f.is_finite() && f > 0.0 {
                    return format!("#{:06x}", (f as u64) & 0xffffff);
                }
            }
            "#ffffff".to_string()
        }
        _ => "#ffffff".to_string(),
    }
}

/// 将颜色字符串（十六进制或十进制整数）转为 `#rrggbb`
fn to_hex_color_str(raw: &str) -> String {
    static HEX_HASH_RE: OnceLock<Regex> = OnceLock::new();
    static HEX_PLAIN_RE: OnceLock<Regex> = OnceLock::new();
    let s = raw.trim();
    if HEX_HASH_RE
        .get_or_init(|| Regex::new(r"(?i)^#[0-9a-f]{6}$").unwrap())
        .is_match(s)
    {
        return s.to_string();
    }
    if HEX_PLAIN_RE
        .get_or_init(|| Regex::new(r"(?i)^[0-9a-f]{6}$").unwrap())
        .is_match(s)
    {
        return format!("#{s}");
    }
    if let Ok(n) = s.parse::<u64>() {
        if n > 0 {
            return format!("#{:06x}", n & 0xffffff);
        }
    }
    "#ffffff".to_string()
}

/// 映射 B站/弹弹play 弹幕模式到统一模式值（0 滚动 / 1 顶部 / 2 底部）
fn map_bili_mode(raw: i64) -> u8 {
    match raw {
        5 => 1,
        4 => 2,
        _ => 0,
    }
}

/// 过滤无效弹幕并按出现时间升序排列
fn finalize_danmaku(mut items: Vec<DanmakuItem>) -> Vec<DanmakuItem> {
    items.retain(|d| !d.text.is_empty() && d.time.is_finite() && d.time >= 0.0);
    items.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
    items
}

/// 解析 B站风格 XML 弹幕文本
pub fn parse_xml_danmaku(xml: &str) -> Vec<DanmakuItem> {
    static D_RE: OnceLock<Regex> = OnceLock::new();
    let re = D_RE.get_or_init(|| Regex::new(r#"(?s)<d\s+p="([^"]+)">(.*?)</d>"#).unwrap());
    let mut out = Vec::new();
    for caps in re.captures_iter(xml) {
        let parts: Vec<&str> = caps[1].split(',').collect();
        let Ok(time) = parts.first().copied().unwrap_or("").parse::<f64>() else {
            continue;
        };
        let mode = map_bili_mode(parts.get(1).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0));
        let color = to_hex_color_str(parts.get(3).copied().unwrap_or(""));
        let text = decode_xml_entities(&caps[2]).trim().to_string();
        if !text.is_empty() && time.is_finite() {
            out.push(DanmakuItem {
                text,
                time,
                mode,
                color,
            });
        }
    }
    finalize_danmaku(out)
}

/// 解析通用 JSON 数组或弹弹play `comments` 结构弹幕
pub fn parse_json_danmaku(raw: &Value) -> Vec<DanmakuItem> {
    let mut out = Vec::new();
    if let Some(arr) = raw.as_array() {
        for item in arr {
            let Some(obj) = item.as_object() else {
                continue;
            };
            let text = obj
                .get("text")
                .or_else(|| obj.get("m"))
                .or_else(|| obj.get("content"))
                .and_then(|v| match v {
                    Value::String(s) => Some(s.trim().to_string()),
                    other => Some(other.to_string()),
                })
                .unwrap_or_default();
            let time = obj
                .get("time")
                .or_else(|| obj.get("t"))
                .and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse::<f64>().ok()))
                .unwrap_or(0.0);
            let mode_raw = obj.get("mode").and_then(Value::as_i64).unwrap_or(0);
            let mode = if mode_raw == 1 {
                1
            } else if mode_raw == 2 {
                2
            } else {
                0
            };
            if !text.is_empty() && time.is_finite() {
                out.push(DanmakuItem {
                    text,
                    time,
                    mode,
                    color: to_hex_color(obj.get("color")),
                });
            }
        }
        return finalize_danmaku(out);
    }
    if let Some(comments) = raw.get("comments").and_then(Value::as_array) {
        for c in comments {
            let Some(obj) = c.as_object() else {
                continue;
            };
            let text = obj
                .get("m")
                .or_else(|| obj.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let p_str = obj.get("p").and_then(Value::as_str).unwrap_or("");
            let parts: Vec<&str> = p_str.split(',').collect();
            let Ok(time) = parts.first().copied().unwrap_or("").parse::<f64>() else {
                continue;
            };
            let mode = map_bili_mode(parts.get(1).and_then(|s| s.parse::<i64>().ok()).unwrap_or(0));
            let color = to_hex_color_str(parts.get(2).copied().unwrap_or(""));
            if !text.is_empty() && time.is_finite() {
                out.push(DanmakuItem {
                    text,
                    time,
                    mode,
                    color,
                });
            }
        }
        return finalize_danmaku(out);
    }
    Vec::new()
}

/// 自动识别 XML 或 JSON 并解析弹幕内容
pub fn parse_danmaku_payload(raw_text: &str) -> Vec<DanmakuItem> {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed.starts_with('<') {
        return parse_xml_danmaku(trimmed);
    }
    serde_json::from_str::<Value>(trimmed)
        .map(|v| parse_json_danmaku(&v))
        .unwrap_or_else(|_| parse_xml_danmaku(trimmed))
}

/// 按目标集号精确或按序号位置挑选对应剧集
fn pick_episode_by_number(
    episodes: &[DanmakuEpisodeOption],
    target_ep: usize,
) -> Option<&DanmakuEpisodeOption> {
    if episodes.is_empty() {
        return None;
    }
    if let Some(exact) = episodes
        .iter()
        .find(|ep| extract_episode_number(Some(&ep.title), None) == target_ep)
    {
        return Some(exact);
    }
    if target_ep >= 1 && target_ep <= episodes.len() {
        return episodes.get(target_ep - 1);
    }
    episodes.first()
}

/// 去除自定义弹幕接口地址末尾斜杠
fn normalize_api_base(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_string()
}

/// 对字符串进行 URL query 编码
fn url_enc(raw: &str) -> String {
    url::form_urlencoded::byte_serialize(raw.as_bytes()).collect()
}

/// 获取当前 Unix 毫秒时间戳
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 发起弹幕 JSON GET 请求
async fn get_json(
    http: &HttpClient,
    url: &str,
    referer: Option<&str>,
    cookie: Option<&str>,
) -> Result<Value, String> {
    let mut req = http
        .inner()
        .get(url)
        .timeout(REQ_TIMEOUT)
        .header(USER_AGENT, DANMAKU_UA);
    if let Some(r) = referer {
        req = req.header(REFERER, r);
    }
    if let Some(c) = cookie {
        req = req.header(COOKIE, c);
    }
    let res = req.send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let text = res.text().await.map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

/// 发起弹幕 JSON POST 请求
async fn post_json(
    http: &HttpClient,
    url: &str,
    origin: &str,
    referer: &str,
    body: &Value,
) -> Result<Value, String> {
    let res = http
        .inner()
        .post(url)
        .timeout(REQ_TIMEOUT)
        .header(USER_AGENT, DANMAKU_UA)
        .header(CONTENT_TYPE, "application/json")
        .header(ORIGIN, origin)
        .header(REFERER, referer)
        .body(serde_json::to_string(body).unwrap_or_default())
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let text = res.text().await.map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

/// 腾讯视频分页 tab 元信息
struct TencentTab {
    begin: Option<usize>,
    end: Option<usize>,
    page_context: String,
}

/// 读取腾讯视频剧目指定分页的剧集列表与分页 tabs
async fn tencent_get_page(
    http: &HttpClient,
    cid: &str,
    page_context: &str,
) -> Result<(Vec<TencentTab>, Vec<DanmakuEpisodeOption>), String> {
    let body = json!({
        "page_params": {
            "req_from": "web_vsite",
            "page_id": "vsite_episode_list",
            "page_type": "detail_operation",
            "id_type": "1",
            "page_size": "",
            "cid": cid,
            "vid": "",
            "lid": "",
            "page_num": "",
            "page_context": page_context,
            "detail_page_type": "1"
        },
        "has_cache": 1
    });
    let data = post_json(
        http,
        "https://pbaccess.video.qq.com/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vplatform=2",
        "https://v.qq.com",
        &format!("https://v.qq.com/x/cover/{cid}.html"),
        &body,
    )
    .await?;
    let mod_data = data.pointer("/data/module_list_datas/0/module_datas/0");
    let mut tabs = Vec::new();
    if let Some(tabs_raw) = mod_data
        .and_then(|m| m.pointer("/module_params/tabs"))
        .and_then(Value::as_str)
    {
        if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(tabs_raw) {
            for t in arr {
                let page_ctx = t
                    .get("page_context")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                tabs.push(TencentTab {
                    begin: t.get("begin").and_then(Value::as_u64).map(|n| n as usize),
                    end: t.get("end").and_then(Value::as_u64).map(|n| n as usize),
                    page_context: page_ctx,
                });
            }
        }
    }
    let mut episodes = Vec::new();
    if let Some(items) = mod_data
        .and_then(|m| m.pointer("/item_data_lists/item_datas"))
        .and_then(Value::as_array)
    {
        for item in items {
            let Some(p) = item.get("item_params") else {
                continue;
            };
            let vid = p
                .get("vid")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if vid.is_empty() {
                continue;
            }
            let is_trailer = p
                .get("is_trailer")
                .map(|v| v.as_str().unwrap_or(&v.to_string()) == "1")
                .unwrap_or(false);
            if is_trailer {
                continue;
            }
            let raw_title = p
                .get("title")
                .or_else(|| p.get("c_title"))
                .or_else(|| p.get("union_title"))
                .and_then(Value::as_str)
                .unwrap_or(vid)
                .trim();
            let title = if raw_title.chars().all(|c| c.is_ascii_digit()) && !raw_title.is_empty() {
                format!("第{raw_title}集")
            } else {
                raw_title.to_string()
            };
            episodes.push(DanmakuEpisodeOption {
                id: vid.to_string(),
                title,
                source: DanmakuSource::Tencent,
            });
        }
    }
    Ok((tabs, episodes))
}

/// 在腾讯视频搜索匹配剧目及对应分集列表
async fn tencent_search(
    http: &HttpClient,
    keyword: &str,
    target_ep: Option<usize>,
) -> Result<Vec<DanmakuAnimeOption>, String> {
    let body = json!({
        "version": "25042201",
        "clientType": 1,
        "filterValue": "",
        "uuid": "00000000-0000-0000-0000-000000000000",
        "retry": 0,
        "query": keyword,
        "pagenum": 0,
        "isPrefetch": true,
        "pagesize": 10,
        "queryFrom": 0,
        "searchDatakey": "",
        "transInfo": "",
        "isneedQc": true,
        "preQid": "",
        "adClientInfo": "",
        "extraInfo": { "isNewMarkLabel": "1", "multi_terminal_pc": "1", "themeType": "1" }
    });
    let res = post_json(
        http,
        "https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vplatform=2",
        "https://v.qq.com",
        "https://v.qq.com/",
        &body,
    )
    .await?;
    let items = res
        .pointer("/data/normalList/itemList")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut candidates = Vec::new();
    let mut seen = HashSet::new();
    for it in items {
        let cid = it
            .pointer("/doc/id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let title = strip_html(
            it.pointer("/videoInfo/title")
                .and_then(Value::as_str)
                .unwrap_or(""),
        );
        let year = match it.pointer("/videoInfo/year") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => String::new(),
        };
        if cid.is_empty() || title.is_empty() || year.is_empty() || year == "0" || !seen.insert(cid.clone()) {
            continue;
        }
        candidates.push((cid, title, year));
        if candidates.len() >= 3 {
            break;
        }
    }

    let mut out = Vec::new();
    for (cid, title, year) in candidates {
        let Ok((tabs, mut episodes)) = tencent_get_page(http, &cid, "").await else {
            continue;
        };
        if tabs.len() > 1 {
            if let Some(ep_no) = target_ep {
                if let Some(hit) = tabs.iter().find(|t| match (t.begin, t.end) {
                    (Some(b), Some(e)) => ep_no >= b && ep_no <= e && !t.page_context.is_empty(),
                    _ => false,
                }) {
                    if let Ok((_, page_eps)) = tencent_get_page(http, &cid, &hit.page_context).await {
                        if !page_eps.is_empty() {
                            episodes = page_eps;
                        }
                    }
                }
            } else {
                let extra: Vec<String> = tabs
                    .iter()
                    .skip(1)
                    .take(7)
                    .filter(|t| !t.page_context.is_empty())
                    .map(|t| t.page_context.clone())
                    .collect();
                let sem = Arc::new(Semaphore::new(4));
                let mut tasks = Vec::new();
                for ctx in extra {
                    let c = http.clone();
                    let cid_c = cid.clone();
                    let p = sem.clone();
                    tasks.push(tokio::spawn(async move {
                        let _permit = p.acquire_owned().await;
                        tencent_get_page(&c, &cid_c, &ctx).await.map(|(_, e)| e).unwrap_or_default()
                    }));
                }
                let mut seen_ep = HashSet::new();
                let mut merged = Vec::new();
                for e in episodes {
                    if seen_ep.insert(e.id.clone()) {
                        merged.push(e);
                    }
                }
                for t in tasks {
                    if let Ok(list) = t.await {
                        for e in list {
                            if seen_ep.insert(e.id.clone()) {
                                merged.push(e);
                            }
                        }
                    }
                }
                episodes = merged;
            }
        }
        if !episodes.is_empty() {
            out.push(DanmakuAnimeOption {
                id: cid,
                title,
                r#type: Some(format!("腾讯 · {year}")),
                source: DanmakuSource::Tencent,
                episodes,
            });
        }
    }
    Ok(out)
}

/// 拉取腾讯视频指定 `vid` 的分段弹幕
async fn tencent_fetch_danmaku(http: &HttpClient, vid: &str) -> Result<Vec<DanmakuItem>, String> {
    let base = get_json(
        http,
        &format!("https://dm.video.qq.com/barrage/base/{}", url_enc(vid)),
        Some("https://v.qq.com/"),
        None,
    )
    .await?;
    let seg_names: Vec<String> = base
        .get("segment_index")
        .and_then(Value::as_object)
        .map(|obj| {
            obj.values()
                .filter_map(|v| v.get("segment_name").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    if seg_names.is_empty() {
        return Ok(Vec::new());
    }

    let sem = Arc::new(Semaphore::new(TENCENT_SEG_CONCURRENCY));
    let mut tasks = Vec::with_capacity(seg_names.len());
    for name in seg_names {
        let c = http.clone();
        let vid_c = vid.to_string();
        let p = sem.clone();
        tasks.push(tokio::spawn(async move {
            let _permit = p.acquire_owned().await;
            let url = format!(
                "https://dm.video.qq.com/barrage/segment/{}/{}",
                url_enc(&vid_c),
                url_enc(&name)
            );
            let Ok(seg) = get_json(&c, &url, Some("https://v.qq.com/"), None).await else {
                return Vec::new();
            };
            let mut items = Vec::new();
            if let Some(list) = seg.get("barrage_list").and_then(Value::as_array) {
                for d in list {
                    let text = d
                        .get("content")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let ms = d
                        .get("time_offset")
                        .and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse::<f64>().ok()));
                    let (Some(ms), false) = (ms, text.is_empty()) else {
                        continue;
                    };
                    let mut color = "#ffffff".to_string();
                    if let Some(style_str) = d.get("content_style").and_then(Value::as_str) {
                        if let Ok(st) = serde_json::from_str::<Value>(style_str) {
                            color = to_hex_color(st.get("color"));
                        }
                    }
                    items.push(DanmakuItem {
                        text,
                        time: ms / 1000.0,
                        mode: 0,
                        color,
                    });
                }
            }
            items
        }));
    }

    let mut all = Vec::new();
    for task in tasks {
        if let Ok(chunk) = task.await {
            all.extend(chunk);
        }
    }
    Ok(finalize_danmaku(all))
}

/// 在哔哩哔哩搜索番剧与影视剧目
async fn bilibili_search(http: &HttpClient, keyword: &str) -> Result<Vec<DanmakuAnimeOption>, String> {
    let enc = url_enc(keyword);
    let bangumi_url = format!(
        "https://api.bilibili.com/x/web-interface/search/type?search_type=media_bangumi&keyword={enc}"
    );
    let ft_url = format!(
        "https://api.bilibili.com/x/web-interface/search/type?search_type=media_ft&keyword={enc}"
    );
    let (r1, r2) = tokio::join!(
        get_json(http, &bangumi_url, Some("https://www.bilibili.com/"), Some("buvid3=infoc")),
        get_json(http, &ft_url, Some("https://www.bilibili.com/"), Some("buvid3=infoc")),
    );
    let mut raw = Vec::new();
    for res in [r1, r2].into_iter().flatten() {
        if let Some(arr) = res.pointer("/data/result").and_then(Value::as_array) {
            raw.extend(arr.clone());
        }
    }
    let mut seen = HashSet::new();
    let mut picked = Vec::new();
    for item in raw {
        let Some(season_id) = item.get("season_id").and_then(Value::as_u64) else {
            continue;
        };
        if !seen.insert(season_id) {
            continue;
        }
        let title = strip_html(item.get("title").and_then(Value::as_str).unwrap_or(""));
        let type_name = item
            .get("season_type_name")
            .and_then(Value::as_str)
            .unwrap_or("番剧")
            .to_string();
        picked.push((season_id, title, type_name));
        if picked.len() >= 3 {
            break;
        }
    }

    let mut out = Vec::new();
    for (season_id, title, type_name) in picked {
        let Ok(season) = get_json(
            http,
            &format!("https://api.bilibili.com/pgc/view/web/season?season_id={season_id}"),
            Some("https://www.bilibili.com/"),
            None,
        )
        .await
        else {
            continue;
        };
        let episodes: Vec<DanmakuEpisodeOption> = season
            .pointer("/result/episodes")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|e| {
                        let cid = e.get("cid").and_then(Value::as_u64)?;
                        let t = e.get("title").and_then(Value::as_str).unwrap_or("").trim();
                        let lt = e.get("long_title").and_then(Value::as_str).unwrap_or("").trim();
                        let label = if !t.is_empty() && t.chars().all(|c| c.is_ascii_digit()) {
                            if lt.is_empty() {
                                format!("第{t}集")
                            } else {
                                format!("第{t}集 {lt}")
                            }
                        } else if !t.is_empty() {
                            t.to_string()
                        } else if !lt.is_empty() {
                            lt.to_string()
                        } else {
                            cid.to_string()
                        };
                        Some(DanmakuEpisodeOption {
                            id: cid.to_string(),
                            title: label,
                            source: DanmakuSource::Bilibili,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        if !episodes.is_empty() {
            out.push(DanmakuAnimeOption {
                id: season_id.to_string(),
                title,
                r#type: Some(format!("B站 · {type_name}")),
                source: DanmakuSource::Bilibili,
                episodes,
            });
        }
    }
    Ok(out)
}

/// 拉取 B站指定 `cid` 的 XML 弹幕
async fn bilibili_fetch_danmaku(http: &HttpClient, cid: &str) -> Result<Vec<DanmakuItem>, String> {
    let res = http
        .inner()
        .get(format!("https://comment.bilibili.com/{}.xml", url_enc(cid)))
        .timeout(REQ_TIMEOUT)
        .header(USER_AGENT, DANMAKU_UA)
        .header(REFERER, "https://www.bilibili.com/")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("B站弹幕 HTTP {}", res.status().as_u16()));
    }
    let text = res.text().await.map_err(|e| e.to_string())?;
    Ok(parse_xml_danmaku(&text))
}

/// 在爱奇艺搜索匹配剧目及分集列表
async fn iqiyi_search(
    http: &HttpClient,
    keyword: &str,
    target_ep: Option<usize>,
) -> Result<Vec<DanmakuAnimeOption>, String> {
    let res = get_json(
        http,
        &format!(
            "https://search.video.iqiyi.com/o?if=html5&key={}&pageNum=1&pageSize=6",
            url_enc(keyword)
        ),
        Some("https://www.iqiyi.com/"),
        None,
    )
    .await?;
    let docs = res
        .pointer("/data/docinfos")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for d in docs {
        let Some(info) = d.get("albumDocInfo") else {
            continue;
        };
        let aid = match info.get("albumId") {
            Some(Value::String(s)) => s.trim().to_string(),
            Some(Value::Number(n)) => n.to_string(),
            _ => String::new(),
        };
        let title = strip_html(info.get("albumTitle").and_then(Value::as_str).unwrap_or(""));
        if aid.is_empty() || title.is_empty() || !seen.insert(aid.clone()) {
            continue;
        }
        let page = target_ep
            .filter(|&e| e > 100)
            .map(|e| e.div_ceil(100))
            .unwrap_or(1);
        let mut episodes = Vec::new();
        if let Ok(ep_res) = get_json(
            http,
            &format!(
                "https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid={}&page={page}&size=100",
                url_enc(&aid)
            ),
            Some("https://www.iqiyi.com/"),
            None,
        )
        .await
        {
            if let Some(arr) = ep_res.pointer("/data/epsodelist").and_then(Value::as_array) {
                for e in arr {
                    let tv_id = match e.get("tvId") {
                        Some(Value::String(s)) => s.clone(),
                        Some(Value::Number(n)) => n.to_string(),
                        _ => continue,
                    };
                    let t = if let Some(ord) = e.get("order").and_then(Value::as_u64) {
                        format!("第{ord}集")
                    } else {
                        e.get("shortTitle")
                            .or_else(|| e.get("name"))
                            .and_then(Value::as_str)
                            .unwrap_or(&tv_id)
                            .to_string()
                    };
                    episodes.push(DanmakuEpisodeOption {
                        id: tv_id,
                        title: t,
                        source: DanmakuSource::Iqiyi,
                    });
                }
            }
        }
        if episodes.is_empty() {
            if let Some(arr) = info.get("videoinfos").and_then(Value::as_array) {
                for v in arr {
                    let tv_id = match v.get("tvId") {
                        Some(Value::String(s)) => s.clone(),
                        Some(Value::Number(n)) => n.to_string(),
                        _ => continue,
                    };
                    let t = if let Some(ord) = v.get("order").and_then(Value::as_u64) {
                        format!("第{ord}集")
                    } else {
                        v.get("itemTitle").and_then(Value::as_str).unwrap_or(&tv_id).to_string()
                    };
                    episodes.push(DanmakuEpisodeOption {
                        id: tv_id,
                        title: t,
                        source: DanmakuSource::Iqiyi,
                    });
                }
            }
        }
        if !episodes.is_empty() {
            let year: String = info
                .get("releaseDate")
                .and_then(Value::as_str)
                .unwrap_or("")
                .chars()
                .take(4)
                .collect();
            let type_label = if year.is_empty() {
                "爱奇艺".to_string()
            } else {
                format!("爱奇艺 · {year}")
            };
            out.push(DanmakuAnimeOption {
                id: aid,
                title,
                r#type: Some(type_label),
                source: DanmakuSource::Iqiyi,
                episodes,
            });
        }
        if out.len() >= 3 {
            break;
        }
    }
    Ok(out)
}

/// 解析爱奇艺解压后的 bullet XML 分片
fn parse_iqiyi_bullet_xml(xml: &str) -> Vec<DanmakuItem> {
    static BLOCK_RE: OnceLock<Regex> = OnceLock::new();
    static CONTENT_RE: OnceLock<Regex> = OnceLock::new();
    static TIME_RE: OnceLock<Regex> = OnceLock::new();
    static COLOR_RE: OnceLock<Regex> = OnceLock::new();

    let block_re = BLOCK_RE.get_or_init(|| Regex::new(r"(?s)<bulletInfo>(.*?)</bulletInfo>").unwrap());
    let content_re = CONTENT_RE.get_or_init(|| Regex::new(r"(?s)<content>(.*?)</content>").unwrap());
    let time_re = TIME_RE.get_or_init(|| Regex::new(r"<showTime>(\d+(?:\.\d+)?)</showTime>").unwrap());
    let color_re = COLOR_RE.get_or_init(|| Regex::new(r"(?i)<color>([0-9a-f]{6})</color>").unwrap());

    let mut out = Vec::new();
    for caps in block_re.captures_iter(xml) {
        let block = &caps[1];
        let Some(c_cap) = content_re.captures(block) else {
            continue;
        };
        let Some(t_cap) = time_re.captures(block) else {
            continue;
        };
        let text = decode_xml_entities(&c_cap[1]).trim().to_string();
        let Ok(time) = t_cap[1].parse::<f64>() else {
            continue;
        };
        let color = color_re
            .captures(block)
            .map(|c| format!("#{}", &c[1]))
            .unwrap_or_else(|| "#ffffff".to_string());
        if !text.is_empty() && time.is_finite() {
            out.push(DanmakuItem {
                text,
                time,
                mode: 0,
                color,
            });
        }
    }
    out
}

/// 拉取爱奇艺指定 `tv_id` 的 zlib 压缩分片弹幕
async fn iqiyi_fetch_danmaku(http: &HttpClient, tv_id: &str) -> Result<Vec<DanmakuItem>, String> {
    let id = tv_id.trim();
    if id.len() < 4 {
        return Ok(Vec::new());
    }
    let s1 = &id[id.len() - 4..id.len() - 2];
    let s2 = &id[id.len() - 2..];
    let mut items = Vec::new();

    for batch_start in (1..=IQIYI_MAX_PARTS).step_by(4) {
        let mut tasks = Vec::new();
        for part in batch_start..(batch_start + 4).min(IQIYI_MAX_PARTS + 1) {
            let c = http.clone();
            let url = format!("https://cmts.iqiyi.com/bullet/{s1}/{s2}/{id}_300_{part}.z");
            tasks.push(tokio::spawn(async move {
                let res = c
                    .inner()
                    .get(url)
                    .timeout(REQ_TIMEOUT)
                    .header(USER_AGENT, DANMAKU_UA)
                    .header(REFERER, "https://www.iqiyi.com/")
                    .send()
                    .await
                    .ok()?;
                if !res.status().is_success() {
                    return None;
                }
                let bytes = res.bytes().await.ok()?;
                if bytes.is_empty() {
                    return None;
                }
                let mut decoder = ZlibDecoder::new(&bytes[..]);
                let mut xml = String::new();
                decoder.read_to_string(&mut xml).ok()?;
                Some(parse_iqiyi_bullet_xml(&xml))
            }));
        }
        let mut got_any = false;
        for task in tasks {
            if let Ok(Some(chunk)) = task.await {
                if !chunk.is_empty() {
                    got_any = true;
                    items.extend(chunk);
                }
            }
        }
        if !got_any {
            break;
        }
    }
    Ok(finalize_danmaku(items))
}

/// 计算十六进制小写 MD5 摘要
fn md5_hex(input: &str) -> String {
    format!("{:x}", md5::compute(input.as_bytes()))
}

/// 在优酷搜索匹配剧目及剧集列表
async fn youku_search(http: &HttpClient, keyword: &str) -> Result<Vec<DanmakuAnimeOption>, String> {
    let res = get_json(
        http,
        &format!(
            "https://search.youku.com/api/search?keyword={}&pg=1&pz=5",
            url_enc(keyword)
        ),
        Some("https://so.youku.com/"),
        None,
    )
    .await?;
    let mut seen = HashSet::new();
    let mut shows = Vec::new();
    if let Some(list) = res.get("pageComponentList").and_then(Value::as_array) {
        for c in list {
            let Some(d) = c.get("commonData") else {
                continue;
            };
            let Some(show_id) = d.get("showId").and_then(Value::as_str) else {
                continue;
            };
            let Some(display) = d.pointer("/titleDTO/displayName").and_then(Value::as_str) else {
                continue;
            };
            if show_id.is_empty() || !seen.insert(show_id.to_string()) {
                continue;
            }
            shows.push((show_id.to_string(), strip_html(display)));
            if shows.len() >= 2 {
                break;
            }
        }
    }
    let mut out = Vec::new();
    for (show_id, title) in shows {
        let Ok(ep_res) = get_json(
            http,
            &format!(
                "https://openapi.youku.com/v2/shows/videos.json?client_id=53e6cc67237fc59a&show_id={}&count=100&page=1",
                url_enc(&show_id)
            ),
            None,
            None,
        )
        .await
        else {
            continue;
        };
        let episodes: Vec<DanmakuEpisodeOption> = ep_res
            .get("videos")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .enumerate()
                    .filter_map(|(i, v)| {
                        let id = v.get("id").and_then(Value::as_str)?.to_string();
                        let ep_title = v
                            .get("title")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .unwrap_or_else(|| {
                                let seq = v
                                    .get("seq")
                                    .map(|s| s.as_str().map(str::to_string).unwrap_or_else(|| s.to_string()))
                                    .unwrap_or_else(|| (i + 1).to_string());
                                format!("第{seq}集")
                            });
                        Some(DanmakuEpisodeOption {
                            id,
                            title: ep_title,
                            source: DanmakuSource::Youku,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        if !episodes.is_empty() {
            out.push(DanmakuAnimeOption {
                id: show_id,
                title,
                r#type: Some("优酷".to_string()),
                source: DanmakuSource::Youku,
                episodes,
            });
        }
    }
    Ok(out)
}

/// 从优酷尽力拉取弹幕（风控变更返回空列表不阻塞其他源）
// shortcut: 优酷 mopen.youku.danmu.list 内层签名风控可能变化，返回空时自动回退其他源
async fn youku_fetch_danmaku(http: &HttpClient, vid: &str) -> Result<Vec<DanmakuItem>, String> {
    static CNA_RE: OnceLock<Regex> = OnceLock::new();
    static TK_RE: OnceLock<Regex> = OnceLock::new();

    let cna_res = http
        .inner()
        .get("https://log.mmstat.com/eg.js")
        .timeout(Duration::from_secs(5))
        .header(USER_AGENT, DANMAKU_UA)
        .send()
        .await;
    let cna = cna_res
        .ok()
        .and_then(|res| {
            let re = CNA_RE.get_or_init(|| Regex::new(r"cna=([^;]+)").unwrap());
            res.headers()
                .get_all(SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .find_map(|s| re.captures(s).map(|c| c[1].to_string()))
        })
        .unwrap_or_else(|| "0".to_string());

    let app_key = "24679788";
    let api = "mopen.youku.danmu.list";
    let init_url = format!(
        "https://acs.youku.com/h5/{api}/1.0/?jsv=2.7.0&appKey={app_key}&t={}&api={api}&v=1.0&type=originaljson&dataType=json&data=%7B%7D",
        now_ms()
    );
    let Ok(init_res) = http
        .inner()
        .get(&init_url)
        .timeout(Duration::from_secs(6))
        .header(USER_AGENT, DANMAKU_UA)
        .header(REFERER, "https://v.youku.com/")
        .header(COOKIE, format!("cna={cna}"))
        .send()
        .await
    else {
        return Ok(Vec::new());
    };
    let mut cookie_parts = vec![format!("cna={cna}")];
    for v in init_res.headers().get_all(SET_COOKIE) {
        if let Ok(s) = v.to_str() {
            let first = s.split(';').next().unwrap_or("").trim();
            if !first.is_empty() {
                cookie_parts.push(first.to_string());
            }
        }
    }
    let cookie_str = cookie_parts.join("; ");
    let Some(token) = TK_RE
        .get_or_init(|| Regex::new(r"_m_h5_tk=([^_;]+)").unwrap())
        .captures(&cookie_str)
        .map(|c| c[1].to_string())
    else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
    for mat in 0..15 {
        let ctime = now_ms();
        let msg = json!({
            "ctime": ctime,
            "ctype": 10004,
            "cver": "v1.0",
            "guid": cna,
            "mat": mat,
            "mcount": 1,
            "pid": 0,
            "sver": "3.1.0",
            "type": 1,
            "vid": vid
        });
        let msg_enc = BASE64_STD.encode(serde_json::to_string(&msg).unwrap_or_default().as_bytes());
        let sign = md5_hex(&format!("{msg_enc}{YOUKU_SIGN_SALT}"));
        let mut data_obj = msg.as_object().cloned().unwrap_or_default();
        data_obj.insert("msg".to_string(), Value::String(msg_enc));
        data_obj.insert("sign".to_string(), Value::String(sign));
        let data = serde_json::to_string(&data_obj).unwrap_or_default();
        let t = now_ms();
        let h5_sign = md5_hex(&format!("{token}&{t}&{app_key}&{data}"));
        let dm_url = format!(
            "https://acs.youku.com/h5/{api}/1.0/?jsv=2.7.0&appKey={app_key}&t={t}&sign={h5_sign}&api={api}&v=1.0&type=originaljson&dataType=json"
        );
        let Ok(dm_res) = http
            .inner()
            .post(&dm_url)
            .timeout(Duration::from_secs(6))
            .header(USER_AGENT, DANMAKU_UA)
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header(COOKIE, &cookie_str)
            .header(ORIGIN, "https://v.youku.com")
            .header(REFERER, "https://v.youku.com/")
            .body(format!("data={}", url_enc(&data)))
            .send()
            .await
        else {
            break;
        };
        let Ok(dm_text) = dm_res.text().await else {
            break;
        };
        let Ok(dm_json) = serde_json::from_str::<Value>(&dm_text) else {
            break;
        };
        let Some(inner_str) = dm_json.pointer("/data/result").and_then(Value::as_str) else {
            break;
        };
        let Ok(inner) = serde_json::from_str::<Value>(inner_str) else {
            break;
        };
        let code_str = inner
            .get("code")
            .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
            .unwrap_or_default();
        if code_str == "-1" {
            break;
        }
        let list = inner
            .pointer("/data/result")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if list.is_empty() && mat > 2 {
            break;
        }
        for item in list {
            let text = item
                .get("content")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let ms = item
                .get("playat")
                .and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse::<f64>().ok()));
            if let (false, Some(ms)) = (text.is_empty(), ms) {
                if ms.is_finite() {
                    out.push(DanmakuItem {
                        text,
                        time: ms / 1000.0,
                        mode: 0,
                        color: "#ffffff".to_string(),
                    });
                }
            }
        }
    }
    Ok(finalize_danmaku(out))
}

/// 在自定义弹幕 API（兼容弹弹play v2 / `danmu_api`）搜索剧目与剧集
async fn custom_api_search(
    http: &HttpClient,
    api_base: &str,
    keyword: &str,
) -> Result<Vec<DanmakuAnimeOption>, String> {
    let base = normalize_api_base(api_base);
    if base.is_empty() {
        return Ok(Vec::new());
    }
    let res = get_json(
        http,
        &format!("{base}/api/v2/search/anime?keyword={}", url_enc(keyword)),
        None,
        None,
    )
    .await?;
    let mut out = Vec::new();
    let animes = res
        .get("animes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for a in animes.into_iter().take(5) {
        let anime_id = match a.get("animeId") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => continue,
        };
        let Some(title) = a.get("animeTitle").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let Ok(bangumi) = get_json(
            http,
            &format!("{base}/api/v2/bangumi/{}", url_enc(&anime_id)),
            None,
            None,
        )
        .await
        else {
            continue;
        };
        let episodes: Vec<DanmakuEpisodeOption> = bangumi
            .pointer("/bangumi/episodes")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|e| {
                        let id = match e.get("episodeId") {
                            Some(Value::String(s)) => s.clone(),
                            Some(Value::Number(n)) => n.to_string(),
                            _ => return None,
                        };
                        let ep_title = e
                            .get("episodeTitle")
                            .and_then(Value::as_str)
                            .unwrap_or(&id)
                            .to_string();
                        Some(DanmakuEpisodeOption {
                            id,
                            title: ep_title,
                            source: DanmakuSource::Dandan,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        if !episodes.is_empty() {
            let type_desc = a
                .get("typeDescription")
                .or_else(|| a.get("type"))
                .and_then(Value::as_str)
                .unwrap_or("自定义源")
                .to_string();
            out.push(DanmakuAnimeOption {
                id: anime_id,
                title,
                r#type: Some(type_desc),
                source: DanmakuSource::Dandan,
                episodes,
            });
        }
    }
    Ok(out)
}

/// 从自定义弹幕 API 拉取指定剧集弹幕
async fn custom_api_fetch_danmaku(
    http: &HttpClient,
    api_base: &str,
    episode_id: &str,
) -> Result<Vec<DanmakuItem>, String> {
    let base = normalize_api_base(api_base);
    if base.is_empty() {
        return Err("未配置自定义弹幕接口地址".to_string());
    }
    let res = http
        .inner()
        .get(format!(
            "{base}/api/v2/comment/{}?withRelated=true&format=json",
            url_enc(episode_id)
        ))
        .timeout(REQ_TIMEOUT)
        .header(USER_AGENT, DANMAKU_UA)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("自定义弹幕源 HTTP {}", res.status().as_u16()));
    }
    let text = res.text().await.map_err(|e| e.to_string())?;
    Ok(parse_danmaku_payload(&text))
}

/// 根据来源类型分发拉取单集弹幕
async fn fetch_by_source(
    http: &HttpClient,
    source: DanmakuSource,
    episode_id: &str,
    api_base: &str,
) -> Result<Vec<DanmakuItem>, String> {
    match source {
        DanmakuSource::Tencent => tencent_fetch_danmaku(http, episode_id).await,
        DanmakuSource::Bilibili => bilibili_fetch_danmaku(http, episode_id).await,
        DanmakuSource::Iqiyi => iqiyi_fetch_danmaku(http, episode_id).await,
        DanmakuSource::Youku => youku_fetch_danmaku(http, episode_id).await,
        DanmakuSource::Dandan => custom_api_fetch_danmaku(http, api_base, episode_id).await,
    }
}

/// 并行在自定义源与四大内置源检索弹幕剧目并按标题相关性排序
pub async fn search_danmaku(
    store: &Store,
    http: &HttpClient,
    keyword: &str,
) -> Vec<DanmakuAnimeOption> {
    let q = {
        let cleaned = clean_title(keyword);
        if cleaned.is_empty() {
            keyword.trim().to_string()
        } else {
            cleaned
        }
    };
    if q.is_empty() {
        return Vec::new();
    }
    let api_base = normalize_api_base(&get_settings(store).danmaku.api_base);

    let (custom_res, tx_res, bi_res, iq_res, yk_res) = tokio::join!(
        async {
            if api_base.is_empty() {
                Vec::new()
            } else {
                custom_api_search(http, &api_base, &q).await.unwrap_or_default()
            }
        },
        async { tencent_search(http, &q, None).await.unwrap_or_default() },
        async { bilibili_search(http, &q).await.unwrap_or_default() },
        async { iqiyi_search(http, &q, None).await.unwrap_or_default() },
        async { youku_search(http, &q).await.unwrap_or_default() }
    );

    let mut all = Vec::new();
    all.extend(custom_res);
    all.extend(tx_res);
    all.extend(bi_res);
    all.extend(iq_res);
    all.extend(yk_res);
    all.sort_by_key(|item| -score_title_match(&q, &item.title));
    all
}

/// 加载指定来源与集数的弹幕列表
pub async fn load_danmaku_episode(
    store: &Store,
    http: &HttpClient,
    source: DanmakuSource,
    episode_id: &str,
    title: Option<String>,
    episode_title: Option<String>,
    anime_id: Option<String>,
) -> DanmakuLoadResult {
    let api_base = normalize_api_base(&get_settings(store).danmaku.api_base);
    match fetch_by_source(http, source, episode_id, &api_base).await {
        Ok(items) if !items.is_empty() => DanmakuLoadResult {
            ok: true,
            source: source.label().to_string(),
            title,
            episode_title,
            anime_id,
            episode_id: Some(episode_id.to_string()),
            items,
            error: None,
        },
        Ok(_) => DanmakuLoadResult {
            ok: false,
            source: source.label().to_string(),
            title,
            episode_title,
            anime_id,
            episode_id: Some(episode_id.to_string()),
            items: Vec::new(),
            error: Some("该集暂无弹幕".to_string()),
        },
        Err(err) => DanmakuLoadResult {
            ok: false,
            source: source.label().to_string(),
            title,
            episode_title,
            anime_id,
            episode_id: None,
            items: Vec::new(),
            error: Some(err),
        },
    }
}

/// 自动匹配剧目与集数并加载弹幕（支持复用已手动锁定的 `anime_id` 与 `source`）
pub async fn match_and_load_danmaku(
    store: &Store,
    http: &HttpClient,
    title: Option<&str>,
    ep_name: Option<&str>,
    ep_index: Option<usize>,
    locked_anime_id: Option<&str>,
    locked_source: Option<DanmakuSource>,
) -> DanmakuLoadResult {
    let raw_title = title.unwrap_or("").trim();
    if raw_title.is_empty() {
        return DanmakuLoadResult {
            ok: false,
            source: String::new(),
            title: None,
            episode_title: None,
            anime_id: None,
            episode_id: None,
            items: Vec::new(),
            error: Some("缺少影片标题".to_string()),
        };
    }
    let q = {
        let cleaned = clean_title(raw_title);
        if cleaned.is_empty() {
            raw_title.to_string()
        } else {
            cleaned
        }
    };
    let target_ep = extract_episode_number(ep_name, ep_index);
    let api_base = normalize_api_base(&get_settings(store).danmaku.api_base);

    // 优先沿用用户当前剧手动锁定的弹幕剧目
    if let (Some(aid), Some(src)) = (locked_anime_id.filter(|s| !s.is_empty()), locked_source) {
        let locked_eps = match src {
            DanmakuSource::Tencent => {
                if let Ok((tabs, mut eps)) = tencent_get_page(http, aid, "").await {
                    if let Some(hit) = tabs.iter().find(|t| match (t.begin, t.end) {
                        (Some(b), Some(e)) => target_ep >= b && target_ep <= e && !t.page_context.is_empty(),
                        _ => false,
                    }) {
                        if let Ok((_, page_eps)) = tencent_get_page(http, aid, &hit.page_context).await {
                            if !page_eps.is_empty() {
                                eps = page_eps;
                            }
                        }
                    }
                    eps
                } else {
                    Vec::new()
                }
            }
            DanmakuSource::Dandan if !api_base.is_empty() => get_json(
                http,
                &format!("{api_base}/api/v2/bangumi/{}", url_enc(aid)),
                None,
                None,
            )
            .await
            .ok()
            .and_then(|v| {
                v.pointer("/bangumi/episodes").and_then(Value::as_array).map(|arr| {
                    arr.iter()
                        .filter_map(|e| {
                            let id = match e.get("episodeId") {
                                Some(Value::String(s)) => s.clone(),
                                Some(Value::Number(n)) => n.to_string(),
                                _ => return None,
                            };
                            let ep_title = e
                                .get("episodeTitle")
                                .and_then(Value::as_str)
                                .unwrap_or(&id)
                                .to_string();
                            Some(DanmakuEpisodeOption {
                                id,
                                title: ep_title,
                                source: DanmakuSource::Dandan,
                            })
                        })
                        .collect()
                })
            })
            .unwrap_or_default(),
            DanmakuSource::Bilibili => get_json(
                http,
                &format!("https://api.bilibili.com/pgc/view/web/season?season_id={}", url_enc(aid)),
                Some("https://www.bilibili.com/"),
                None,
            )
            .await
            .ok()
            .and_then(|v| {
                v.pointer("/result/episodes").and_then(Value::as_array).map(|arr| {
                    arr.iter()
                        .filter_map(|e| {
                            let cid = e.get("cid").and_then(Value::as_u64)?;
                            let t = e
                                .get("title")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            Some(DanmakuEpisodeOption {
                                id: cid.to_string(),
                                title: if t.is_empty() { cid.to_string() } else { t },
                                source: DanmakuSource::Bilibili,
                            })
                        })
                        .collect()
                })
            })
            .unwrap_or_default(),
            DanmakuSource::Iqiyi => {
                let page = if target_ep > 100 { target_ep.div_ceil(100) } else { 1 };
                get_json(
                    http,
                    &format!(
                        "https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid={}&page={page}&size=100",
                        url_enc(aid)
                    ),
                    Some("https://www.iqiyi.com/"),
                    None,
                )
                .await
                .ok()
                .and_then(|v| {
                    v.pointer("/data/epsodelist").and_then(Value::as_array).map(|arr| {
                        arr.iter()
                            .filter_map(|e| {
                                let tv_id = match e.get("tvId") {
                                    Some(Value::String(s)) => s.clone(),
                                    Some(Value::Number(n)) => n.to_string(),
                                    _ => return None,
                                };
                                let t = if let Some(ord) = e.get("order").and_then(Value::as_u64) {
                                    format!("第{ord}集")
                                } else {
                                    e.get("name").and_then(Value::as_str).unwrap_or(&tv_id).to_string()
                                };
                                Some(DanmakuEpisodeOption {
                                    id: tv_id,
                                    title: t,
                                    source: DanmakuSource::Iqiyi,
                                })
                            })
                            .collect()
                    })
                })
                .unwrap_or_default()
            }
            _ => Vec::new(),
        };
        if let Some(ep) = pick_episode_by_number(&locked_eps, target_ep) {
            let res = load_danmaku_episode(
                store,
                http,
                src,
                &ep.id,
                Some(q.clone()),
                Some(ep.title.clone()),
                Some(aid.to_string()),
            )
            .await;
            if res.ok {
                return res;
            }
        }
    }

    let (custom_res, tx_res, bi_res, iq_res, yk_res) = tokio::join!(
        async {
            if api_base.is_empty() {
                Vec::new()
            } else {
                custom_api_search(http, &api_base, &q).await.unwrap_or_default()
            }
        },
        async { tencent_search(http, &q, Some(target_ep)).await.unwrap_or_default() },
        async { bilibili_search(http, &q).await.unwrap_or_default() },
        async { iqiyi_search(http, &q, Some(target_ep)).await.unwrap_or_default() },
        async { youku_search(http, &q).await.unwrap_or_default() }
    );

    let mut all = Vec::new();
    all.extend(custom_res);
    all.extend(tx_res);
    all.extend(bi_res);
    all.extend(iq_res);
    all.extend(yk_res);

    let mut ranked: Vec<(i32, DanmakuAnimeOption)> = all
        .into_iter()
        .map(|a| {
            let bonus = if a.source == DanmakuSource::Dandan { 5 } else { 0 };
            (score_title_match(&q, &a.title) + bonus, a)
        })
        .filter(|(score, _)| *score >= 50)
        .collect();
    ranked.sort_by_key(|(score, _)| -score);

    for (_, anime) in ranked.into_iter().take(5) {
        let Some(ep) = pick_episode_by_number(&anime.episodes, target_ep) else {
            continue;
        };
        let res = load_danmaku_episode(
            store,
            http,
            anime.source,
            &ep.id,
            Some(anime.title.clone()),
            Some(ep.title.clone()),
            Some(anime.id.clone()),
        )
        .await;
        if res.ok {
            return res;
        }
    }

    DanmakuLoadResult {
        ok: false,
        source: String::new(),
        title: None,
        episode_title: None,
        anime_id: None,
        episode_id: None,
        items: Vec::new(),
        error: Some("未自动匹配到弹幕，可点击弹幕按钮手动搜索".to_string()),
    }
}

/// 从远程 HTTP/HTTPS 链接拉取并解析弹幕
pub async fn load_danmaku_from_url(http: &HttpClient, url: &str) -> DanmakuLoadResult {
    let target = url.trim();
    let lower = target.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return DanmakuLoadResult {
            ok: false,
            source: "链接".to_string(),
            title: None,
            episode_title: None,
            anime_id: None,
            episode_id: None,
            items: Vec::new(),
            error: Some("请输入有效的 http/https 弹幕链接".to_string()),
        };
    }
    let res = match http
        .inner()
        .get(target)
        .timeout(REQ_TIMEOUT)
        .header(USER_AGENT, DANMAKU_UA)
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        Ok(r) => {
            return DanmakuLoadResult {
                ok: false,
                source: "链接".to_string(),
                title: None,
                episode_title: None,
                anime_id: None,
                episode_id: None,
                items: Vec::new(),
                error: Some(format!("HTTP {}", r.status().as_u16())),
            }
        }
        Err(e) => {
            return DanmakuLoadResult {
                ok: false,
                source: "链接".to_string(),
                title: None,
                episode_title: None,
                anime_id: None,
                episode_id: None,
                items: Vec::new(),
                error: Some(e.to_string()),
            }
        }
    };
    let text = res.text().await.unwrap_or_default();
    let items = parse_danmaku_payload(&text);
    if items.is_empty() {
        DanmakuLoadResult {
            ok: false,
            source: "链接".to_string(),
            title: None,
            episode_title: None,
            anime_id: None,
            episode_id: None,
            items,
            error: Some("未解析到有效弹幕".to_string()),
        }
    } else {
        DanmakuLoadResult {
            ok: true,
            source: "链接".to_string(),
            title: Some(target.to_string()),
            episode_title: None,
            anime_id: None,
            episode_id: None,
            items,
            error: None,
        }
    }
}

/// 从本地文件读取并解析 XML/JSON 弹幕
pub async fn load_danmaku_from_file(file_path: &str) -> DanmakuLoadResult {
    match tokio::fs::read_to_string(file_path).await {
        Ok(content) => {
            let items = parse_danmaku_payload(&content);
            let name = file_path
                .split(['/', '\\'])
                .next_back()
                .unwrap_or(file_path)
                .to_string();
            if items.is_empty() {
                DanmakuLoadResult {
                    ok: false,
                    source: "本地文件".to_string(),
                    title: None,
                    episode_title: None,
                    anime_id: None,
                    episode_id: None,
                    items,
                    error: Some("文件中未解析到有效弹幕".to_string()),
                }
            } else {
                DanmakuLoadResult {
                    ok: true,
                    source: "本地文件".to_string(),
                    title: Some(name),
                    episode_title: None,
                    anime_id: None,
                    episode_id: None,
                    items,
                    error: None,
                }
            }
        }
        Err(e) => DanmakuLoadResult {
            ok: false,
            source: "本地文件".to_string(),
            title: None,
            episode_title: None,
            anime_id: None,
            episode_id: None,
            items: Vec::new(),
            error: Some(e.to_string()),
        },
    }
}

/// 测试自定义弹幕接口或内置直连弹幕源的连通性
pub async fn test_danmaku_source(
    store: &Store,
    http: &HttpClient,
    api_base_override: Option<&str>,
) -> TestResult {
    let started = Instant::now();
    let api_base = match api_base_override {
        Some(v) => normalize_api_base(v),
        None => normalize_api_base(&get_settings(store).danmaku.api_base),
    };
    if !api_base.is_empty() {
        return match custom_api_search(http, &api_base, "斗破苍穹").await {
            Ok(list) => TestResult {
                ok: true,
                ms: started.elapsed().as_millis() as u64,
                message: if list.is_empty() {
                    "自定义弹幕源连通正常（示例词未命中）".to_string()
                } else {
                    format!("自定义弹幕源连通正常（命中 {} 部剧目）", list.len())
                },
                sample: list.first().map(|a| a.title.clone()),
            },
            Err(e) => TestResult {
                ok: false,
                ms: started.elapsed().as_millis() as u64,
                message: format!("自定义弹幕源连接失败：{e}"),
                sample: None,
            },
        };
    }

    let (tx, bi, iq) = tokio::join!(
        async {
            if tencent_search(http, "斗破苍穹年番", Some(1))
                .await
                .map(|l| !l.is_empty())
                .unwrap_or(false)
            {
                "腾讯✓"
            } else {
                "腾讯✗"
            }
        },
        async {
            if bilibili_search(http, "凡人修仙传")
                .await
                .map(|l| !l.is_empty())
                .unwrap_or(false)
            {
                "B站✓"
            } else {
                "B站✗"
            }
        },
        async {
            if iqiyi_search(http, "狂飙", Some(1))
                .await
                .map(|l| !l.is_empty())
                .unwrap_or(false)
            {
                "爱奇艺✓"
            } else {
                "爱奇艺✗"
            }
        }
    );
    let checks = [tx, bi, iq];
    let ok_count = checks.iter().filter(|c| c.ends_with('✓')).count();
    TestResult {
        ok: ok_count > 0,
        ms: started.elapsed().as_millis() as u64,
        message: format!("内置弹幕源检测：{}", checks.join(" · ")),
        sample: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleans_titles_scores_and_extracts_episode_numbers() {
        assert_eq!(clean_title("【4K】斗破苍穹年番 2160P 更新至10集 2025"), "斗破苍穹年番");
        assert!(score_title_match("斗破苍穹", "斗破苍穹年番") >= 75);
        assert_eq!(extract_episode_number(Some("S01E08.mkv"), None), 8);
        assert_eq!(extract_episode_number(Some("第12集"), None), 12);
        assert_eq!(extract_episode_number(None, Some(2)), 3);
    }

    #[test]
    fn parses_xml_json_and_iqiyi_bullet_danmaku() {
        let xml = r#"<i><d p="12.5,5,25,16711680,0,0,0,0">你好 &amp; 世界</d><d p="2,1,25,16777215,0,0,0,0">开场</d></i>"#;
        let items = parse_danmaku_payload(xml);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].text, "开场");
        assert_eq!(items[1].text, "你好 & 世界");
        assert_eq!(items[1].mode, 1);
        assert_eq!(items[1].color, "#ff0000");

        let json_str = r#"{"comments":[{"p":"5.0,4,255","m":"底部弹幕"}]}"#;
        let j_items = parse_danmaku_payload(json_str);
        assert_eq!(j_items.len(), 1);
        assert_eq!(j_items[0].mode, 2);
        assert_eq!(j_items[0].color, "#0000ff");

        let bullet = "<bulletInfo><content>爱奇艺&lt;弹幕&gt;</content><showTime>3.2</showTime><color>00ff00</color></bulletInfo>";
        let b_items = parse_iqiyi_bullet_xml(bullet);
        assert_eq!(b_items.len(), 1);
        assert_eq!(b_items[0].text, "爱奇艺<弹幕>");
        assert_eq!(b_items[0].color, "#00ff00");
    }
}
