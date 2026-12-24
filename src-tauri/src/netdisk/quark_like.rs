//! 夸克与 UC 网盘共享驱动实现（扫码登录、目录递归、单集转存、直链与缓存清理）

use crate::http::HttpClient;
use crate::netdisk::common::{
    detect_media_format, extract_pwd_param, file_ext, filter_video_and_subtitles,
    merge_cookie_string, now_ms, render_qr_data_url,
};
use crate::netdisk::types::{
    CleanupResult, InternalQrPoll, InternalQrSession, InternalSubtitleTrack, NetdiskError,
    NetdiskPlayRequest, ProviderPlayResolved, ShareFileItem, ShareRef, StoredNetdiskAccount,
};
use crate::types::{NetdiskProviderId, QrLoginSession, SubtitleTrack};
use regex::Regex;
use reqwest::header::{
    ACCEPT, CONTENT_TYPE, COOKIE, HeaderMap, HeaderName, HeaderValue, ORIGIN, REFERER, SET_COOKIE,
    USER_AGENT,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use url::form_urlencoded;

/// 分享目录最大递归深度
const MAX_DIR_DEPTH: usize = 5;
/// 单条分享最多收集的文件数上限
const MAX_SHARE_FILES: usize = 500;
/// `stoken` 缓存有效期（10 分钟）
const STOKEN_TTL: Duration = Duration::from_secs(10 * 60);
/// 夸克/UC 接口默认请求超时（15 秒）
const API_TIMEOUT: Duration = Duration::from_secs(15);

/// 夸克/UC 差异化配置参数
#[derive(Debug, Clone)]
pub struct QuarkLikeConfig {
    pub id: NetdiskProviderId,
    pub name: &'static str,
    pub drive_base: &'static str,
    pub account_info_url: &'static str,
    pub referer: &'static str,
    pub user_agent: &'static str,
    pub pr_param: &'static str,
    pub cas_base: &'static str,
    pub cas_post: bool,
    pub cas_referer: &'static str,
    pub cas_user_agent: Option<&'static str>,
    pub account_info_extra_qs: &'static str,
    pub qr_client_id: &'static str,
}

impl QuarkLikeConfig {
    /// 返回夸克网盘默认配置
    pub fn quark() -> Self {
        Self {
            id: NetdiskProviderId::Quark,
            name: "夸克网盘",
            drive_base: "https://drive-pc.quark.cn/1/clouddrive",
            account_info_url: "https://pan.quark.cn/account/info",
            referer: "https://pan.quark.cn/",
            user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/3.0.1 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch",
            pr_param: "ucpro",
            cas_base: "https://uop.quark.cn",
            cas_post: false,
            cas_referer: "https://pan.quark.cn/",
            cas_user_agent: Some("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"),
            account_info_extra_qs: "&fr=pc&platform=pc",
            qr_client_id: "532",
        }
    }

    /// 返回 UC 网盘默认配置
    pub fn uc() -> Self {
        Self {
            id: NetdiskProviderId::Uc,
            name: "UC 网盘",
            drive_base: "https://pc-api.uc.cn/1/clouddrive",
            account_info_url: "https://drive.uc.cn/account/info",
            referer: "https://drive.uc.cn/",
            user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/1.8.7 Chrome/100.0.4896.160 Electron/18.3.5.16-b62cf9c50d Safari/537.36 Channel/ucpan_other_ch",
            pr_param: "UCBrowser",
            cas_base: "https://api.open.uc.cn",
            cas_post: true,
            cas_referer: "https://broccoli.uc.cn/",
            cas_user_agent: None,
            account_info_extra_qs: "",
            qr_client_id: "381",
        }
    }

    /// 根据扫码 token 生成移动端授权二维码 URL
    fn qr_url(&self, token: &str) -> String {
        let enc: String = form_urlencoded::byte_serialize(token.as_bytes()).collect();
        match self.id {
            NetdiskProviderId::Quark => format!(
                "https://su.quark.cn/4_eMHBJ?token={enc}&client_id=532&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400"
            ),
            _ => format!(
                "https://su.uc.cn/1_n0ZCv?uc_param_str=dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt&token={enc}&client_id=381&uc_biz_str=S%3Acustom%7CC%3Atitlebar_fix"
            ),
        }
    }
}

/// 单次 API 调用的原始响应包装
struct ApiResult {
    status: u16,
    data: Value,
    set_cookies: Vec<String>,
}

/// 夸克/UC 通用网盘驱动句柄（持有短时 `stoken` 缓存）
#[derive(Clone)]
pub struct QuarkLikeProvider {
    pub cfg: QuarkLikeConfig,
    qs_base: String,
    stoken_cache: Arc<Mutex<HashMap<String, (String, Instant)>>>,
}

impl QuarkLikeProvider {
    /// 创建夸克或 UC 网盘驱动实例
    pub fn new(cfg: QuarkLikeConfig) -> Self {
        let pr_enc: String = form_urlencoded::byte_serialize(cfg.pr_param.as_bytes()).collect();
        Self {
            cfg,
            qs_base: format!("pr={pr_enc}&fr=pc"),
            stoken_cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// 识别夸克或 UC 网盘分享链接
    pub fn match_share_url(&self, url: &str) -> Option<ShareRef> {
        static QUARK_RE: OnceLock<Regex> = OnceLock::new();
        static UC_RE: OnceLock<Regex> = OnceLock::new();
        let re = match self.cfg.id {
            NetdiskProviderId::Quark => {
                QUARK_RE.get_or_init(|| Regex::new(r"(?i)https?://pan\.quark\.cn/s/([a-zA-Z0-9]+)").unwrap())
            }
            _ => UC_RE.get_or_init(|| Regex::new(r"(?i)https?://drive\.uc\.cn/s/([a-zA-Z0-9]+)").unwrap()),
        };
        let caps = re.captures(url)?;
        Some(ShareRef {
            provider: self.cfg.id,
            share_id: caps[1].to_string(),
            passcode: extract_pwd_param(url),
            share_url: url.to_string(),
            name: None,
        })
    }

    /// 发起带默认浏览器与网盘来源头的 HTTP 请求
    async fn req(
        &self,
        http: &HttpClient,
        method: reqwest::Method,
        url: &str,
        cookie: Option<&str>,
        json_body: Option<&Value>,
        form_body: Option<&str>,
        extra_headers: Option<&[(&str, &str)]>,
        timeout: Duration,
    ) -> Result<ApiResult, NetdiskError> {
        let origin = url::Url::parse(self.cfg.referer)
            .ok()
            .map(|u| u.origin().ascii_serialization())
            .unwrap_or_else(|| self.cfg.referer.trim_end_matches('/').to_string());
        let mut headers = HeaderMap::new();
        if let Ok(v) = HeaderValue::from_str(self.cfg.user_agent) {
            headers.insert(USER_AGENT, v);
        }
        headers.insert(ACCEPT, HeaderValue::from_static("application/json, text/plain, */*"));
        if let Ok(v) = HeaderValue::from_str(self.cfg.referer) {
            headers.insert(REFERER, v);
        }
        if let Ok(v) = HeaderValue::from_str(&origin) {
            headers.insert(ORIGIN, v);
        }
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

        let mut builder = http.inner().request(method, url).timeout(timeout).headers(headers);
        if let Some(jb) = json_body {
            builder = builder
                .header(CONTENT_TYPE, "application/json")
                .body(serde_json::to_string(jb).unwrap_or_default());
        } else if let Some(fb) = form_body {
            builder = builder
                .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(fb.to_string());
        }

        let res = builder
            .send()
            .await
            .map_err(|e| NetdiskError::other(format!("请求{}失败：{e}", self.cfg.name)))?;
        let status = res.status().as_u16();
        let set_cookies: Vec<String> = res
            .headers()
            .get_all(SET_COOKIE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .map(str::to_string)
            .collect();
        let text = res
            .text()
            .await
            .map_err(|e| NetdiskError::other(format!("读取{}响应失败：{e}", self.cfg.name)))?;
        let data = serde_json::from_str::<Value>(&text).unwrap_or(Value::String(text));
        Ok(ApiResult {
            status,
            data,
            set_cookies,
        })
    }

    /// 校验响应状态码与业务错误码，映射为统一错误分类
    fn check_code(&self, res: &ApiResult, fallback: &str) -> Result<(), NetdiskError> {
        let code = res
            .data
            .get("code")
            .or_else(|| res.data.get("status"))
            .and_then(Value::as_i64);
        let msg = res
            .data
            .get("message")
            .or_else(|| res.data.get("msg"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if res.status == 401
            || matches!(code, Some(401 | 31001 | 31002))
            || (res.status == 403 && code.is_none())
            || msg.contains("未登录")
            || (msg.contains("登录") && msg.contains("过期"))
            || msg.to_ascii_lowercase().contains("auth")
        {
            return Err(NetdiskError::auth_expired(format!(
                "{}登录已过期，请重新扫码",
                self.cfg.name
            )));
        }
        if res.status == 429 {
            return Err(NetdiskError::rate_limit(format!(
                "{}请求过于频繁，请稍后再试",
                self.cfg.name
            )));
        }
        if res.status >= 400
            || matches!(res.data.get("code").and_then(Value::as_i64), Some(c) if c != 0)
        {
            let err_msg = if msg.is_empty() {
                format!("{fallback}（HTTP {}）", res.status)
            } else {
                msg.to_string()
            };
            return Err(NetdiskError::other(err_msg));
        }
        Ok(())
    }

    /// 构造 CAS 扫码接口专用请求头
    fn cas_headers(&self) -> Vec<(&'static str, String)> {
        let mut out = Vec::new();
        if !self.cfg.cas_referer.is_empty() {
            out.push(("Referer", self.cfg.cas_referer.to_string()));
            if let Ok(u) = url::Url::parse(self.cfg.cas_referer) {
                out.push(("Origin", u.origin().ascii_serialization()));
            }
        }
        if let Some(ua) = self.cfg.cas_user_agent {
            out.push(("User-Agent", ua.to_string()));
        }
        out
    }

    /// 获取并短时缓存分享链接对应的 `stoken`
    async fn fetch_share_token(
        &self,
        http: &HttpClient,
        cookie: &str,
        share_id: &str,
        passcode: Option<&str>,
        force_refresh: bool,
    ) -> Result<String, NetdiskError> {
        let key = format!("{share_id}:{}", passcode.unwrap_or(""));
        if !force_refresh {
            let guard = self.stoken_cache.lock().unwrap();
            if let Some((tok, at)) = guard.get(&key) {
                if at.elapsed() < STOKEN_TTL {
                    return Ok(tok.clone());
                }
            }
        }
        let body = json!({
            "pwd_id": share_id,
            "passcode": passcode.unwrap_or("")
        });
        let url = format!("{}/share/sharepage/token?{}", self.cfg.drive_base, self.qs_base);
        let res = self
            .req(http, reqwest::Method::POST, &url, Some(cookie), Some(&body), None, None, API_TIMEOUT)
            .await?;
        self.check_code(&res, &format!("解析{}分享链接失败", self.cfg.name))?;
        let stoken = res
            .data
            .pointer("/data/stoken")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                NetdiskError::share_invalid(format!("{}分享链接已失效或需要提取码", self.cfg.name))
            })?;
        self.stoken_cache
            .lock()
            .unwrap()
            .insert(key, (stoken.to_string(), Instant::now()));
        Ok(stoken.to_string())
    }

    /// 确保根目录下的临时转存缓存文件夹存在并返回其 `fid`
    async fn ensure_cache_folder(
        &self,
        http: &HttpClient,
        cookie: &str,
        cache_dir_name: &str,
        known_folder_id: Option<&str>,
    ) -> Result<String, NetdiskError> {
        if let Some(fid) = known_folder_id.filter(|s| !s.is_empty()) {
            let enc: String = form_urlencoded::byte_serialize(fid.as_bytes()).collect();
            let check_url = format!(
                "{}/file/sort?{}&pdir_fid={enc}&_page=1&_size=1",
                self.cfg.drive_base, self.qs_base
            );
            if let Ok(chk) = self
                .req(http, reqwest::Method::GET, &check_url, Some(cookie), None, None, None, API_TIMEOUT)
                .await
            {
                if chk.status == 200 && chk.data.get("code").and_then(Value::as_i64) == Some(0) {
                    return Ok(fid.to_string());
                }
            }
        }
        let root_url = format!(
            "{}/file/sort?{}&pdir_fid=0&_page=1&_size=100&_fetch_total=1",
            self.cfg.drive_base, self.qs_base
        );
        let root_res = self
            .req(http, reqwest::Method::GET, &root_url, Some(cookie), None, None, None, API_TIMEOUT)
            .await?;
        self.check_code(&root_res, &format!("读取{}根目录失败", self.cfg.name))?;
        if let Some(list) = root_res.data.pointer("/data/list").and_then(Value::as_array) {
            for item in list {
                let is_dir = item.get("dir").and_then(Value::as_bool).unwrap_or(false);
                let name = item.get("file_name").and_then(Value::as_str).unwrap_or("");
                if is_dir && name == cache_dir_name {
                    if let Some(fid) = item.get("fid").and_then(Value::as_str) {
                        return Ok(fid.to_string());
                    }
                }
            }
        }
        let create_url = format!("{}/file?{}", self.cfg.drive_base, self.qs_base);
        let create_body = json!({
            "pdir_fid": "0",
            "file_name": cache_dir_name,
            "dir_path": "",
            "dir_init_lock": false
        });
        let create_res = self
            .req(
                http,
                reqwest::Method::POST,
                &create_url,
                Some(cookie),
                Some(&create_body),
                None,
                None,
                API_TIMEOUT,
            )
            .await?;
        self.check_code(&create_res, "创建临时转存目录失败")?;
        create_res
            .data
            .pointer("/data/fid")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| NetdiskError::other(format!("创建{}临时转存目录未返回 fid", self.cfg.name)))
    }

    /// 轮询转存异步任务直至完成
    async fn poll_task(
        &self,
        http: &HttpClient,
        cookie: &str,
        task_id: &str,
    ) -> Result<Value, NetdiskError> {
        let enc: String = form_urlencoded::byte_serialize(task_id.as_bytes()).collect();
        for i in 0..15 {
            let url = format!(
                "{}/task?{}&task_id={enc}&retry_index={i}",
                self.cfg.drive_base, self.qs_base
            );
            let res = self
                .req(http, reqwest::Method::GET, &url, Some(cookie), None, None, None, API_TIMEOUT)
                .await?;
            self.check_code(&res, "查询转存任务失败")?;
            let data = res.data.get("data").cloned().unwrap_or(Value::Null);
            match data.get("status").and_then(Value::as_i64) {
                Some(2) => return Ok(data),
                Some(3) => {
                    let msg = data
                        .get("task_title")
                        .and_then(Value::as_str)
                        .unwrap_or("转存失败");
                    return Err(NetdiskError::other(msg.to_string()));
                }
                _ => tokio::time::sleep(Duration::from_millis(400)).await,
            }
        }
        Err(NetdiskError::other(format!("{}转存任务超时", self.cfg.name)))
    }

    /// 发起扫码登录并生成会话二维码
    pub async fn start_qr_login(&self, http: &HttpClient) -> Result<InternalQrSession, NetdiskError> {
        let request_id = if self.cfg.cas_post {
            now_ms().to_string()
        } else {
            uuid::Uuid::new_v4().to_string()
        };
        let cas_hdrs = self.cas_headers();
        let hdr_refs: Vec<(&str, &str)> = cas_hdrs.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let res = if self.cfg.cas_post {
            let body = format!(
                "client_id={}&v=1.2&request_id={}",
                self.cfg.qr_client_id, request_id
            );
            self.req(
                http,
                reqwest::Method::POST,
                &format!("{}/cas/ajax/getTokenForQrcodeLogin", self.cfg.cas_base),
                None,
                None,
                Some(&body),
                Some(&hdr_refs),
                Duration::from_secs(10),
            )
            .await?
        } else {
            let url = format!(
                "{}/cas/ajax/getTokenForQrcodeLogin?client_id={}&v=1.2&request_id={request_id}",
                self.cfg.cas_base, self.cfg.qr_client_id
            );
            self.req(
                http,
                reqwest::Method::GET,
                &url,
                None,
                None,
                None,
                Some(&hdr_refs),
                Duration::from_secs(10),
            )
            .await?
        };
        let token = res
            .data
            .pointer("/data/members/token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| NetdiskError::other(format!("获取{}登录二维码失败", self.cfg.name)))?;
        let cas_cookie = merge_cookie_string("", &res.set_cookies);
        let qr_url = self.cfg.qr_url(token);
        let qr_image_data_url = render_qr_data_url(&qr_url);
        let mut internal = HashMap::new();
        internal.insert("token".to_string(), token.to_string());
        internal.insert("requestId".to_string(), request_id);
        internal.insert("casCookie".to_string(), cas_cookie);
        Ok(InternalQrSession {
            public: QrLoginSession {
                session_id: uuid::Uuid::new_v4().to_string(),
                provider: self.cfg.id,
                qr_url,
                qr_image_data_url,
                expires_at: now_ms() + 3 * 60 * 1000,
            },
            internal,
        })
    }

    /// 轮询扫码确认状态并在成功后换取完整 Cookie
    pub async fn poll_qr_login(
        &self,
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
        let token = session.internal.get("token").cloned().unwrap_or_default();
        let request_id = if self.cfg.cas_post {
            now_ms().to_string()
        } else {
            session.internal.get("requestId").cloned().unwrap_or_default()
        };
        let mut cas_cookie = session.internal.get("casCookie").cloned().unwrap_or_default();
        let cas_hdrs = self.cas_headers();
        let hdr_refs: Vec<(&str, &str)> = cas_hdrs.iter().map(|(k, v)| (*k, v.as_str())).collect();
        let tok_enc: String = form_urlencoded::byte_serialize(token.as_bytes()).collect();
        let req_enc: String = form_urlencoded::byte_serialize(request_id.as_bytes()).collect();

        let res = if self.cfg.cas_post {
            let body = format!(
                "client_id={}&v=1.2&request_id={req_enc}&token={tok_enc}",
                self.cfg.qr_client_id
            );
            self.req(
                http,
                reqwest::Method::POST,
                &format!("{}/cas/ajax/getServiceTicketByQrcodeToken", self.cfg.cas_base),
                Some(&cas_cookie),
                None,
                Some(&body),
                Some(&hdr_refs),
                API_TIMEOUT,
            )
            .await?
        } else {
            let url = format!(
                "{}/cas/ajax/getServiceTicketByQrcodeToken?client_id={}&v=1.2&token={tok_enc}&request_id={req_enc}",
                self.cfg.cas_base, self.cfg.qr_client_id
            );
            self.req(
                http,
                reqwest::Method::GET,
                &url,
                Some(&cas_cookie),
                None,
                None,
                Some(&hdr_refs),
                API_TIMEOUT,
            )
            .await?
        };
        cas_cookie = merge_cookie_string(&cas_cookie, &res.set_cookies);
        session.internal.insert("casCookie".to_string(), cas_cookie.clone());

        let status = res.data.get("status").and_then(Value::as_i64).unwrap_or(0);
        if status == 2_000_000 {
            let Some(st) = res
                .data
                .pointer("/data/members/service_ticket")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            else {
                return Ok(InternalQrPoll {
                    status: "error".to_string(),
                    message: Some("未拿到 service_ticket".to_string()),
                    account: None,
                });
            };
            let st_enc: String = form_urlencoded::byte_serialize(st.as_bytes()).collect();
            let info_url = format!(
                "{}?st={st_enc}{}",
                self.cfg.account_info_url, self.cfg.account_info_extra_qs
            );
            let info_res = self
                .req(http, reqwest::Method::GET, &info_url, Some(&cas_cookie), None, None, None, API_TIMEOUT)
                .await?;
            if info_res.data.get("success").and_then(Value::as_bool) == Some(false) {
                let msg = info_res
                    .data
                    .get("msg")
                    .or_else(|| info_res.data.get("code"))
                    .map(|v| v.as_str().unwrap_or("换取登录凭证失败").to_string())
                    .unwrap_or_else(|| "换取登录凭证失败".to_string());
                return Ok(InternalQrPoll {
                    status: "error".to_string(),
                    message: Some(msg),
                    account: None,
                });
            }
            let mut cookie = merge_cookie_string(&cas_cookie, &info_res.set_cookies);
            let ping_url = format!("{}/config?{}&uc_param_str=", self.cfg.drive_base, self.qs_base);
            if let Ok(ping) = self
                .req(http, reqwest::Method::GET, &ping_url, Some(&cookie), None, None, None, API_TIMEOUT)
                .await
            {
                cookie = merge_cookie_string(&cookie, &ping.set_cookies);
            }
            if cookie.is_empty() {
                return Ok(InternalQrPoll {
                    status: "error".to_string(),
                    message: Some("扫码成功但未获取到 Cookie".to_string()),
                    account: None,
                });
            }
            let nick = info_res
                .data
                .pointer("/data/nickname")
                .and_then(Value::as_str)
                .map(str::to_string);
            let account = self
                .check_status(
                    http,
                    &StoredNetdiskAccount {
                        provider: self.cfg.id,
                        cookie: Some(cookie),
                        refresh_token: None,
                        access_token: None,
                        expires_at: None,
                        drive_id: None,
                        nickname: nick,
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
            return Ok(InternalQrPoll {
                status: "confirmed".to_string(),
                message: Some("登录成功".to_string()),
                account: Some(account),
            });
        }
        if status == 50_004_002 || status == 40_001_001 {
            return Ok(InternalQrPoll {
                status: "expired".to_string(),
                message: Some("二维码已失效，请刷新".to_string()),
                account: None,
            });
        }
        if status == 50_004_003
            || res.data.pointer("/data/members/scan_status").and_then(Value::as_i64) == Some(1)
        {
            return Ok(InternalQrPoll {
                status: "scanned".to_string(),
                message: Some("已扫码，请在客户端确认登录".to_string()),
                account: None,
            });
        }
        Ok(InternalQrPoll {
            status: "pending".to_string(),
            message: None,
            account: None,
        })
    }

    /// 使用手动填写的 Cookie 校验并登录
    pub async fn login_with_manual(
        &self,
        http: &HttpClient,
        credential: &str,
    ) -> Result<StoredNetdiskAccount, NetdiskError> {
        let cookie = credential.replace(['\r', '\n'], "").trim().to_string();
        if cookie.is_empty() || !cookie.contains('=') {
            return Err(NetdiskError::other(format!("请输入有效的{} Cookie", self.cfg.name)));
        }
        self.check_status(
            http,
            &StoredNetdiskAccount {
                provider: self.cfg.id,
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

    /// 校验账号 Cookie 有效性并刷新昵称、会员与容量信息
    pub async fn check_status(
        &self,
        http: &HttpClient,
        account: &StoredNetdiskAccount,
    ) -> Result<StoredNetdiskAccount, NetdiskError> {
        let cookie = account
            .cookie
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| NetdiskError::unauthenticated(format!("未登录{}", self.cfg.name)))?;
        let info_url = format!("{}?fr=pc&platform=pc", self.cfg.account_info_url);
        let member_url = format!(
            "{}/member?{}&fetch_subscribe=true&_ch=home",
            self.cfg.drive_base, self.qs_base
        );
        let (info_res, member_res) = tokio::join!(
            self.req(http, reqwest::Method::GET, &info_url, Some(cookie), None, None, None, API_TIMEOUT),
            self.req(http, reqwest::Method::GET, &member_url, Some(cookie), None, None, None, API_TIMEOUT),
        );
        let member_res = member_res?;
        self.check_code(&member_res, &format!("检测{}状态失败", self.cfg.name))?;
        let mut set_cookies = Vec::new();
        let mut nickname = account.nickname.clone();
        if let Ok(ir) = info_res {
            if ir.data.get("success").and_then(Value::as_bool) != Some(false) {
                set_cookies.extend(ir.set_cookies);
            }
            if let Some(n) = ir.data.pointer("/data/nickname").and_then(Value::as_str) {
                if !n.is_empty() {
                    nickname = Some(n.to_string());
                }
            }
        }
        set_cookies.extend(member_res.set_cookies);
        let merged_cookie = merge_cookie_string(cookie, &set_cookies);
        let m_data = member_res.data.get("data");
        let vip_type = m_data
            .and_then(|d| d.get("member_type"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && *s != "NORMAL")
            .map(str::to_string);
        let used_bytes = m_data
            .and_then(|d| d.get("use_capacity"))
            .and_then(Value::as_u64)
            .filter(|&n| n > 0);
        let total_bytes = m_data
            .and_then(|d| d.get("total_capacity"))
            .and_then(Value::as_u64)
            .filter(|&n| n > 0);
        Ok(StoredNetdiskAccount {
            cookie: Some(merged_cookie),
            nickname: nickname.or_else(|| Some(format!("{}用户", self.cfg.name))),
            vip_type,
            used_bytes,
            total_bytes,
            expired: Some(false),
            checked_at: Some(now_ms()),
            ..account.clone()
        })
    }

    /// 递归列出分享目录中的视频文件并自动匹配外挂字幕
    pub async fn list_share_files(
        &self,
        http: &HttpClient,
        account: &StoredNetdiskAccount,
        share: &ShareRef,
    ) -> Result<Vec<ShareFileItem>, NetdiskError> {
        let cookie = account
            .cookie
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| NetdiskError::unauthenticated(format!("请先登录{}", self.cfg.name)))?;
        let stoken = self
            .fetch_share_token(http, cookie, &share.share_id, share.passcode.as_deref(), false)
            .await?;

        let mut collected = Vec::new();
        let mut stack: Vec<(String, String, usize)> = vec![("0".to_string(), String::new(), 0)];
        let pwd_enc: String = form_urlencoded::byte_serialize(share.share_id.as_bytes()).collect();
        let stk_enc: String = form_urlencoded::byte_serialize(stoken.as_bytes()).collect();

        while let Some((pdir_fid, parent_path, depth)) = stack.pop() {
            if depth > MAX_DIR_DEPTH || collected.len() >= MAX_SHARE_FILES {
                continue;
            }
            let pdir_enc: String = form_urlencoded::byte_serialize(pdir_fid.as_bytes()).collect();
            let mut sub_dirs = Vec::new();
            for page in 1..=10 {
                let url = format!(
                    "{}/share/sharepage/detail?{}&pwd_id={pwd_enc}&stoken={stk_enc}&pdir_fid={pdir_enc}&_page={page}&_size=100&_fetch_total=1&_sort=file_type:asc,file_name:asc",
                    self.cfg.drive_base, self.qs_base
                );
                let detail_res = self
                    .req(http, reqwest::Method::GET, &url, Some(cookie), None, None, None, API_TIMEOUT)
                    .await?;
                self.check_code(&detail_res, &format!("读取{}分享目录失败", self.cfg.name))?;
                let list = detail_res
                    .data
                    .pointer("/data/list")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                if list.is_empty() {
                    break;
                }
                let list_len = list.len();
                for item in list {
                    if collected.len() >= MAX_SHARE_FILES {
                        break;
                    }
                    let is_dir = item.get("dir").and_then(Value::as_bool).unwrap_or(false);
                    let fid = item.get("fid").and_then(Value::as_str).unwrap_or("").to_string();
                    let file_name = item
                        .get("file_name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if is_dir {
                        if !fid.is_empty() {
                            sub_dirs.push((fid, format!("{parent_path}/{file_name}"), depth + 1));
                        }
                        continue;
                    }
                    collected.push(ShareFileItem {
                        provider: self.cfg.id,
                        share_id: share.share_id.clone(),
                        passcode: share.passcode.clone(),
                        file_id: fid,
                        file_name,
                        file_size: item.get("size").and_then(Value::as_u64).unwrap_or(0),
                        is_dir: false,
                        parent_path: parent_path.clone(),
                        share_fid_token: item
                            .get("share_fid_token")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        subtitles: Vec::new(),
                    });
                }
                let total = detail_res
                    .data
                    .pointer("/metadata/_total")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as usize;
                if list_len < 100 || page * 100 >= total {
                    break;
                }
            }
            // 倒序压栈保持目录遍历顺序与递归一致
            for dir in sub_dirs.into_iter().rev() {
                stack.push(dir);
            }
        }
        Ok(filter_video_and_subtitles(collected))
    }

    /// 按需转存单集（含可选字幕）并获取原画直链与转码流
    pub async fn resolve_play(
        &self,
        http: &HttpClient,
        account: &StoredNetdiskAccount,
        req_info: &NetdiskPlayRequest,
    ) -> Result<(ProviderPlayResolved, Option<String>), NetdiskError> {
        let cookie = account
            .cookie
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| NetdiskError::unauthenticated(format!("请先登录{}", self.cfg.name)))?;
        let folder_id = self
            .ensure_cache_folder(
                http,
                cookie,
                &req_info.cache_dir_name,
                account.cache_folder_id.as_deref(),
            )
            .await?;

        let mut stoken = self
            .fetch_share_token(http, cookie, &req_info.share_id, req_info.passcode.as_deref(), false)
            .await?;

        let mut fid_list = vec![req_info.file_id.clone()];
        let mut token_list = vec![req_info.share_fid_token.clone().unwrap_or_default()];
        if let (Some(sub_id), Some(sub_tok)) = (
            req_info.subtitle_file_id.as_deref(),
            req_info.subtitle_share_fid_token.as_deref(),
        ) {
            fid_list.push(sub_id.to_string());
            token_list.push(sub_tok.to_string());
        }

        let save_url = format!("{}/share/sharepage/save?{}", self.cfg.drive_base, self.qs_base);
        let build_save_body = |cur_stoken: &str, cur_tokens: &[String]| {
            json!({
                "fid_list": fid_list,
                "fid_token_list": cur_tokens,
                "to_pdir_fid": folder_id,
                "pwd_id": req_info.share_id,
                "stoken": cur_stoken,
                "pdir_fid": "0",
                "scene": "link"
            })
        };

        let mut save_res = self
            .req(
                http,
                reqwest::Method::POST,
                &save_url,
                Some(cookie),
                Some(&build_save_body(&stoken, &token_list)),
                None,
                None,
                API_TIMEOUT,
            )
            .await?;

        // 41020 表示 share_fid_token 与旧 stoken 不匹配，强刷后重试一次
        if save_res.data.get("code").and_then(Value::as_i64) == Some(41020) {
            stoken = self
                .fetch_share_token(http, cookie, &req_info.share_id, req_info.passcode.as_deref(), true)
                .await?;
            let fresh_items = self
                .list_share_files(
                    http,
                    account,
                    &ShareRef {
                        provider: self.cfg.id,
                        share_id: req_info.share_id.clone(),
                        passcode: req_info.passcode.clone(),
                        share_url: String::new(),
                        name: None,
                    },
                )
                .await?;
            if let Some(matched) = fresh_items.iter().find(|f| f.file_id == req_info.file_id) {
                if let Some(new_tok) = matched.share_fid_token.as_deref() {
                    let mut fresh_tokens = vec![new_tok.to_string()];
                    if let Some(sub_id) = req_info.subtitle_file_id.as_deref() {
                        let sub_tok = matched
                            .subtitles
                            .iter()
                            .find(|s| s.file_id == sub_id)
                            .and_then(|s| s.share_fid_token.clone())
                            .or_else(|| token_list.get(1).cloned())
                            .unwrap_or_default();
                        fresh_tokens.push(sub_tok);
                    }
                    save_res = self
                        .req(
                            http,
                            reqwest::Method::POST,
                            &save_url,
                            Some(cookie),
                            Some(&build_save_body(&stoken, &fresh_tokens)),
                            None,
                            None,
                            API_TIMEOUT,
                        )
                        .await?;
                }
            }
        }
        self.check_code(&save_res, &format!("{}单集转存失败", self.cfg.name))?;

        let mut saved_fids: Vec<String> = save_res
            .data
            .pointer("/data/save_as/save_as_top_fids")
            .or_else(|| save_res.data.pointer("/data/task_resp/data/save_as/save_as_top_fids"))
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        if saved_fids.is_empty() {
            if let Some(task_id) = save_res.data.pointer("/data/task_id").and_then(Value::as_str) {
                let task_data = self.poll_task(http, cookie, task_id).await?;
                saved_fids = task_data
                    .pointer("/save_as/save_as_top_fids")
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
                    .unwrap_or_default();
            }
        }
        let saved_video_id = saved_fids
            .first()
            .cloned()
            .ok_or_else(|| NetdiskError::other(format!("{}转存成功但未返回文件 ID", self.cfg.name)))?;
        let saved_subtitle_id = saved_fids.get(1).cloned();

        let mut play_headers = HashMap::new();
        play_headers.insert("Cookie".to_string(), cookie.to_string());
        play_headers.insert("Referer".to_string(), self.cfg.referer.to_string());
        play_headers.insert("User-Agent".to_string(), self.cfg.user_agent.to_string());

        let fids_for_dl: Vec<&str> = match saved_subtitle_id.as_deref() {
            Some(sid) => vec![saved_video_id.as_str(), sid],
            None => vec![saved_video_id.as_str()],
        };
        let mut dl_body = json!({ "fids": fids_for_dl });
        let mut dl_url = format!("{}/file/download?{}", self.cfg.drive_base, self.qs_base);

        if self.cfg.id == NetdiskProviderId::Quark {
            let ts = now_ms();
            let tok_body = json!({
                "conversation_id": format!("300000{ts}"),
                "conversation_type": 3,
                "msg_id": format!("{ts}000")
            });
            if let Ok(tok_res) = self
                .req(
                    http,
                    reqwest::Method::POST,
                    "https://drive-social-api.quark.cn/1/clouddrive/chat/conv/file/acquire_dl_token?pr=ucpro&fr=pc&sys=darwin&ve=3.19",
                    Some(cookie),
                    Some(&tok_body),
                    None,
                    None,
                    API_TIMEOUT,
                )
                .await
            {
                if let Some(dl_tok) = tok_res.data.pointer("/data/token").and_then(Value::as_str) {
                    if !dl_tok.is_empty() {
                        if let Some(obj) = dl_body.as_object_mut() {
                            obj.insert("token".to_string(), Value::String(dl_tok.to_string()));
                        }
                    }
                }
            }
        } else if self.cfg.id == NetdiskProviderId::Uc {
            if let Ok(ut_res) = http
                .inner()
                .get("https://pc-api.uc.cn/1/clouddrive/file")
                .timeout(Duration::from_secs(5))
                .header(COOKIE, cookie)
                .header(REFERER, self.cfg.referer)
                .header(USER_AGENT, self.cfg.user_agent)
                .send()
                .await
            {
                if let Ok(raw_ut) = ut_res.text().await {
                    let ut = raw_ut.trim();
                    if !ut.is_empty() && !ut.starts_with('<') && !ut.starts_with('{') {
                        let enc_ut: String = form_urlencoded::byte_serialize(ut.as_bytes()).collect();
                        dl_url = format!(
                            "{}/file/download?pr=UCBrowser&fr=pc&sys=win32&ve=1.8.6&ut={enc_ut}",
                            self.cfg.drive_base
                        );
                    }
                }
            }
        }

        let dl_res = self
            .req(http, reqwest::Method::POST, &dl_url, Some(cookie), Some(&dl_body), None, None, API_TIMEOUT)
            .await?;
        self.check_code(&dl_res, &format!("获取{}原画直链失败", self.cfg.name))?;
        let dl_list = dl_res
            .data
            .get("data")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let original_url = dl_list
            .iter()
            .find(|d| d.get("fid").and_then(Value::as_str) == Some(saved_video_id.as_str()))
            .or_else(|| dl_list.first())
            .and_then(|d| d.get("download_url").and_then(Value::as_str))
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .ok_or_else(|| NetdiskError::other(format!("{}未返回原画下载地址", self.cfg.name)))?;

        let subtitle_url = saved_subtitle_id.as_deref().and_then(|sid| {
            dl_list
                .iter()
                .find(|d| d.get("fid").and_then(Value::as_str) == Some(sid))
                .and_then(|d| d.get("download_url").and_then(Value::as_str))
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });

        let mut transcode_url = None;
        let play_url = format!("{}/file/v2/play?{}", self.cfg.drive_base, self.qs_base);
        let play_body = json!({
            "fid": saved_video_id,
            "resolutions": "normal,low,high,super,2k,4k",
            "supports": "fhd,m3u8"
        });
        if let Ok(play_res) = self
            .req(http, reqwest::Method::POST, &play_url, Some(cookie), Some(&play_body), None, None, API_TIMEOUT)
            .await
        {
            if let Some(arr) = play_res.data.pointer("/data/video_list").and_then(Value::as_array) {
                let rank = ["4k", "2k", "super", "high", "normal", "low"];
                let mut candidates: Vec<(usize, String)> = arr
                    .iter()
                    .filter_map(|item| {
                        let u = item.pointer("/video_info/url").and_then(Value::as_str)?;
                        if u.is_empty() {
                            return None;
                        }
                        let r = item
                            .get("resolution")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        let idx = rank.iter().position(|&k| k == r).unwrap_or(99);
                        Some((idx, u.to_string()))
                    })
                    .collect();
                candidates.sort_by_key(|(idx, _)| *idx);
                transcode_url = candidates.into_iter().next().map(|(_, u)| u);
            }
        }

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

        Ok((
            ProviderPlayResolved {
                url: original_url,
                transcode_url,
                headers: play_headers,
                file_name: req_info.file_name.clone(),
                file_size: req_info.file_size,
                format: detect_media_format(&req_info.file_name),
                provider: self.cfg.id,
                saved_file_id: Some(saved_video_id),
                saved_subtitle_id,
                subtitles,
            },
            Some(folder_id),
        ))
    }

    /// 清理指定文件或整个临时缓存目录中的转存文件
    pub async fn cleanup_cache(
        &self,
        http: &HttpClient,
        account: &StoredNetdiskAccount,
        file_ids: &[String],
        all: bool,
        cache_dir_name: &str,
    ) -> CleanupResult {
        let Some(cookie) = account.cookie.as_deref().filter(|s| !s.is_empty()) else {
            return CleanupResult::default();
        };
        let mut targets: Vec<String> = file_ids.to_vec();
        let mut errors = Vec::new();

        if all {
            match self
                .ensure_cache_folder(http, cookie, cache_dir_name, account.cache_folder_id.as_deref())
                .await
            {
                Ok(fid) => {
                    let enc: String = form_urlencoded::byte_serialize(fid.as_bytes()).collect();
                    let list_url = format!(
                        "{}/file/sort?{}&pdir_fid={enc}&_page=1&_size=200",
                        self.cfg.drive_base, self.qs_base
                    );
                    if let Ok(res) = self
                        .req(http, reqwest::Method::GET, &list_url, Some(cookie), None, None, None, API_TIMEOUT)
                        .await
                    {
                        if let Some(list) = res.data.pointer("/data/list").and_then(Value::as_array) {
                            for item in list {
                                if let Some(id) = item.get("fid").and_then(Value::as_str) {
                                    if !targets.iter().any(|x| x == id) {
                                        targets.push(id.to_string());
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

        let del_url = format!("{}/file/delete?{}", self.cfg.drive_base, self.qs_base);
        let del_body = json!({
            "action_type": 2,
            "filelist": targets,
            "exclude_fids": []
        });
        match self
            .req(http, reqwest::Method::POST, &del_url, Some(cookie), Some(&del_body), None, None, API_TIMEOUT)
            .await
        {
            Ok(res) => match self.check_code(&res, &format!("删除{}缓存失败", self.cfg.name)) {
                Ok(()) => CleanupResult {
                    removed_ids: targets,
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
}
