//! 百度网盘驱动实现（扫码登录、STOKEN/csrfToken 补齐、wxlist 解析、转存与 DLNA 直链）

use crate::http::HttpClient;
use crate::netdisk::common::{
    detect_media_format, extract_pwd_param, file_ext, filter_video_and_subtitles,
    merge_cookie_string, now_ms,
};
use crate::netdisk::types::{
    CleanupResult, InternalQrPoll, InternalQrSession, InternalSubtitleTrack, NetdiskError,
    NetdiskPlayRequest, ProviderPlayResolved, ShareFileItem, ShareRef, StoredNetdiskAccount,
};
use crate::proxy::LocalProxy;
use crate::types::{NetdiskProviderId, QrLoginSession, SubtitleTrack};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use regex::Regex;
use reqwest::header::{
    ACCEPT_LANGUAGE, COOKIE, HeaderMap, HeaderName, HeaderValue, LOCATION, REFERER, SET_COOKIE,
    USER_AGENT,
};
use reqwest::redirect::Policy;
use reqwest::Client;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;
use url::form_urlencoded;

/// 百度网盘主接口基地址
const PAN_API: &str = "https://pan.baidu.com";
/// 百度通行证接口基地址
const PASSPORT_API: &str = "https://passport.baidu.com";
/// 百度网盘默认 Referer
const BAIDU_REFERER: &str = "https://pan.baidu.com/";
/// 百度网页端默认 User-Agent
const WEB_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/// 百度 `filemetas` 下载接口专用 User-Agent
const DOWNLOAD_UA: &str = "netdisk;P2SP;3.0.0.8";
/// 配合 `/api/mediainfo?clienttype=80&origin=dlna` 获取不限速原画直链的 UA
const ANDROID_DLNA_UA: &str = "netdisk;1.4.2;22021211RC;android-android;12;JSbridge4.4.0;jointBridge;1.1.0;";
/// 默认请求超时（15 秒）
const API_TIMEOUT: Duration = Duration::from_secs(15);

/// 百度 HTTP 请求响应结构
struct BaiduResp {
    status: u16,
    data: Option<Value>,
    text: String,
    set_cookies: Vec<String>,
    location: Option<String>,
}

/// 百度分享解析上下文
struct ShareContext {
    share_id: String,
    uk: String,
    cookie: String,
    root_list: Vec<Value>,
}

/// 对字符串进行 URL query 编码
fn url_enc(raw: &str) -> String {
    form_urlencoded::byte_serialize(raw.as_bytes()).collect()
}

