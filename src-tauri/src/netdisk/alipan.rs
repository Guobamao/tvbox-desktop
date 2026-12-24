//! 阿里云盘驱动实现（扫码登录、Token 刷新、分享列目录、单集转存、直链与彻底删除缓存）

use crate::http::HttpClient;
use crate::netdisk::common::{
    detect_media_format, extract_pwd_param, file_ext, filter_video_and_subtitles, now_ms,
    render_qr_data_url,
};
use crate::netdisk::types::{
    CleanupResult, InternalQrPoll, InternalQrSession, InternalSubtitleTrack, NetdiskError,
    NetdiskPlayRequest, ProviderPlayResolved, ShareFileItem, ShareRef, StoredNetdiskAccount,
};
use crate::types::{NetdiskProviderId, QrLoginSession, SubtitleTrack};
use base64::engine::general_purpose::STANDARD as BASE64_STD;
use base64::Engine;
use regex::Regex;
use reqwest::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, ORIGIN, REFERER, USER_AGENT};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::Duration;
use url::form_urlencoded;

/// 阿里云盘开放接口基地址
const ALI_API: &str = "https://api.aliyundrive.com";
/// 阿里云盘 OAuth 鉴权接口基地址
const ALI_AUTH: &str = "https://auth.aliyundrive.com";
/// 阿里云盘扫码登录接口基地址
const ALI_PASSPORT: &str = "https://passport.aliyundrive.com";
/// 阿里云盘请求 Referer
const ALI_REFERER: &str = "https://www.alipan.com/";
/// 阿里云盘客户端 User-Agent
const ALI_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) aDrive/6.1.0 Chrome/108.0.5359.215 Electron/22.3.27 Safari/537.36";
/// 分享目录最大递归深度
const MAX_DIR_DEPTH: usize = 5;
/// 单条分享最多收集的文件数上限
const MAX_SHARE_FILES: usize = 500;
/// 默认请求超时（15 秒）
const API_TIMEOUT: Duration = Duration::from_secs(15);

/// 识别阿里云盘分享链接
pub fn match_share_url(url: &str) -> Option<ShareRef> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let caps = RE
        .get_or_init(|| {
            Regex::new(r"(?i)https?://(?:www\.)?(?:alipan|aliyundrive)\.com/s/([a-zA-Z0-9]+)")
                .unwrap()
        })
        .captures(url)?;
    Some(ShareRef {
        provider: NetdiskProviderId::Alipan,
        share_id: caps[1].to_string(),
        passcode: extract_pwd_param(url),
        share_url: url.to_string(),
        name: None,
    })
}

/// 发起阿里云盘 API 请求并解析 JSON 响应
async fn ali_request(
    http: &HttpClient,
    method: reqwest::Method,
    url: &str,
    access_token: Option<&str>,
    share_token: Option<&str>,
    json_body: Option<&Value>,
    form_body: Option<&str>,
    timeout: Duration,
) -> Result<(u16, Value), NetdiskError> {
    let mut req = http
        .inner()
        .request(method, url)
        .timeout(timeout)
        .header(USER_AGENT, ALI_UA)
        .header(REFERER, ALI_REFERER)
        .header(ORIGIN, "https://www.alipan.com")
        .header(ACCEPT, "application/json, text/plain, */*");
    if let Some(tok) = access_token.filter(|s| !s.is_empty()) {
        req = req.header(AUTHORIZATION, format!("Bearer {tok}"));
    }
    if let Some(stok) = share_token.filter(|s| !s.is_empty()) {
        req = req.header("x-share-token", stok);
    }
    if let Some(jb) = json_body {
        req = req
            .header(CONTENT_TYPE, "application/json")
            .body(serde_json::to_string(jb).unwrap_or_default());
    } else if let Some(fb) = form_body {
        req = req
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(fb.to_string());
    }
    let res = req
        .send()
        .await
        .map_err(|e| NetdiskError::other(format!("请求阿里云盘失败：{e}")))?;
    let status = res.status().as_u16();
    let text = res
        .text()
        .await
        .map_err(|e| NetdiskError::other(format!("读取阿里云盘响应失败：{e}")))?;
    let data = serde_json::from_str::<Value>(&text).unwrap_or(Value::String(text));
    Ok((status, data))
}

/// 校验阿里云盘响应状态与业务错误码
fn check_ali_res(status: u16, data: &Value, fallback: &str) -> Result<(), NetdiskError> {
    let code = data.get("code").and_then(Value::as_str);
    if status == 401 || code == Some("AccessTokenInvalid") {
        return Err(NetdiskError::auth_expired("阿里云盘登录已过期，请重新扫码"));
    }
    if status == 429 {
        return Err(NetdiskError::rate_limit("阿里云盘请求过于频繁，请稍后再试"));
    }
    if status >= 400 || code.is_some() {
        let msg = data
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| {
                let tag = code
                    .map(str::to_string)
                    .unwrap_or_else(|| status.to_string());
                format!("{fallback}（{tag}）")
            });
        return Err(NetdiskError::other(msg));
    }
    Ok(())
}

/// 确保账号持有未过期的 `access_token` 与 `drive_id`
async fn ensure_fresh_auth(
    http: &HttpClient,
    account: &StoredNetdiskAccount,
) -> Result<StoredNetdiskAccount, NetdiskError> {
    let refresh_token = account
        .refresh_token
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| NetdiskError::unauthenticated("未登录阿里云盘"))?;
    let is_fresh = account.access_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
        && account.drive_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
        && account
            .expires_at
            .map(|exp| exp > now_ms() + 5 * 60 * 1000)
            .unwrap_or(false);
    if is_fresh {
        return Ok(account.clone());
    }
    let body = json!({
        "refresh_token": refresh_token,
        "grant_type": "refresh_token"
    });
    let (status, data) = ali_request(
        http,
        reqwest::Method::POST,
        &format!("{ALI_AUTH}/v2/account/token"),
        None,
        None,
        Some(&body),
        None,
        API_TIMEOUT,
    )
    .await?;
    let access_token = data
        .get("access_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            let msg = data
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("阿里云盘 Refresh Token 已失效，请重新扫码");
            NetdiskError::auth_expired(msg)
        })?;
    if status == 400 || status == 401 {
        return Err(NetdiskError::auth_expired(
            "阿里云盘 Refresh Token 已失效，请重新扫码",
        ));
    }
    let expires_in = data.get("expires_in").and_then(Value::as_u64).unwrap_or(7200);
    let next_refresh = data
        .get("refresh_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or(refresh_token);
    let drive_id = data
        .get("resource_drive_id")
        .or_else(|| data.get("default_drive_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let nickname = data
        .get("nick_name")
        .or_else(|| data.get("user_name"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| account.nickname.clone());

    Ok(StoredNetdiskAccount {
        access_token: Some(access_token.to_string()),
        refresh_token: Some(next_refresh.to_string()),
        expires_at: Some(now_ms() + expires_in * 1000),
        drive_id: Some(drive_id),
        nickname,
        expired: Some(false),
        checked_at: Some(now_ms()),
        ..account.clone()
    })
}

/// 确保根目录下的临时缓存目录存在并返回其 `file_id`
async fn ensure_cache_folder(
    http: &HttpClient,
    auth: &StoredNetdiskAccount,
    cache_dir_name: &str,
) -> Result<String, NetdiskError> {
    let tok = auth.access_token.as_deref();
    let drive_id = auth.drive_id.as_deref().unwrap_or("");
    if let Some(fid) = auth.cache_folder_id.as_deref().filter(|s| !s.is_empty()) {
        let body = json!({ "drive_id": drive_id, "file_id": fid });
        if let Ok((200, data)) = ali_request(
            http,
            reqwest::Method::POST,
            &format!("{ALI_API}/adrive/v1/file/get"),
            tok,
            None,
            Some(&body),
            None,
            API_TIMEOUT,
        )
        .await
        {
            let trashed = data.get("trashed").and_then(Value::as_bool).unwrap_or(false);
            if data.get("file_id").and_then(Value::as_str).is_some() && !trashed {
                return Ok(fid.to_string());
            }
        }
    }

    let list_body = json!({
        "drive_id": drive_id,
        "parent_file_id": "root",
        "limit": 100,
        "type": "folder"
    });
    let (status, list_data) = ali_request(
        http,
        reqwest::Method::POST,
        &format!("{ALI_API}/adrive/v3/file/list"),
        tok,
        None,
        Some(&list_body),
        None,
        API_TIMEOUT,
    )
    .await?;
    check_ali_res(status, &list_data, "读取阿里云盘根目录失败")?;
    if let Some(items) = list_data.get("items").and_then(Value::as_array) {
        for f in items {
            if f.get("type").and_then(Value::as_str) == Some("folder")
                && f.get("name").and_then(Value::as_str) == Some(cache_dir_name)
            {
                if let Some(fid) = f.get("file_id").and_then(Value::as_str) {
                    return Ok(fid.to_string());
                }
            }
        }
    }

    let create_body = json!({
        "drive_id": drive_id,
        "parent_file_id": "root",
        "name": cache_dir_name,
        "check_name_mode": "refuse",
        "type": "folder"
    });
    let (cs, cd) = ali_request(
        http,
        reqwest::Method::POST,
        &format!("{ALI_API}/adrive/v2/file/createWithFolders"),
        tok,
        None,
        Some(&create_body),
        None,
        API_TIMEOUT,
    )
    .await?;
    check_ali_res(cs, &cd, "创建阿里云盘临时目录失败")?;
    cd.get("file_id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| NetdiskError::other("创建阿里云盘临时目录未返回 file_id"))
}

/// 发起阿里云盘扫码登录
pub async fn start_qr_login(http: &HttpClient) -> Result<InternalQrSession, NetdiskError> {
    let url = format!(
        "{ALI_PASSPORT}/newlogin/qrcode/generate.do?appName=aliyun_drive&fromSite=52&appEntrance=web_default&isMobile=false&lang=zh_CN&returnUrl=&bizParams=&_bx-v=2.2.3"
    );
    let (_, res) = ali_request(
        http,
        reqwest::Method::GET,
        &url,
        None,
        None,
        None,
        None,
        Duration::from_secs(10),
    )
    .await?;
    let data = res.pointer("/content/data");
    let code_content = data
        .and_then(|d| d.get("codeContent"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| NetdiskError::other("获取阿里云盘登录二维码失败"))?;
    let t = data
        .and_then(|d| d.get("t"))
        .map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))
        .unwrap_or_default();
    let ck = data
        .and_then(|d| d.get("ck"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if t.is_empty() || ck.is_empty() {
        return Err(NetdiskError::other("获取阿里云盘登录二维码失败"));
    }
    let qr_image_data_url = render_qr_data_url(code_content);
    let mut internal = HashMap::new();
    internal.insert("t".to_string(), t);
    internal.insert("ck".to_string(), ck);
    Ok(InternalQrSession {
        public: QrLoginSession {
            session_id: uuid::Uuid::new_v4().to_string(),
            provider: NetdiskProviderId::Alipan,
            qr_url: code_content.to_string(),
            qr_image_data_url,
            expires_at: now_ms() + 3 * 60 * 1000,
        },
        internal,
    })
}

/// 轮询阿里云盘扫码登录状态
pub async fn poll_qr_login(
    http: &HttpClient,
    session: &mut InternalQrSession,
) -> Result<InternalQrPoll, NetdiskError> {
    if now_ms() > session.public.expires_at {
        return Ok(InternalQrPoll {
            status: "expired".to_string(),
            message: Some("二维码已过期".to_string()),
            account: None,
        });
    }
    let t = session.internal.get("t").cloned().unwrap_or_default();
    let ck = session.internal.get("ck").cloned().unwrap_or_default();
    let form_body = {
        let mut qs = form_urlencoded::Serializer::new(String::new());
        qs.append_pair("t", &t);
        qs.append_pair("ck", &ck);
        qs.append_pair("appName", "aliyun_drive");
        qs.append_pair("appEntrance", "web_default");
        qs.append_pair("isMobile", "false");
        qs.append_pair("lang", "zh_CN");
        qs.append_pair("returnUrl", "");
        qs.append_pair("fromSite", "52");
        qs.append_pair("bizParams", "");
        qs.append_pair("navlanguage", "zh-CN");
        qs.append_pair("navPlatform", "Win32");
        qs.finish()
    };
    let (_, res) = ali_request(
        http,
        reqwest::Method::POST,
        &format!("{ALI_PASSPORT}/newlogin/qrcode/query.do?appName=aliyun_drive&fromSite=52"),
        None,
        None,
        None,
        Some(&form_body),
        API_TIMEOUT,
    )
    .await?;
    let data = res.pointer("/content/data");
    let qr_status = data
        .and_then(|d| d.get("qrCodeStatus"))
        .and_then(Value::as_str)
        .unwrap_or("");
    match qr_status {
        "CONFIRMED" => {
            let biz_raw = data
                .and_then(|d| d.get("bizExt"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let refresh_token = BASE64_STD
                .decode(biz_raw.as_bytes())
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|v| {
                    v.pointer("/pds_login_result/refreshToken")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                })
                .filter(|s| !s.is_empty());
            let Some(rt) = refresh_token else {
                return Ok(InternalQrPoll {
                    status: "error".to_string(),
                    message: Some("扫码成功但未解析到 Refresh Token".to_string()),
                    account: None,
                });
            };
            let account = login_with_manual(http, &rt).await?;
            Ok(InternalQrPoll {
                status: "confirmed".to_string(),
                message: Some("登录成功".to_string()),
                account: Some(account),
            })
        }
        "EXPIRED" => Ok(InternalQrPoll {
            status: "expired".to_string(),
            message: Some("二维码已过期，请刷新".to_string()),
            account: None,
        }),
        "SCANED" => Ok(InternalQrPoll {
            status: "scanned".to_string(),
            message: Some("已扫码，请在阿里云盘 App 确认".to_string()),
            account: None,
        }),
        "CANCELED" => Ok(InternalQrPoll {
            status: "expired".to_string(),
            message: Some("已取消扫码".to_string()),
            account: None,
        }),
        _ => Ok(InternalQrPoll {
            status: "pending".to_string(),
            message: None,
            account: None,
        }),
    }
}

/// 使用手动输入的 Refresh Token 登录阿里云盘
pub async fn login_with_manual(
    http: &HttpClient,
    credential: &str,
) -> Result<StoredNetdiskAccount, NetdiskError> {
    let rt: String = credential
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if rt.len() < 16 {
        return Err(NetdiskError::other("请输入有效的阿里云盘 Refresh Token"));
    }
    check_status(
        http,
        &StoredNetdiskAccount {
            provider: NetdiskProviderId::Alipan,
            cookie: None,
            refresh_token: Some(rt),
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

/// 校验阿里云盘账号状态并刷新昵称、会员与容量信息
pub async fn check_status(
    http: &HttpClient,
    account: &StoredNetdiskAccount,
) -> Result<StoredNetdiskAccount, NetdiskError> {
    let auth = ensure_fresh_auth(http, account).await?;
    let tok = auth.access_token.as_deref();
    let empty = json!({});
    let personal_url = format!("{ALI_API}/v2/databox/get_personal_info");
    let user_url = format!("{ALI_API}/adrive/v2/user/get");
    let (personal_res, user_res) = tokio::join!(
        ali_request(
            http,
            reqwest::Method::POST,
            &personal_url,
            tok,
            None,
            Some(&empty),
            None,
            API_TIMEOUT,
        ),
        ali_request(
            http,
            reqwest::Method::POST,
            &user_url,
            tok,
            None,
            Some(&empty),
            None,
            API_TIMEOUT,
        ),
    );
    let (ps, pd) = personal_res?;
    check_ali_res(ps, &pd, "检测阿里云盘状态失败")?;
    let nick = user_res
        .ok()
        .and_then(|(_, d)| d.get("nick_name").and_then(Value::as_str).map(str::to_string))
        .filter(|s| !s.is_empty())
        .or_else(|| auth.nickname.clone())
        .unwrap_or_else(|| "阿里云盘用户".to_string());
    let vip_type = pd
        .pointer("/personal_rights_info/spu_id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && *s != "free")
        .map(str::to_string);
    let used_bytes = pd
        .pointer("/personal_space_info/used_size")
        .and_then(Value::as_u64)
        .filter(|&n| n > 0);
    let total_bytes = pd
        .pointer("/personal_space_info/total_size")
        .and_then(Value::as_u64)
        .filter(|&n| n > 0);
    Ok(StoredNetdiskAccount {
        nickname: Some(nick),
        vip_type,
        used_bytes,
        total_bytes,
        expired: Some(false),
        checked_at: Some(now_ms()),
        ..auth
    })
}

/// 递归列出阿里云盘分享目录中的视频与匹配字幕
pub async fn list_share_files(
    http: &HttpClient,
    account: &StoredNetdiskAccount,
    share: &ShareRef,
) -> Result<Vec<ShareFileItem>, NetdiskError> {
    let auth = ensure_fresh_auth(http, account).await?;
    let tok_body = json!({
        "share_id": share.share_id,
        "share_pwd": share.passcode.as_deref().unwrap_or("")
    });
    let (ts, td) = ali_request(
        http,
        reqwest::Method::POST,
        &format!("{ALI_API}/v2/share_link/get_share_token"),
        None,
        None,
        Some(&tok_body),
        None,
        API_TIMEOUT,
    )
    .await?;
    let share_token = td
        .get("share_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty() && ts < 400)
        .ok_or_else(|| {
            let msg = td
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("阿里云盘分享链接无效或提取码错误");
            NetdiskError::share_invalid(msg)
        })?
        .to_string();

    let mut collected = Vec::new();
    let mut stack: Vec<(String, String, usize)> = vec![("root".to_string(), String::new(), 0)];
    while let Some((parent_id, parent_path, depth)) = stack.pop() {
        if depth > MAX_DIR_DEPTH || collected.len() >= MAX_SHARE_FILES {
            continue;
        }
        let mut marker = String::new();
        let mut sub_dirs = Vec::new();
        for _ in 0..10 {
            let mut body = json!({
                "share_id": share.share_id,
                "parent_file_id": parent_id,
                "limit": 100,
                "order_by": "name",
                "order_direction": "ASC"
            });
            if !marker.is_empty() {
                if let Some(obj) = body.as_object_mut() {
                    obj.insert("marker".to_string(), Value::String(marker.clone()));
                }
            }
            let (ls, ld) = ali_request(
                http,
                reqwest::Method::POST,
                &format!("{ALI_API}/adrive/v2/file/list_by_share"),
                auth.access_token.as_deref(),
                Some(&share_token),
                Some(&body),
                None,
                API_TIMEOUT,
            )
            .await?;
            check_ali_res(ls, &ld, "读取阿里云盘分享目录失败")?;
            let items = ld
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if items.is_empty() {
                break;
            }
            for item in items {
                if collected.len() >= MAX_SHARE_FILES {
                    break;
                }
                let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
                let name = item.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                let fid = item.get("file_id").and_then(Value::as_str).unwrap_or("").to_string();
                if kind == "folder" {
                    if !fid.is_empty() {
                        sub_dirs.push((fid, format!("{parent_path}/{name}"), depth + 1));
                    }
                    continue;
                }
                collected.push(ShareFileItem {
                    provider: NetdiskProviderId::Alipan,
                    share_id: share.share_id.clone(),
                    passcode: share.passcode.clone(),
                    file_id: fid,
                    file_name: name,
                    file_size: item.get("size").and_then(Value::as_u64).unwrap_or(0),
                    is_dir: false,
                    parent_path: parent_path.clone(),
                    share_fid_token: None,
                    subtitles: Vec::new(),
                });
            }
            marker = ld
                .get("next_marker")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if marker.is_empty() {
                break;
            }
        }
        for d in sub_dirs.into_iter().rev() {
            stack.push(d);
        }
    }
    Ok(filter_video_and_subtitles(collected))
}

/// 按需转存阿里云盘单集并返回原画直链与转码流
pub async fn resolve_play(
    http: &HttpClient,
    account: &StoredNetdiskAccount,
    req_info: &NetdiskPlayRequest,
) -> Result<(ProviderPlayResolved, StoredNetdiskAccount), NetdiskError> {
    let mut auth = ensure_fresh_auth(http, account).await?;
    let folder_id = ensure_cache_folder(http, &auth, &req_info.cache_dir_name).await?;
    let tok_body = json!({
        "share_id": req_info.share_id,
        "share_pwd": req_info.passcode.as_deref().unwrap_or("")
    });
    let (_, td) = ali_request(
        http,
        reqwest::Method::POST,
        &format!("{ALI_API}/v2/share_link/get_share_token"),
        None,
        None,
        Some(&tok_body),
        None,
        API_TIMEOUT,
    )
    .await?;
    let share_token = td
        .get("share_token")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| NetdiskError::share_invalid("阿里云盘分享链接已失效"))?
        .to_string();

    let drive_id = auth.drive_id.as_deref().unwrap_or("");
    let copy_one = |fid: String| {
        let h = http.clone();
        let tok = auth.access_token.clone();
        let stok = share_token.clone();
        let share_id = req_info.share_id.clone();
        let folder = folder_id.clone();
        let did = drive_id.to_string();
        async move {
            let body = json!({
                "share_id": share_id,
                "file_id": fid,
                "to_parent_file_id": folder,
                "to_drive_id": did,
                "auto_rename": true
            });
            let (cs, cd) = ali_request(
                &h,
                reqwest::Method::POST,
                &format!("{ALI_API}/adrive/v2/file/copy"),
                tok.as_deref(),
                Some(&stok),
                Some(&body),
                None,
                API_TIMEOUT,
            )
            .await?;
            check_ali_res(cs, &cd, "阿里云盘转存失败")?;
            cd.get("file_id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .ok_or_else(|| NetdiskError::other("阿里云盘转存未返回 file_id"))
        }
    };

    let saved_video_id = copy_one(req_info.file_id.clone()).await?;
    let saved_subtitle_id = if let Some(sub_id) = req_info.subtitle_file_id.as_deref() {
        copy_one(sub_id.to_string()).await.ok()
    } else {
        None
    };

    let dl_body = json!({
        "drive_id": drive_id,
        "file_id": saved_video_id,
        "expire_sec": 14400
    });
    let (ds, dd) = ali_request(
        http,
        reqwest::Method::POST,
        &format!("{ALI_API}/v2/file/get_download_url"),
        auth.access_token.as_deref(),
        None,
        Some(&dl_body),
        None,
        API_TIMEOUT,
    )
    .await?;
    check_ali_res(ds, &dd, "获取阿里云盘原画直链失败")?;
    let original_url = dd
        .get("url")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| NetdiskError::other("阿里云盘未返回原画直链"))?;

    let mut subtitle_url = None;
    if let Some(sub_id) = saved_subtitle_id.as_deref() {
        let sub_body = json!({ "drive_id": drive_id, "file_id": sub_id, "expire_sec": 14400 });
        if let Ok((_, sd)) = ali_request(
            http,
            reqwest::Method::POST,
            &format!("{ALI_API}/v2/file/get_download_url"),
            auth.access_token.as_deref(),
            None,
            Some(&sub_body),
            None,
            API_TIMEOUT,
        )
        .await
        {
            subtitle_url = sd.get("url").and_then(Value::as_str).map(str::to_string);
        }
    }

    let mut transcode_url = None;
    let preview_body = json!({
        "drive_id": drive_id,
        "file_id": saved_video_id,
        "category": "live_transcoding",
        "template_id": ""
    });
    if let Ok((_, pd)) = ali_request(
        http,
        reqwest::Method::POST,
        &format!("{ALI_API}/v2/file/get_video_preview_play_info"),
        auth.access_token.as_deref(),
        None,
        Some(&preview_body),
        None,
        API_TIMEOUT,
    )
    .await
    {
        if let Some(tasks) = pd
            .pointer("/video_preview_play_info/live_transcoding_task_list")
            .and_then(Value::as_array)
        {
            let rank = ["QHD", "FHD", "HD", "SD", "LD"];
            let mut ready: Vec<(usize, String)> = tasks
                .iter()
                .filter_map(|t| {
                    let u = t.get("url").and_then(Value::as_str)?;
                    if u.is_empty() {
                        return None;
                    }
                    let tid = t.get("template_id").and_then(Value::as_str).unwrap_or("");
                    let idx = rank.iter().position(|&k| k == tid).unwrap_or(99);
                    Some((idx, u.to_string()))
                })
                .collect();
            ready.sort_by_key(|(idx, _)| *idx);
            transcode_url = ready.into_iter().next().map(|(_, u)| u);
        }
    }

    let mut play_headers = HashMap::new();
    play_headers.insert("Referer".to_string(), ALI_REFERER.to_string());
    play_headers.insert("User-Agent".to_string(), ALI_UA.to_string());

    let mut subtitles = Vec::new();
    if let (Some(sub_u), Some(sub_name)) = (subtitle_url, req_info.subtitle_file_name.as_deref()) {
        let ext = file_ext(sub_name);
        let fmt = if ext.is_empty() {
            "srt".to_string()
        } else {
            ext[1..].to_string()
        };
        subtitles.push(InternalSubtitleTrack {
            track: SubtitleTrack {
                name: sub_name.to_string(),
                url: sub_u,
                format: fmt,
            },
            headers: play_headers.clone(),
        });
    }

    auth.cache_folder_id = Some(folder_id);
    auth.cache_folder_name = Some(req_info.cache_dir_name.clone());
    Ok((
        ProviderPlayResolved {
            url: original_url,
            transcode_url,
            headers: play_headers,
            file_name: req_info.file_name.clone(),
            file_size: req_info.file_size,
            format: detect_media_format(&req_info.file_name),
            provider: NetdiskProviderId::Alipan,
            saved_file_id: Some(saved_video_id),
            saved_subtitle_id,
            subtitles,
        },
        auth,
    ))
}

/// 彻底删除阿里云盘临时缓存文件（不进回收站）
pub async fn cleanup_cache(
    http: &HttpClient,
    account: &StoredNetdiskAccount,
    file_ids: &[String],
    all: bool,
    cache_dir_name: &str,
) -> CleanupResult {
    if account.refresh_token.as_deref().unwrap_or("").is_empty() {
        return CleanupResult::default();
    }
    let auth = match ensure_fresh_auth(http, account).await {
        Ok(a) => a,
        Err(e) => {
            return CleanupResult {
                removed_ids: Vec::new(),
                errors: vec![e.message],
            }
        }
    };
    let drive_id = auth.drive_id.as_deref().unwrap_or("");
    let mut targets: Vec<String> = file_ids.to_vec();
    let mut errors = Vec::new();

    if all {
        match ensure_cache_folder(http, &auth, cache_dir_name).await {
            Ok(folder_id) => {
                let body = json!({
                    "drive_id": drive_id,
                    "parent_file_id": folder_id,
                    "limit": 200
                });
                if let Ok((ls, ld)) = ali_request(
                    http,
                    reqwest::Method::POST,
                    &format!("{ALI_API}/adrive/v3/file/list"),
                    auth.access_token.as_deref(),
                    None,
                    Some(&body),
                    None,
                    API_TIMEOUT,
                )
                .await
                {
                    if ls < 400 {
                        if let Some(items) = ld.get("items").and_then(Value::as_array) {
                            for item in items {
                                if let Some(fid) = item.get("file_id").and_then(Value::as_str) {
                                    if !targets.iter().any(|x| x == fid) {
                                        targets.push(fid.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Err(e) => errors.push(e.message),
        }
    }

    let mut removed_ids = Vec::new();
    for file_id in targets {
        let body = json!({ "drive_id": drive_id, "file_id": file_id });
        match ali_request(
            http,
            reqwest::Method::POST,
            &format!("{ALI_API}/adrive/v3/file/delete"),
            auth.access_token.as_deref(),
            None,
            Some(&body),
            None,
            API_TIMEOUT,
        )
        .await
        {
            Ok((status, _)) if status < 400 => removed_ids.push(file_id),
            Ok((status, _)) => errors.push(format!("删除 {file_id} 失败（HTTP {status}）")),
            Err(e) => errors.push(e.message),
        }
    }
    CleanupResult {
        removed_ids,
        errors,
    }
}