/// 解析百度非标准 JSON（兼容 JSONP 包裹、单引号键名与 64 位整数 ID）
pub fn parse_safe_json(text: &str) -> Option<Value> {
    static JSONP_RE: OnceLock<Regex> = OnceLock::new();
    static SINGLE_KEY_RE: OnceLock<Regex> = OnceLock::new();
    static BIG_INT_RE: OnceLock<Regex> = OnceLock::new();

    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let unwrapped = JSONP_RE
        .get_or_init(|| Regex::new(r"(?s)^[a-zA-Z0-9_$.]+\((.*)\);?$").unwrap())
        .replace(trimmed, "$1");
    let quoted_keys = SINGLE_KEY_RE
        .get_or_init(|| Regex::new(r"([{,]\s*)'([^']+)'\s*:").unwrap())
        .replace_all(&unwrapped, r#"$1"$2":"#);
    let safe_text = BIG_INT_RE
        .get_or_init(|| Regex::new(r#""(fs_id|from_fs_id|uk|shareid)"\s*:\s*(\d{15,})"#).unwrap())
        .replace_all(&quoted_keys, r#""$1":"$2""#);
    serde_json::from_str::<Value>(&safe_text).ok()
}

/// 识别百度网盘分享链接（`/s/1...` 与 `/share/init?surl=...`）
pub fn match_share_url(url: &str) -> Option<ShareRef> {
    static SHORT_RE: OnceLock<Regex> = OnceLock::new();
    static INIT_RE: OnceLock<Regex> = OnceLock::new();
    let trimmed = url.trim();
    let raw_id = if let Some(caps) = SHORT_RE
        .get_or_init(|| Regex::new(r"(?i)https?://pan\.baidu\.com/s/([a-zA-Z0-9_-]+)").unwrap())
        .captures(trimmed)
    {
        let mut id = caps[1].to_string();
        if id.starts_with('1') && id.len() > 1 {
            id.remove(0);
        }
        id
    } else if let Some(caps) = INIT_RE
        .get_or_init(|| {
            Regex::new(r"(?i)https?://pan\.baidu\.com/share/init\?[^#\s]*\bsurl=([a-zA-Z0-9_-]+)")
                .unwrap()
        })
        .captures(trimmed)
    {
        caps[1].to_string()
    } else {
        return None;
    };
    Some(ShareRef {
        provider: NetdiskProviderId::Baidu,
        share_id: raw_id,
        passcode: extract_pwd_param(trimmed),
        share_url: url.to_string(),
        name: None,
    })
}

/// 创建禁用自动跳转的 HTTP 客户端（用于追踪 passport 跳转补齐 STOKEN）
fn no_redirect_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .build()
            .expect("构建百度无跳转 HTTP 客户端失败")
    })
}

/// 判断 Cookie 串中是否包含指定键名
fn has_cookie_key(cookie: &str, key: &str) -> bool {
    let target = key.to_ascii_lowercase();
    cookie.split(';').any(|part| {
        part.split('=')
            .next()
            .map(|k| k.trim().to_ascii_lowercase() == target)
            .unwrap_or(false)
    })
}

/// 提取 Cookie 串中指定键名的值
fn get_cookie_val(cookie: &str, key: &str) -> Option<String> {
    let target = key.to_ascii_lowercase();
    for part in cookie.split(';') {
        let Some(eq) = part.find('=') else {
            continue;
        };
        if part[..eq].trim().to_ascii_lowercase() == target {
            let v = part[eq + 1..].trim();
            if !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

/// 发起百度网盘 HTTP 请求并提取 JSON、`Set-Cookie` 与 `Location`
async fn bd_fetch(
    http: &HttpClient,
    method: reqwest::Method,
    url: &str,
    cookie: Option<&str>,
    body: Option<&str>,
    extra_headers: Option<&[(&str, &str)]>,
    timeout: Duration,
    follow_redirect: bool,
) -> Result<BaiduResp, NetdiskError> {
    let client = if follow_redirect {
        http.inner()
    } else {
        no_redirect_client()
    };
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(WEB_UA));
    headers.insert(REFERER, HeaderValue::from_static(BAIDU_REFERER));
    headers.insert(ACCEPT_LANGUAGE, HeaderValue::from_static("zh-CN,zh;q=0.9"));
    if let Some(c) = cookie.filter(|s| !s.is_empty()) {
        if let Ok(v) = HeaderValue::from_str(c) {
            headers.insert(COOKIE, v);
        }
    }
    if let Some(extras) = extra_headers {
        for &(k, v) in extras {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(v),
            ) {
                headers.insert(name, val);
            }
        }
    }
    let mut req = client.request(method, url).timeout(timeout).headers(headers);
    if let Some(b) = body {
        req = req.body(b.to_string());
    }
    let res = req
        .send()
        .await
        .map_err(|e| NetdiskError::other(format!("请求百度网盘失败：{e}")))?;
    let status = res.status().as_u16();
    let set_cookies: Vec<String> = res
        .headers()
        .get_all(SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(str::to_string)
        .collect();
    let location = res
        .headers()
        .get(LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let text = res
        .text()
        .await
        .map_err(|e| NetdiskError::other(format!("读取百度网盘响应失败：{e}")))?;
    let data = parse_safe_json(&text);
    Ok(BaiduResp {
        status,
        data,
        text,
        set_cookies,
        location,
    })
}

/// 校验百度响应状态与 `errno`
fn check_baidu_err(status: u16, data: Option<&Value>, fallback: &str) -> Result<(), NetdiskError> {
    let errno = data.and_then(|d| d.get("errno")).and_then(Value::as_i64);
    let errmsg = data
        .and_then(|d| d.get("errmsg").or_else(|| d.get("show_msg")))
        .and_then(Value::as_str)
        .unwrap_or("");
    if status == 401 || matches!(errno, Some(-6 | -1)) {
        return Err(NetdiskError::auth_expired("百度网盘登录已过期，请重新扫码"));
    }
    if matches!(errno, Some(31066 | -9 | -12 | -21 | 105)) {
        let msg = if errmsg.is_empty() {
            "百度网盘分享链接无效、已过期或提取码错误"
        } else {
            errmsg
        };
        return Err(NetdiskError::share_invalid(msg));
    }
    if status == 429 || matches!(errno, Some(31034 | 400_001)) {
        let msg = if errmsg.is_empty() {
            "百度网盘请求过于频繁，请稍后再试"
        } else {
            errmsg
        };
        return Err(NetdiskError::rate_limit(msg));
    }
    if let Some(code) = errno {
        if code != 0 {
            let msg = if errmsg.is_empty() {
                format!("{fallback}（错误码 {code}）")
            } else {
                errmsg.to_string()
            };
            return Err(NetdiskError::other(msg));
        }
    }
    if status >= 400 {
        return Err(NetdiskError::other(format!("{fallback}（HTTP {status}）")));
    }
    Ok(())
}

/// 过滤掉 passport 域的 STOKEN，避免覆盖 `pan.baidu.com` 作用域的同名凭证
fn filter_pan_set_cookies(set_cookies: &[String]) -> Vec<String> {
    set_cookies
        .iter()
        .filter(|sc| {
            let lower = sc.trim().to_ascii_lowercase();
            !(lower.starts_with("stoken=") && lower.contains("domain=passport.baidu.com"))
        })
        .cloned()
        .collect()
}

/// 补齐 `pan.baidu.com` 作用域的 `STOKEN` 与 `csrfToken`（缺少 `csrfToken` 会返回 `errno=-6`）
async fn ensure_pan_stoken(http: &HttpClient, raw_cookie: &str, force: bool) -> String {
    let mut cookie = raw_cookie.trim().to_string();
    if !force
        && has_cookie_key(&cookie, "BDUSS")
        && has_cookie_key(&cookie, "STOKEN")
        && has_cookie_key(&cookie, "csrfToken")
    {
        return cookie;
    }
    let saved_bduss = get_cookie_val(&cookie, "BDUSS");
    let merge_safe = |cur: &mut String, incoming: &[String]| {
        let filtered = filter_pan_set_cookies(incoming);
        if !filtered.is_empty() {
            *cur = merge_cookie_string(cur, &filtered);
            if let Some(ref b) = saved_bduss {
                if !has_cookie_key(cur, "BDUSS") {
                    *cur = merge_cookie_string(cur, &[format!("BDUSS={b}")]);
                }
            }
        }
    };

    if force || !has_cookie_key(&cookie, "STOKEN") {
        let mut current = format!(
            "{PASSPORT_API}/v3/login/api/auth/?return_type=3&tpl=netdisk&u={}",
            url_enc(&format!("{PAN_API}/disk/main"))
        );
        for _ in 0..8 {
            let Ok(res) = bd_fetch(
                http,
                reqwest::Method::GET,
                &current,
                Some(&cookie),
                None,
                None,
                Duration::from_secs(10),
                false,
            )
            .await
            else {
                break;
            };
            merge_safe(&mut cookie, &res.set_cookies);
            if let Some(loc) = res.location {
                if let Ok(next_url) = url::Url::parse(&current).and_then(|base| base.join(&loc)) {
                    if let Some((_, st)) = next_url.query_pairs().find(|(k, _)| k == "stoken") {
                        if !st.is_empty() {
                            cookie = merge_cookie_string(&cookie, &[format!("STOKEN={st}")]);
                        }
                    }
                    if (300..400).contains(&res.status) {
                        current = next_url.to_string();
                        continue;
                    }
                }
            }
            break;
        }
    }

    if force || !has_cookie_key(&cookie, "csrfToken") {
        if let Ok(main_res) = bd_fetch(
            http,
            reqwest::Method::GET,
            &format!("{PAN_API}/disk/main"),
            Some(&cookie),
            None,
            None,
            Duration::from_secs(10),
            true,
        )
        .await
        {
            merge_safe(&mut cookie, &main_res.set_cookies);
        }
    }
    cookie
}

/// 读取当前百度账号操作所需的 `bdstoken`
async fn fetch_bdstoken(http: &HttpClient, cookie: &str) -> Result<String, NetdiskError> {
    let fields = url_enc(r#"["bdstoken"]"#);
    let url = format!(
        "{PAN_API}/api/gettemplatevariable?channel=chunlei&web=1&app_id=250528&clienttype=0&fields={fields}"
    );
    let res = bd_fetch(http, reqwest::Method::GET, &url, Some(cookie), None, None, API_TIMEOUT, true).await?;
    check_baidu_err(res.status, res.data.as_ref(), "获取百度网盘 bdstoken 失败")?;
    res.data
        .as_ref()
        .and_then(|d| d.pointer("/result/bdstoken"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| NetdiskError::auth_expired("百度网盘未返回 bdstoken，请检查登录状态"))
}

/// 归一化 `randsk` 避免对已编码字符二次编码
fn normalize_bdclnd(raw: &str) -> String {
    static PCT_RE: OnceLock<Regex> = OnceLock::new();
    let s = raw.trim();
    if s.is_empty() {
        return String::new();
    }
    if PCT_RE
        .get_or_init(|| Regex::new(r"%[0-9a-fA-F]{2}").unwrap())
        .is_match(s)
    {
        s.to_string()
    } else {
        url_enc(s)
    }
}

/// 将 `wxlist` 的 URL-Safe Base64 `seckey` 转为 `BDCLND` Cookie 值
fn wx_sekey_to_bdclnd(raw: &str) -> String {
    let normalized = raw.trim().replace('-', "+").replace('_', "/").replace('~', "=");
    normalize_bdclnd(&normalized)
}

/// 为短链补齐 `wxlist` 所需的前导 `1`
fn to_wx_short_url(surl: &str) -> String {
    let s = surl.trim();
    if s.starts_with('1') && s.len() >= 23 {
        s.to_string()
    } else {
        format!("1{s}")
    }
}

/// 打开百度分享上下文（优先 `wxlist` 一跳取信息，失败时回退 HTML 提取 `share_uk`）
async fn open_share_context(
    http: &HttpClient,
    cookie: &str,
    surl: &str,
    passcode: Option<&str>,
) -> Result<ShareContext, NetdiskError> {
    let mut share_cookie = cookie.to_string();
    if let Some(pwd) = passcode.filter(|s| !s.is_empty()) {
        let v_url = format!(
            "{PAN_API}/share/verify?surl={}&t={}&channel=chunlei&web=1&app_id=250528&clienttype=0",
            url_enc(surl),
            now_ms()
        );
        let init_ref = format!("{PAN_API}/share/init?surl={}", url_enc(surl));
        let v_body = format!("pwd={}&vcode=&vcode_str=", url_enc(pwd));
        let v_res = bd_fetch(
            http,
            reqwest::Method::POST,
            &v_url,
            Some(&share_cookie),
            Some(&v_body),
            Some(&[
                ("Referer", init_ref.as_str()),
                ("Content-Type", "application/x-www-form-urlencoded"),
            ]),
            API_TIMEOUT,
            true,
        )
        .await?;
        if !v_res.set_cookies.is_empty() {
            share_cookie = merge_cookie_string(&share_cookie, &v_res.set_cookies);
        }
        let errno = v_res.data.as_ref().and_then(|d| d.get("errno")).and_then(Value::as_i64);
        if let Some(code) = errno {
            if code != 0 {
                if matches!(code, -9 | -12 | 105) {
                    return Err(NetdiskError::share_invalid("百度网盘分享提取码错误或分享已失效"));
                }
                check_baidu_err(v_res.status, v_res.data.as_ref(), "校验百度网盘提取码失败")?;
            }
        }
        if let Some(randsk) = v_res.data.as_ref().and_then(|d| d.get("randsk")).and_then(Value::as_str) {
            let bdclnd = normalize_bdclnd(randsk);
            if !bdclnd.is_empty() {
                share_cookie = merge_cookie_string(&share_cookie, &[format!("BDCLND={bdclnd}")]);
            }
        }
    }

    let wx_short = to_wx_short_url(surl);
    let wx_body = format!(
        "shorturl={}&dir=&root=1&pwd={}&page=1&num=100&order=time",
        url_enc(&wx_short),
        url_enc(passcode.unwrap_or(""))
    );
    let wx_res = bd_fetch(
        http,
        reqwest::Method::POST,
        &format!("{PAN_API}/share/wxlist?channel=weixin&version=2.2.2&clienttype=25&web=1"),
        Some(&share_cookie),
        Some(&wx_body),
        Some(&[
            ("User-Agent", "netdisk"),
            ("Referer", "https://pan.baidu.com/disk/home"),
            ("Content-Type", "application/x-www-form-urlencoded"),
        ]),
        API_TIMEOUT,
        true,
    )
    .await?;

    if let Some(d) = wx_res.data.as_ref() {
        if d.get("errno").and_then(Value::as_i64) == Some(0) {
            let share_id = d
                .pointer("/data/shareid")
                .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
                .filter(|s| !s.is_empty() && s != "null");
            let uk = d
                .pointer("/data/uk")
                .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
                .filter(|s| !s.is_empty() && s != "null");
            if let (Some(sid), Some(uk_val)) = (share_id, uk) {
                // 已有合法 BDCLND 时不覆盖，防止 wxlist seckey 破坏校验态
                if !has_cookie_key(&share_cookie, "BDCLND") {
                    if let Some(seckey) = d.pointer("/data/seckey").and_then(Value::as_str) {
                        let bdclnd = wx_sekey_to_bdclnd(seckey);
                        if !bdclnd.is_empty() {
                            share_cookie =
                                merge_cookie_string(&share_cookie, &[format!("BDCLND={bdclnd}")]);
                        }
                    }
                }
                let root_list = d
                    .pointer("/data/list")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                return Ok(ShareContext {
                    share_id: sid,
                    uk: uk_val,
                    cookie: share_cookie,
                    root_list,
                });
            }
        }
    }

    // 兜底从网页 HTML 提取 shareid 与分享者 share_uk
    let page_res = bd_fetch(
        http,
        reqwest::Method::GET,
        &format!("{PAN_API}/s/1{}", url_enc(surl)),
        Some(&share_cookie),
        None,
        Some(&[("Accept", "text/html,application/xhtml+xml,*/*")]),
        API_TIMEOUT,
        true,
    )
    .await?;
    if !page_res.set_cookies.is_empty() {
        share_cookie = merge_cookie_string(&share_cookie, &page_res.set_cookies);
    }
    static SID_RE: OnceLock<Regex> = OnceLock::new();
    static SUK_RE: OnceLock<Regex> = OnceLock::new();
    static UK_RE: OnceLock<Regex> = OnceLock::new();
    let sid_match = SID_RE
        .get_or_init(|| Regex::new(r#"(?i)"shareid"\s*:\s*"?(\d+)"?"#).unwrap())
        .captures(&page_res.text);
    let uk_match = SUK_RE
        .get_or_init(|| Regex::new(r#"(?i)"share_uk"\s*:\s*"?(\d+)"?"#).unwrap())
        .captures(&page_res.text)
        .or_else(|| {
            UK_RE
                .get_or_init(|| Regex::new(r#"(?i)"uk"\s*:\s*"?(\d+)"?"#).unwrap())
                .captures(&page_res.text)
        });
    if let (Some(sm), Some(um)) = (sid_match, uk_match) {
        return Ok(ShareContext {
            share_id: sm[1].to_string(),
            uk: um[1].to_string(),
            cookie: share_cookie,
            root_list: Vec::new(),
        });
    }
    if let Some(code) = wx_res.data.as_ref().and_then(|d| d.get("errno")).and_then(Value::as_i64) {
        if code != 0 {
            if matches!(code, -9 | -62 | 105) {
                return Err(NetdiskError::share_invalid("百度网盘分享需要提取码或链接已失效"));
            }
            check_baidu_err(wx_res.status, wx_res.data.as_ref(), "解析百度网盘分享失败")?;
        }
    }
    Err(NetdiskError::share_invalid("百度网盘分享链接无效或已被取消"))
}

/// 分页读取百度分享目录列表（优先 web `share/list`，子目录受限时回退 `wxlist`）
async fn list_share_dir(
    http: &HttpClient,
    ctx: &ShareContext,
    surl: &str,
    dir: Option<&str>,
    page: usize,
    passcode: Option<&str>,
) -> Result<Vec<Value>, NetdiskError> {
    if dir.is_none() && page == 1 && !ctx.root_list.is_empty() {
        return Ok(ctx.root_list.clone());
    }
    let dir_part = match dir {
        Some(d) => format!("&dir={}", url_enc(d)),
        None => "&root=1".to_string(),
    };
    let url = format!(
        "{PAN_API}/share/list?uk={}&shareid={}&order=other&desc=1&showempty=0&web=1&page={page}&num=100{dir_part}&channel=chunlei&app_id=250528&clienttype=0",
        url_enc(&ctx.uk),
        url_enc(&ctx.share_id)
    );
    let referer = format!("{PAN_API}/s/1{}", url_enc(surl));
    let res = bd_fetch(
        http,
        reqwest::Method::GET,
        &url,
        Some(&ctx.cookie),
        None,
        Some(&[("Referer", referer.as_str())]),
        API_TIMEOUT,
        true,
    )
    .await?;
    if let Some(d) = res.data.as_ref() {
        if d.get("errno").and_then(Value::as_i64) == Some(0) {
            if let Some(list) = d.get("list").and_then(Value::as_array) {
                return Ok(list.clone());
            }
        }
    }
    if let Some(d_path) = dir {
        let wx_body = format!(
            "shorturl={}&dir={}&root=0&pwd={}&page={page}&num=100&order=time",
            url_enc(&to_wx_short_url(surl)),
            url_enc(d_path),
            url_enc(passcode.unwrap_or(""))
        );
        let wx_res = bd_fetch(
            http,
            reqwest::Method::POST,
            &format!("{PAN_API}/share/wxlist?channel=weixin&version=2.2.2&clienttype=25&web=1"),
            Some(&ctx.cookie),
            Some(&wx_body),
            Some(&[
                ("User-Agent", "netdisk"),
                ("Referer", "https://pan.baidu.com/disk/home"),
                ("Content-Type", "application/x-www-form-urlencoded"),
            ]),
            API_TIMEOUT,
            true,
        )
        .await?;
        if let Some(d) = wx_res.data.as_ref() {
            if d.get("errno").and_then(Value::as_i64) == Some(0) {
                if let Some(list) = d.pointer("/data/list").and_then(Value::as_array) {
                    return Ok(list.clone());
                }
            }
        }
        check_baidu_err(wx_res.status, wx_res.data.as_ref(), "读取百度网盘分享目录失败")?;
    }
    check_baidu_err(res.status, res.data.as_ref(), "读取百度网盘分享目录失败")?;
    Ok(Vec::new())
}

/// 确保百度网盘根目录下的临时转存目录存在
async fn ensure_cache_dir(
    http: &HttpClient,
    cookie: &str,
    bdstoken: &str,
    cache_dir_name: &str,
) -> Result<(), NetdiskError> {
    let target = format!("/{}", cache_dir_name.trim_matches('/'));
    let url = format!(
        "{PAN_API}/api/create?a=commit&channel=chunlei&web=1&app_id=250528&bdstoken={}&clienttype=0",
        url_enc(bdstoken)
    );
    let body = format!("path={}&isdir=1&block_list=%5B%5D", url_enc(&target));
    let res = bd_fetch(
        http,
        reqwest::Method::POST,
        &url,
        Some(cookie),
        Some(&body),
        Some(&[("Content-Type", "application/x-www-form-urlencoded")]),
        API_TIMEOUT,
        true,
    )
    .await?;
    let errno = res.data.as_ref().and_then(|d| d.get("errno")).and_then(Value::as_i64);
    if matches!(errno, Some(0 | -8)) {
        return Ok(());
    }
    check_baidu_err(res.status, res.data.as_ref(), "创建百度网盘缓存目录失败")
}

/// 发起百度网盘扫码登录并下载二维码图片
pub async fn start_qr_login(http: &HttpClient) -> Result<InternalQrSession, NetdiskError> {
    let url = format!(
        "{PASSPORT_API}/v2/api/getqrcode?lp=pc&qrloginfrom=pc&gid=&callback=&apiver=v3&tt={}&tpl=netdisk",
        now_ms()
    );
    let res = bd_fetch(
        http,
        reqwest::Method::GET,
        &url,
        None,
        None,
        Some(&[("Referer", "https://passport.baidu.com/")]),
        API_TIMEOUT,
        true,
    )
    .await?;
    let data = res.data.as_ref();
    let errno = data.and_then(|d| d.get("errno")).and_then(Value::as_i64);
    let sign = data.and_then(|d| d.get("sign")).and_then(Value::as_str).unwrap_or("");
    let img_url = data.and_then(|d| d.get("imgurl")).and_then(Value::as_str).unwrap_or("");
    if errno != Some(0) || sign.is_empty() || img_url.is_empty() {
        let prompt = data
            .and_then(|d| d.get("prompt"))
            .and_then(Value::as_str)
            .unwrap_or("获取百度网盘登录二维码失败");
        return Err(NetdiskError::other(prompt));
    }
    let qr_url = if img_url.starts_with("http") {
        img_url.to_string()
    } else {
        format!("https://{img_url}")
    };
    let img_res = http
        .inner()
        .get(&qr_url)
        .timeout(API_TIMEOUT)
        .header(USER_AGENT, WEB_UA)
        .header(REFERER, "https://passport.baidu.com/")
        .send()
        .await
        .map_err(|e| NetdiskError::other(format!("下载百度网盘二维码图片失败：{e}")))?;
    if !img_res.status().is_success() {
        return Err(NetdiskError::other(format!(
            "下载百度网盘二维码图片失败（HTTP {}）",
            img_res.status().as_u16()
        )));
    }
    let bytes = img_res
        .bytes()
        .await
        .map_err(|e| NetdiskError::other(format!("读取二维码图片失败：{e}")))?;
    let qr_image_data_url = format!("data:image/png;base64,{}", BASE64_STD.encode(&bytes));
    let mut internal = HashMap::new();
    internal.insert("sign".to_string(), sign.to_string());
    internal.insert("cookie".to_string(), merge_cookie_string("", &res.set_cookies));
    Ok(InternalQrSession {
        public: QrLoginSession {
            session_id: uuid::Uuid::new_v4().to_string(),
            provider: NetdiskProviderId::Baidu,
            qr_url,
            qr_image_data_url,
            expires_at: now_ms() + 180_000,
        },
        internal,
    })
}

/// 轮询百度网盘扫码状态并换取含 `BDUSS`/`STOKEN`/`csrfToken` 的 Cookie
pub async fn poll_qr_login(
    http: &HttpClient,
    session: &mut InternalQrSession,
) -> Result<InternalQrPoll, NetdiskError> {
    if now_ms() > session.public.expires_at {
        return Ok(InternalQrPoll {
            status: "expired".to_string(),
            message: Some("二维码已过期，请刷新".to_string()),
            account: None,
        });
    }
    let sign = session.internal.get("sign").cloned().unwrap_or_default();
    if sign.is_empty() {
        return Ok(InternalQrPoll {
            status: "expired".to_string(),
            message: Some("扫码会话无效".to_string()),
            account: None,
        });
    }
    let mut cookie = session.internal.get("cookie").cloned().unwrap_or_default();
    let ts = now_ms();
    let poll_url = format!(
        "{PASSPORT_API}/channel/unicast?channel_id={}&tpl=netdisk&apiver=v3&tt={ts}&_={ts}",
        url_enc(&sign)
    );
    let poll_res = match bd_fetch(
        http,
        reqwest::Method::GET,
        &poll_url,
        Some(&cookie),
        None,
        Some(&[("Referer", "https://passport.baidu.com/")]),
        Duration::from_secs(5),
        true,
    )
    .await
    {
        Ok(r) => r,
        Err(_) => {
            return Ok(InternalQrPoll {
                status: "pending".to_string(),
                message: Some("请使用百度网盘或百度 App 扫描二维码".to_string()),
                account: None,
            })
        }
    };
    if !poll_res.set_cookies.is_empty() {
        cookie = merge_cookie_string(&cookie, &poll_res.set_cookies);
        session.internal.insert("cookie".to_string(), cookie.clone());
    }
    let errno = poll_res.data.as_ref().and_then(|d| d.get("errno")).and_then(Value::as_i64);
    if errno == Some(1) {
        return Ok(InternalQrPoll {
            status: "pending".to_string(),
            message: Some("请使用百度网盘或百度 App 扫描二维码".to_string()),
            account: None,
        });
    }
    let Some(channel_v) = poll_res
        .data
        .as_ref()
        .and_then(|d| d.get("channel_v"))
        .and_then(Value::as_str)
    else {
        return Ok(InternalQrPoll {
            status: "pending".to_string(),
            message: Some("等待扫码中".to_string()),
            account: None,
        });
    };
    let Ok(channel_data) = serde_json::from_str::<Value>(channel_v) else {
        return Ok(InternalQrPoll {
            status: "pending".to_string(),
            message: Some("等待扫码确认".to_string()),
            account: None,
        });
    };
    match channel_data.get("status").and_then(Value::as_i64) {
        Some(1) => Ok(InternalQrPoll {
            status: "scanned".to_string(),
            message: Some("已扫码，请在百度网盘 / 百度 App 确认登录".to_string()),
            account: None,
        }),
        Some(2) => Ok(InternalQrPoll {
            status: "expired".to_string(),
            message: Some("扫码已取消或过期，请刷新二维码".to_string()),
            account: None,
        }),
        Some(0) => {
            let Some(bdussd) = channel_data.get("v").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
                return Ok(InternalQrPoll {
                    status: "pending".to_string(),
                    message: Some("等待扫码确认".to_string()),
                    account: None,
                });
            };
            let now_ms_val = now_ms();
            let now_sec = now_ms_val / 1000;
            let login_url = format!(
                "{PASSPORT_API}/v3/login/main/qrbdusslogin?v={now_ms_val}&bduss={}&u={}&loginVersion=v4&qrcode=1&tpl=netdisk&apiver=v3&tt={now_ms_val}&alg=v1&time={now_sec}",
                url_enc(bdussd),
                url_enc(&format!("{PAN_API}/"))
            );
            let login_res = bd_fetch(
                http,
                reqwest::Method::GET,
                &login_url,
                Some(&cookie),
                None,
                Some(&[("Referer", "https://passport.baidu.com/")]),
                API_TIMEOUT,
                true,
            )
            .await?;
            let err_no = login_res
                .data
                .as_ref()
                .and_then(|d| d.pointer("/errInfo/no").or_else(|| d.get("code")))
                .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
                .unwrap_or_default();
            if !err_no.is_empty() && err_no != "0" && err_no != "110000" {
                let msg = login_res
                    .data
                    .as_ref()
                    .and_then(|d| d.pointer("/errInfo/msg").or_else(|| d.get("message")))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("百度扫码确认失败（{err_no}）"));
                return Err(NetdiskError::auth_expired(msg));
            }
            let pan_cookies = filter_pan_set_cookies(&login_res.set_cookies);
            cookie = merge_cookie_string(&cookie, &pan_cookies);
            let mut extra = Vec::new();
            if let Some(d) = login_res.data.as_ref().and_then(|x| x.get("data")) {
                if !has_cookie_key(&cookie, "BDUSS") {
                    if let Some(b) = d.get("bduss").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        extra.push(format!("BDUSS={b}"));
                    }
                }
                if !has_cookie_key(&cookie, "STOKEN") {
                    if let Some(s) = d.get("stoken").and_then(Value::as_str).filter(|s| !s.is_empty()) {
                        extra.push(format!("STOKEN={s}"));
                    } else if let Some(raw_list) = d.get("stokenList").and_then(Value::as_str) {
                        static NETDISK_RE: OnceLock<Regex> = OnceLock::new();
                        if let Some(caps) = NETDISK_RE
                            .get_or_init(|| Regex::new(r#"(?i)netdisk#([^"&,\]]+)"#).unwrap())
                            .captures(raw_list)
                        {
                            extra.push(format!("STOKEN={}", &caps[1]));
                        }
                    }
                }
            }
            if !extra.is_empty() {
                cookie = merge_cookie_string(&cookie, &extra);
            }
            if !has_cookie_key(&cookie, "BDUSS") {
                return Err(NetdiskError::auth_expired(
                    "百度扫码完成但未获取到 BDUSS，请刷新二维码重试",
                ));
            }
            let need_force = !has_cookie_key(&cookie, "STOKEN");
            cookie = ensure_pan_stoken(http, &cookie, need_force).await;
            let account = check_status(
                http,
                &StoredNetdiskAccount {
                    provider: NetdiskProviderId::Baidu,
                    cookie: Some(cookie),
                    refresh_token: None,
                    access_token: None,
                    expires_at: None,
                    drive_id: None,
                    nickname: None,
                    vip_type: None,
                    used_bytes: None,
                    total_bytes: None,
                    cache_folder_id: None,
                    cache_folder_name: None,
                    expired: Some(false),
                    checked_at: None,
                },
            )
            .await?;
            Ok(InternalQrPoll {
                status: "confirmed".to_string(),
                message: Some("百度网盘登录成功".to_string()),
                account: Some(account),
            })
        }
        _ => Ok(InternalQrPoll {
            status: "pending".to_string(),
            message: Some("等待扫码确认".to_string()),
            account: None,
        }),
    }
}

/// 使用手动 Cookie 或裸 `BDUSS` 登录百度网盘
pub async fn login_with_manual(
    http: &HttpClient,
    credential: &str,
) -> Result<StoredNetdiskAccount, NetdiskError> {
    let cleaned = credential.replace(['\r', '\n'], "").trim().to_string();
    if cleaned.is_empty() {
        return Err(NetdiskError::other(
            "请输入有效的百度网盘 Cookie（至少需包含 BDUSS）",
        ));
    }
    let raw_cookie = if !cleaned.contains('=') && cleaned.len() >= 20 && !cleaned.chars().any(char::is_whitespace) {
        format!("BDUSS={cleaned}")
    } else if !has_cookie_key(&cleaned, "BDUSS") {
        return Err(NetdiskError::other(
            "百度网盘 Cookie 缺少关键字段 BDUSS，请完整复制网页 Cookie 或直接粘贴 BDUSS 值",
        ));
    } else {
        cleaned
    };
    let cookie = ensure_pan_stoken(http, &raw_cookie, false).await;
    check_status(
        http,
        &StoredNetdiskAccount {
            provider: NetdiskProviderId::Baidu,
            cookie: Some(cookie),
            refresh_token: None,
            access_token: None,
            expires_at: None,
            drive_id: None,
            nickname: None,
            vip_type: None,
            used_bytes: None,
            total_bytes: None,
            cache_folder_id: None,
            cache_folder_name: None,
            expired: Some(false),
            checked_at: None,
        },
    )
    .await
}

/// 校验百度网盘账号状态并刷新昵称、会员类型与容量
pub async fn check_status(
    http: &HttpClient,
    account: &StoredNetdiskAccount,
) -> Result<StoredNetdiskAccount, NetdiskError> {
    let raw_cookie = account
        .cookie
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| NetdiskError::unauthenticated("未登录百度网盘"))?;
    let cookie = ensure_pan_stoken(http, raw_cookie, false).await;
    let quota_url = format!(
        "{PAN_API}/api/quota?checkfree=1&checkexpire=1&channel=chunlei&web=1&app_id=250528&clienttype=0"
    );
    let info_url = format!(
        "{PAN_API}/api/loginStatus?clienttype=0&app_id=250528&web=1&channel=chunlei"
    );
    let (q_res, i_res) = tokio::join!(
        bd_fetch(http, reqwest::Method::GET, &quota_url, Some(&cookie), None, None, API_TIMEOUT, true),
        bd_fetch(http, reqwest::Method::GET, &info_url, Some(&cookie), None, None, API_TIMEOUT, true),
    );
    let qr = q_res?;
    check_baidu_err(qr.status, qr.data.as_ref(), "检测百度网盘状态失败")?;
    let info_data = i_res.ok().and_then(|r| r.data);
    let vip_level = info_data
        .as_ref()
        .and_then(|d| d.pointer("/login_info/vip_type"))
        .and_then(Value::as_i64);
    let vip_type = match vip_level {
        Some(2) => Some("超级会员".to_string()),
        Some(1) => Some("普通会员".to_string()),
        Some(0) => Some("普通用户".to_string()),
        _ => account.vip_type.clone(),
    };
    let nickname = info_data
        .as_ref()
        .and_then(|d| d.pointer("/login_info/username"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| account.nickname.clone())
        .unwrap_or_else(|| "百度网盘用户".to_string());
    let used_bytes = qr
        .data
        .as_ref()
        .and_then(|d| d.get("used"))
        .and_then(Value::as_u64)
        .or(account.used_bytes);
    let total_bytes = qr
        .data
        .as_ref()
        .and_then(|d| d.get("total"))
        .and_then(Value::as_u64)
        .or(account.total_bytes);
    Ok(StoredNetdiskAccount {
        cookie: Some(cookie),
        nickname: Some(nickname),
        vip_type,
        used_bytes,
        total_bytes,
        expired: Some(false),
        checked_at: Some(now_ms()),
        ..account.clone()
    })
}

/// 递归列出百度网盘分享目录中的视频文件及匹配字幕
pub async fn list_share_files(
    http: &HttpClient,
    account: &StoredNetdiskAccount,
    share: &ShareRef,
) -> Result<Vec<ShareFileItem>, NetdiskError> {
    let raw_cookie = account
        .cookie
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| NetdiskError::unauthenticated("未登录百度网盘"))?;
    let cookie = ensure_pan_stoken(http, raw_cookie, false).await;
    let ctx = open_share_context(http, &cookie, &share.share_id, share.passcode.as_deref()).await?;

    let mut collected = Vec::new();
    let mut stack: Vec<(Option<String>, usize)> = vec![(None, 0)];
    while let Some((dir, depth)) = stack.pop() {
        if depth > 5 || collected.len() >= 500 {
            continue;
        }
        let mut sub_dirs = Vec::new();
        for page in 1..=5 {
            let list = list_share_dir(
                http,
                &ctx,
                &share.share_id,
                dir.as_deref(),
                page,
                share.passcode.as_deref(),
            )
            .await?;
            if list.is_empty() {
                break;
            }
            let list_len = list.len();
            for item in list {
                let is_dir = item
                    .get("isdir")
                    .map(|v| v.as_u64().unwrap_or_else(|| v.as_str().and_then(|s| s.parse().ok()).unwrap_or(0)))
                    .unwrap_or(0)
                    == 1;
                let server_name = item
                    .get("server_filename")
                    .and_then(Value::as_str)
                    .unwrap_or("video.mp4")
                    .to_string();
                let item_path = item
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("/{server_name}"));
                let parent_path = match item_path.rfind('/') {
                    Some(idx) if idx > 0 => item_path[..idx].to_string(),
                    _ => "/".to_string(),
                };
                if is_dir {
                    sub_dirs.push((Some(item_path), depth + 1));
                } else {
                    let fs_id = item
                        .get("fs_id")
                        .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
                        .unwrap_or_default();
                    collected.push(ShareFileItem {
                        provider: NetdiskProviderId::Baidu,
                        share_id: share.share_id.clone(),
                        passcode: share.passcode.clone(),
                        file_id: fs_id,
                        file_name: server_name,
                        file_size: item.get("size").and_then(Value::as_u64).unwrap_or(0),
                        is_dir: false,
                        parent_path,
                        share_fid_token: None,
                        subtitles: Vec::new(),
                    });
                }
                if collected.len() >= 500 {
                    break;
                }
            }
            if list_len < 100 || collected.len() >= 500 {
                break;
            }
        }
        for d in sub_dirs.into_iter().rev() {
            stack.push(d);
        }
    }
    Ok(filter_video_and_subtitles(collected))
}

/// 按需转存百度网盘单集并获取原画直链（优先 DLNA 接口，必要时探测官方转码 M3U8）
pub async fn resolve_play(
    http: &HttpClient,
    proxy: &LocalProxy,
    account: &StoredNetdiskAccount,
    req_info: &NetdiskPlayRequest,
) -> Result<(ProviderPlayResolved, String, String), NetdiskError> {
    let raw_cookie = account
        .cookie
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| NetdiskError::unauthenticated("未登录百度网盘"))?;
    let cookie = ensure_pan_stoken(http, raw_cookie, false).await;
    let bdstoken = fetch_bdstoken(http, &cookie).await?;
    let clean_dir = {
        let trimmed = req_info.cache_dir_name.trim_matches('/');
        if trimmed.is_empty() {
            "TVBoxDesktop_Cache".to_string()
        } else {
            trimmed.to_string()
        }
    };
    ensure_cache_dir(http, &cookie, &bdstoken, &clean_dir).await?;
    let ctx = open_share_context(http, &cookie, &req_info.share_id, req_info.passcode.as_deref()).await?;

    let mut fs_ids = vec![req_info.file_id.clone()];
    if let Some(sub_id) = req_info.subtitle_file_id.as_deref() {
        fs_ids.push(sub_id.to_string());
    }
    let transfer_url = format!(
        "{PAN_API}/share/transfer?shareid={}&from={}&ondup=newcopy&async=1&channel=chunlei&web=1&app_id=250528&bdstoken={}&clienttype=0",
        url_enc(&ctx.share_id),
        url_enc(&ctx.uk),
        url_enc(&bdstoken)
    );
    let share_ref = format!("{PAN_API}/s/1{}", url_enc(&req_info.share_id));
    let fsid_json = format!("[{}]", fs_ids.join(","));
    let transfer_body = format!(
        "fsidlist={}&path={}",
        url_enc(&fsid_json),
        url_enc(&format!("/{clean_dir}"))
    );
    let tr = bd_fetch(
        http,
        reqwest::Method::POST,
        &transfer_url,
        Some(&ctx.cookie),
        Some(&transfer_body),
        Some(&[
            ("Referer", share_ref.as_str()),
            ("Content-Type", "application/x-www-form-urlencoded"),
        ]),
        API_TIMEOUT,
        true,
    )
    .await?;
    let tr_errno = tr.data.as_ref().and_then(|d| d.get("errno")).and_then(Value::as_i64);
    // errno 12 表示目标文件已存在，其余非 0 按错误上报
    if !matches!(tr_errno, Some(0 | 12)) {
        check_baidu_err(tr.status, tr.data.as_ref(), "百度网盘单集转存失败")?;
    }

    let transferred = tr
        .data
        .as_ref()
        .and_then(|d| d.pointer("/extra/list"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let find_to = |id: &str| -> Option<String> {
        transferred.iter().find_map(|item| {
            let from_id = item
                .get("from_fs_id")
                .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))?;
            if from_id == id {
                item.get("to").and_then(Value::as_str).map(str::to_string)
            } else {
                None
            }
        })
    };
    let saved_video_path = find_to(&req_info.file_id)
        .or_else(|| transferred.first().and_then(|x| x.get("to").and_then(Value::as_str).map(str::to_string)))
        .unwrap_or_else(|| format!("/{clean_dir}/{}", req_info.file_name));
    let saved_sub_path = req_info.subtitle_file_id.as_deref().and_then(|sid| {
        find_to(sid).or_else(|| {
            req_info
                .subtitle_file_name
                .as_deref()
                .map(|n| format!("/{clean_dir}/{n}"))
        })
    });

    // 优先走 Android DLNA mediainfo 接口取不限速直链
    let mut dlink = String::new();
    let mut used_dlna = false;
    let dlna_url = format!(
        "{PAN_API}/api/mediainfo?type=M3U8_FLV_264_480&path={}&clienttype=80&origin=dlna",
        url_enc(&saved_video_path)
    );
    if let Ok(dlna_res) = bd_fetch(
        http,
        reqwest::Method::GET,
        &dlna_url,
        Some(&cookie),
        None,
        Some(&[("User-Agent", ANDROID_DLNA_UA), ("Referer", BAIDU_REFERER)]),
        Duration::from_secs(10),
        true,
    )
    .await
    {
        if let Some(u) = dlna_res
            .data
            .as_ref()
            .and_then(|d| d.pointer("/info/dlink"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
        {
            dlink = u.to_string();
            used_dlna = true;
        }
    }

    let mut info_list = Vec::new();
    if dlink.is_empty() || saved_sub_path.is_some() {
        let mut meta_targets = Vec::new();
        if dlink.is_empty() {
            meta_targets.push(saved_video_path.clone());
        }
        if let Some(ref sp) = saved_sub_path {
            meta_targets.push(sp.clone());
        }
        let meta_url = format!(
            "{PAN_API}/api/filemetas?dlink=1&target={}&channel=chunlei&web=1&app_id=250528&clienttype=0",
            url_enc(&serde_json::to_string(&meta_targets).unwrap_or_default())
        );
        let meta_res = bd_fetch(
            http,
            reqwest::Method::GET,
            &meta_url,
            Some(&cookie),
            None,
            Some(&[("User-Agent", DOWNLOAD_UA)]),
            API_TIMEOUT,
            true,
        )
        .await?;
        if dlink.is_empty() {
            check_baidu_err(meta_res.status, meta_res.data.as_ref(), "获取百度网盘原画直链失败")?;
        }
        info_list = meta_res
            .data
            .as_ref()
            .and_then(|d| d.get("info"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
    }

    let video_meta = info_list
        .iter()
        .find(|i| i.get("path").and_then(Value::as_str) == Some(saved_video_path.as_str()))
        .or_else(|| info_list.first());
    if dlink.is_empty() {
        dlink = video_meta
            .and_then(|m| m.get("dlink").and_then(Value::as_str))
            .unwrap_or("")
            .to_string();
    }
    if dlink.is_empty() {
        return Err(NetdiskError::other("百度网盘未返回原画直链（dlink）"));
    }

    let mut play_headers = HashMap::new();
    play_headers.insert("Cookie".to_string(), cookie.clone());
    play_headers.insert(
        "User-Agent".to_string(),
        if used_dlna { ANDROID_DLNA_UA } else { DOWNLOAD_UA }.to_string(),
    );
    play_headers.insert("Referer".to_string(), BAIDU_REFERER.to_string());

    let actual_name = video_meta
        .and_then(|m| m.get("server_filename").or_else(|| m.get("filename")))
        .and_then(Value::as_str)
        .unwrap_or(&req_info.file_name)
        .to_string();
    let format = detect_media_format(&actual_name);
    let browser_native = matches!(format.as_str(), "mp4" | "m4v" | "webm");

    let mut transcode_url = None;
    if !used_dlna || !browser_native {
        for tpl in ["M3U8_AUTO_1080", "M3U8_AUTO_720", "M3U8_AUTO_480"] {
            let stream_api = format!(
                "{PAN_API}/rest/2.0/xpan/file?method=streaming&path={}&type={tpl}&app_id=250528&clienttype=0&channel=chunlei&web=1",
                url_enc(&saved_video_path)
            );
            let Ok(probe) = bd_fetch(
                http,
                reqwest::Method::GET,
                &stream_api,
                Some(&cookie),
                None,
                None,
                Duration::from_secs(8),
                true,
            )
            .await
            else {
                continue;
            };
            let mut m3u8_text = if probe.status == 200 && probe.text.contains("#EXTM3U") {
                probe.text.clone()
            } else {
                String::new()
            };
            if m3u8_text.is_empty() {
                if let Some(d) = probe.data.as_ref() {
                    if d.get("errno").and_then(Value::as_i64) == Some(133) {
                        if let Some(ad_tok) = d.get("adToken").and_then(Value::as_str) {
                            let with_ad_url = format!("{stream_api}&adToken={}", url_enc(ad_tok));
                            if let Ok(with_ad) = bd_fetch(
                                http,
                                reqwest::Method::GET,
                                &with_ad_url,
                                Some(&cookie),
                                None,
                                None,
                                Duration::from_secs(8),
                                true,
                            )
                            .await
                            {
                                if with_ad.status == 200 && with_ad.text.contains("#EXTM3U") {
                                    m3u8_text = with_ad.text;
                                }
                            }
                        }
                    }
                }
            }
            if !m3u8_text.is_empty() {
                if let Ok(proxy_url) = proxy
                    .register_static_stream(
                        stream_api,
                        play_headers.clone(),
                        Some("transcode.m3u8".to_string()),
                        m3u8_text.into_bytes(),
                        "application/vnd.apple.mpegurl",
                        None,
                    )
                    .await
                {
                    transcode_url = Some(proxy_url);
                    break;
                }
            }
        }
    }

    let mut subtitles = Vec::new();
    if let (Some(ref sp), Some(sub_name)) = (&saved_sub_path, req_info.subtitle_file_name.as_deref()) {
        if let Some(sub_dlink) = info_list
            .iter()
            .find(|i| i.get("path").and_then(Value::as_str) == Some(sp.as_str()))
            .and_then(|i| i.get("dlink").and_then(Value::as_str))
            .filter(|s| !s.is_empty())
        {
            let mut sub_headers = HashMap::new();
            sub_headers.insert("Cookie".to_string(), cookie.clone());
            sub_headers.insert("User-Agent".to_string(), DOWNLOAD_UA.to_string());
            sub_headers.insert("Referer".to_string(), BAIDU_REFERER.to_string());
            let ext = file_ext(sub_name);
            let fmt = if ext.is_empty() {
                "srt".to_string()
            } else {
                ext[1..].to_string()
            };
            subtitles.push(InternalSubtitleTrack {
                track: SubtitleTrack {
                    name: sub_name.to_string(),
                    url: sub_dlink.to_string(),
                    format: fmt,
                },
                headers: sub_headers,
            });
        }
    }

    let file_size = video_meta
        .and_then(|m| m.get("size").and_then(Value::as_u64))
        .or(req_info.file_size);

    Ok((
        ProviderPlayResolved {
            url: dlink,
            transcode_url,
            headers: play_headers,
            file_name: actual_name,
            file_size,
            format,
            provider: NetdiskProviderId::Baidu,
            saved_file_id: Some(saved_video_path),
            saved_subtitle_id: saved_sub_path,
            subtitles,
        },
        cookie,
        clean_dir,
    ))
}

/// 批量清理百度网盘临时转存目录中的文件
pub async fn cleanup_cache(
    http: &HttpClient,
    account: &StoredNetdiskAccount,
    file_ids: &[String],
    all: bool,
    cache_dir_name: &str,
) -> CleanupResult {
    let Some(raw_cookie) = account.cookie.as_deref().filter(|s| !s.is_empty()) else {
        return CleanupResult::default();
    };
    let cookie = ensure_pan_stoken(http, raw_cookie, false).await;
    let clean_dir = {
        let trimmed = cache_dir_name.trim_matches('/');
        if trimmed.is_empty() {
            "TVBoxDesktop_Cache"
        } else {
            trimmed
        }
    };
    let mut targets: HashSet<String> = file_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| s.starts_with('/'))
        .collect();
    let mut errors = Vec::new();

    if all {
        let list_url = format!(
            "{PAN_API}/api/list?dir={}&order=time&desc=1&num=200&web=1&channel=chunlei&app_id=250528&clienttype=0",
            url_enc(&format!("/{clean_dir}"))
        );
        match bd_fetch(http, reqwest::Method::GET, &list_url, Some(&cookie), None, None, API_TIMEOUT, true).await {
            Ok(res) => {
                if let Some(d) = res.data.as_ref() {
                    if d.get("errno").and_then(Value::as_i64) == Some(0) {
                        if let Some(list) = d.get("list").and_then(Value::as_array) {
                            for item in list {
                                if let Some(p) = item.get("path").and_then(Value::as_str) {
                                    targets.insert(p.to_string());
                                }
                            }
                        }
                    }
                }
            }
            Err(e) => errors.push(e.message),
        }
    }

    if targets.is_empty() {
        return CleanupResult {
            removed_ids: Vec::new(),
            errors,
        };
    }
    let filelist: Vec<String> = targets.into_iter().collect();
    let bdstoken = match fetch_bdstoken(http, &cookie).await {
        Ok(t) => t,
        Err(e) => {
            errors.push(e.message);
            return CleanupResult {
                removed_ids: Vec::new(),
                errors,
            };
        }
    };
    let del_url = format!(
        "{PAN_API}/api/filemanager?opera=delete&async=2&onnest=fail&channel=chunlei&web=1&app_id=250528&bdstoken={}&clienttype=0",
        url_enc(&bdstoken)
    );
    let del_body = format!(
        "filelist={}",
        url_enc(&serde_json::to_string(&filelist).unwrap_or_default())
    );
    match bd_fetch(
        http,
        reqwest::Method::POST,
        &del_url,
        Some(&cookie),
        Some(&del_body),
        Some(&[("Content-Type", "application/x-www-form-urlencoded")]),
        API_TIMEOUT,
        true,
    )
    .await
    {
        Ok(res) => match check_baidu_err(res.status, res.data.as_ref(), "清理百度网盘临时目录失败") {
            Ok(()) => CleanupResult {
                removed_ids: filelist,
                errors,
            },
            Err(e) => {
                errors.push(e.message);
                CleanupResult {
                    removed_ids: Vec::new(),
                    errors,
                }
            }
        },
        Err(e) => {
            errors.push(e.message);
            CleanupResult {
                removed_ids: Vec::new(),
                errors,
            }
        }
    }
}
