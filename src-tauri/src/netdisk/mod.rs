//! 四大网盘统一编排层：扫码登录、账号状态、分享列目录、按需转存与防爆盘缓存清理

pub mod alipan;
pub mod baidu;
pub mod common;
pub mod extensions;
pub mod quark_like;
pub mod store;
pub mod types;

use crate::http::HttpClient;
use crate::netdisk::common::{
    align_play_urls, decode_netdisk_uri, encode_netdisk_uri, format_episode_display_name, now_ms,
};
use crate::netdisk::quark_like::{QuarkLikeConfig, QuarkLikeProvider};
use crate::netdisk::store::{
    get_account, get_cache_ledger, read_netdisk_store, record_cache_entry, remove_account,
    remove_cache_entries, save_account, to_public_account_status, update_account_patch,
};
use crate::netdisk::types::{
    CacheLedgerEntry, CleanupResult, InternalQrPoll, InternalQrSession, NetdiskError,
    ProviderPlayResolved, ShareFileItem, ShareRef, StoredNetdiskAccount,
};
use crate::proxy::LocalProxy;
use crate::settings::get_settings;
use crate::store::Store;
use crate::types::{
    Episode, Line, NetdiskAccountStatus, NetdiskPlayResult, NetdiskProviderId, NetdiskShareNotice,
    QrLoginSession, QrPollResult, SubtitleTrack,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Notify};

/// 分享列目录短时缓存有效期（3 分钟）
const SHARE_CACHE_TTL: Duration = Duration::from_secs(3 * 60);
/// 定时防爆盘清理的文件过期阈值（24 小时）
const PERIODIC_TTL_MS: u64 = 24 * 60 * 60 * 1000;
/// 全部受支持及预留扩展网盘的固定展示顺序
const ALL_PROVIDERS: [NetdiskProviderId; 6] = [
    NetdiskProviderId::Quark,
    NetdiskProviderId::Uc,
    NetdiskProviderId::Alipan,
    NetdiskProviderId::Baidu,
    NetdiskProviderId::Tianyi,
    NetdiskProviderId::Pan115,
];

/// 返回网盘中文名称
pub fn provider_name(id: NetdiskProviderId) -> &'static str {
    match id {
        NetdiskProviderId::Quark => "夸克网盘",
        NetdiskProviderId::Uc => "UC 网盘",
        NetdiskProviderId::Alipan => "阿里云盘",
        NetdiskProviderId::Baidu => "百度网盘",
        NetdiskProviderId::Tianyi => "天翼云盘",
        NetdiskProviderId::Pan115 => "115 网盘",
    }
}

/// 判断网盘是否已开放完整读写与播放能力
pub fn provider_supported(id: NetdiskProviderId) -> bool {
    matches!(
        id,
        NetdiskProviderId::Quark
            | NetdiskProviderId::Uc
            | NetdiskProviderId::Alipan
            | NetdiskProviderId::Baidu
    )
}

/// 判断错误文本是否属于网盘容量/空间不足错误
pub fn is_capacity_error(msg: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)capacity\s*limit|quota\s*exhausted|exceed\s*capacity|insufficient\s*storage|space\s*not\s*enough|空间不足|容量不足|超出容量|存储已满")
            .unwrap()
    })
    .is_match(msg)
}

/// 导出的网盘账号配置载荷
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskExportPayload {
    pub format: String,
    pub exported_at: u64,
    pub accounts: HashMap<NetdiskProviderId, NetdiskExportAccount>,
}

/// 导出的单个网盘凭证条目
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskExportAccount {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cookie: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
}

/// 缓存清理统计结果
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetdiskCleanSummary {
    pub removed: usize,
    pub errors: Vec<String>,
}

/// 网盘账号导入结果汇总
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetdiskImportResult {
    pub imported: Vec<String>,
    pub skipped: Vec<String>,
    pub accounts: Vec<NetdiskAccountStatus>,
}

/// 单集播放解析单飞锁条目
struct InflightSlot {
    notify: Arc<Notify>,
    result: Mutex<Option<Result<NetdiskPlayResult, String>>>,
}

/// 挂载在全局 `AppState` 上的网盘服务管理器
#[derive(Clone)]
pub struct NetdiskManager {
    quark: QuarkLikeProvider,
    uc: QuarkLikeProvider,
    qr_sessions: Arc<Mutex<HashMap<String, InternalQrSession>>>,
    share_cache: Arc<Mutex<HashMap<String, (Instant, Vec<ShareFileItem>)>>>,
    play_inflight: Arc<Mutex<HashMap<String, Arc<InflightSlot>>>>,
}

impl Default for NetdiskManager {
    fn default() -> Self {
        Self::new()
    }
}

impl NetdiskManager {
    /// 创建网盘服务管理器实例
    pub fn new() -> Self {
        Self {
            quark: QuarkLikeProvider::new(QuarkLikeConfig::quark()),
            uc: QuarkLikeProvider::new(QuarkLikeConfig::uc()),
            qr_sessions: Arc::new(Mutex::new(HashMap::new())),
            share_cache: Arc::new(Mutex::new(HashMap::new())),
            play_inflight: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// 识别单条 URL 是否匹配任一网盘分享规则
    pub fn match_single_share(&self, url: &str) -> Option<ShareRef> {
        self.quark
            .match_share_url(url)
            .or_else(|| self.uc.match_share_url(url))
            .or_else(|| alipan::match_share_url(url))
            .or_else(|| baidu::match_share_url(url))
            .or_else(|| extensions::match_tianyi_share(url))
            .or_else(|| extensions::match_pan115_share(url))
    }

    /// 批量识别并去重网盘分享链接
    pub fn match_share_urls(&self, urls: &[String]) -> Vec<ShareRef> {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for raw in urls {
            if let Some(share) = self.match_single_share(raw) {
                let key = format!("{}:{}", share.provider.as_str(), share.share_id);
                if seen.insert(key) {
                    out.push(share);
                }
            }
        }
        out
    }

    /// 将 CMS/T4 的 `vod_play_from` 与 `vod_play_url` 对位识别为带线路名的分享列表
    pub fn shares_from_play_urls(&self, from: &str, url: &str) -> Vec<ShareRef> {
        let groups = align_play_urls(from, url);
        let mut seen = HashSet::new();
        let mut refs = Vec::new();
        for (name, urls) in groups {
            for mut share in self.match_share_urls(&urls) {
                let key = format!("{}:{}", share.provider.as_str(), share.share_id);
                if seen.insert(key) {
                    if !name.is_empty() {
                        share.name = Some(name.clone());
                    }
                    refs.push(share);
                }
            }
        }
        if !refs.is_empty() {
            return refs;
        }
        static URL_RE: OnceLock<Regex> = OnceLock::new();
        let flat: Vec<String> = URL_RE
            .get_or_init(|| Regex::new(r"https?://[^\s#$]+").unwrap())
            .find_iter(url)
            .map(|m| m.as_str().to_string())
            .collect();
        self.match_share_urls(&flat)
    }

    /// 清理已过期的扫码会话
    async fn purge_expired_qr(&self) {
        let now = now_ms();
        let mut map = self.qr_sessions.lock().await;
        map.retain(|_, s| s.public.expires_at > now);
    }

    /// 发起指定网盘的扫码登录并返回公开二维码信息
    pub async fn start_qr_login(
        &self,
        http: &HttpClient,
        provider: NetdiskProviderId,
    ) -> Result<QrLoginSession, String> {
        self.purge_expired_qr().await;
        if !provider_supported(provider) {
            return Err(format!("网盘「{}」暂未开放扫码登录", provider.as_str()));
        }
        let session = match provider {
            NetdiskProviderId::Quark => self.quark.start_qr_login(http).await,
            NetdiskProviderId::Uc => self.uc.start_qr_login(http).await,
            NetdiskProviderId::Alipan => alipan::start_qr_login(http).await,
            NetdiskProviderId::Baidu => baidu::start_qr_login(http).await,
            _ => return Err(format!("网盘「{}」暂未开放扫码登录", provider.as_str())),
        }
        .map_err(|e| e.message)?;
        let public = session.public.clone();
        self.qr_sessions
            .lock()
            .await
            .insert(public.session_id.clone(), session);
        Ok(public)
    }

    /// 轮询指定扫码会话状态，确认后自动保存脱敏状态并返回
    pub async fn poll_qr_login(
        &self,
        store: &Store,
        http: &HttpClient,
        session_id: &str,
    ) -> QrPollResult {
        let mut session = {
            let mut map = self.qr_sessions.lock().await;
            match map.remove(session_id) {
                Some(s) => s,
                None => {
                    return QrPollResult {
                        status: "expired".to_string(),
                        message: Some("扫码会话不存在或已过期".to_string()),
                        account: None,
                    }
                }
            }
        };

        let poll_res: Result<InternalQrPoll, NetdiskError> = match session.public.provider {
            NetdiskProviderId::Quark => self.quark.poll_qr_login(http, &mut session).await,
            NetdiskProviderId::Uc => self.uc.poll_qr_login(http, &mut session).await,
            NetdiskProviderId::Alipan => alipan::poll_qr_login(http, &mut session).await,
            NetdiskProviderId::Baidu => baidu::poll_qr_login(http, &mut session).await,
            _ => Err(NetdiskError::other("不支持的网盘类型")),
        };

        match poll_res {
            Ok(p) if p.status == "confirmed" => {
                if let Some(acc) = p.account {
                    let _ = save_account(store, acc).await;
                }
                let list = self.list_accounts(store);
                QrPollResult {
                    status: "confirmed".to_string(),
                    message: p.message.or_else(|| Some("登录成功".to_string())),
                    account: list.into_iter().find(|a| a.provider == session.public.provider),
                }
            }
            Ok(p) if p.status == "expired" || p.status == "error" => QrPollResult {
                status: p.status,
                message: p.message,
                account: None,
            },
            Ok(p) => {
                self.qr_sessions
                    .lock()
                    .await
                    .insert(session_id.to_string(), session);
                QrPollResult {
                    status: p.status,
                    message: p.message,
                    account: None,
                }
            }
            Err(e) => QrPollResult {
                status: "error".to_string(),
                message: Some(e.message),
                account: None,
            },
        }
    }

    /// 取消指定扫码登录会话
    pub async fn cancel_qr_login(&self, session_id: &str) {
        self.qr_sessions.lock().await.remove(session_id);
    }

    /// 使用手动填写的 Cookie / Refresh Token 登录并落盘
    pub async fn set_manual_credential(
        &self,
        store: &Store,
        http: &HttpClient,
        provider: NetdiskProviderId,
        credential: &str,
    ) -> Result<NetdiskAccountStatus, String> {
        if !provider_supported(provider) {
            return Err(format!("网盘「{}」暂不支持配置", provider.as_str()));
        }
        let acc = match provider {
            NetdiskProviderId::Quark => self.quark.login_with_manual(http, credential).await,
            NetdiskProviderId::Uc => self.uc.login_with_manual(http, credential).await,
            NetdiskProviderId::Alipan => alipan::login_with_manual(http, credential).await,
            NetdiskProviderId::Baidu => baidu::login_with_manual(http, credential).await,
            _ => return Err(format!("网盘「{}」暂不支持配置", provider.as_str())),
        }
        .map_err(|e| e.message)?;
        save_account(store, acc).await?;
        self.list_accounts(store)
            .into_iter()
            .find(|a| a.provider == provider)
            .ok_or_else(|| "读取保存后的账号状态失败".to_string())
    }

    /// 返回全部网盘的对外脱敏账号状态列表
    pub fn list_accounts(&self, store: &Store) -> Vec<NetdiskAccountStatus> {
        let data = read_netdisk_store(store);
        let settings = get_settings(store);
        let dir_name = if settings.netdisk.cache_dir_name.is_empty() {
            "TVBoxDesktop_Cache"
        } else {
            &settings.netdisk.cache_dir_name
        };
        ALL_PROVIDERS
            .iter()
            .map(|&id| {
                let acc = data.accounts.get(&id);
                let count = data.cache_files.iter().filter(|f| f.provider == id).count();
                to_public_account_status(id, provider_name(id), provider_supported(id), acc, count, dir_name, None)
            })
            .collect()
    }

    /// 校验单个或全部已登录网盘账号状态
    pub async fn check_accounts(
        &self,
        store: &Store,
        http: &HttpClient,
        target: Option<NetdiskProviderId>,
    ) -> Vec<NetdiskAccountStatus> {
        let data = read_netdisk_store(store);
        let mut errors: HashMap<NetdiskProviderId, String> = HashMap::new();
        for &id in &ALL_PROVIDERS {
            if let Some(t) = target {
                if id != t {
                    continue;
                }
            }
            if !provider_supported(id) {
                continue;
            }
            let Some(acc) = data.accounts.get(&id) else {
                continue;
            };
            let has_cred = acc.cookie.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                || acc.refresh_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
            if !has_cred {
                continue;
            }
            let res = match id {
                NetdiskProviderId::Quark => self.quark.check_status(http, acc).await,
                NetdiskProviderId::Uc => self.uc.check_status(http, acc).await,
                NetdiskProviderId::Alipan => alipan::check_status(http, acc).await,
                NetdiskProviderId::Baidu => baidu::check_status(http, acc).await,
                _ => continue,
            };
            match res {
                Ok(updated) => {
                    let latest = get_account(store, id);
                    let unchanged = latest
                        .as_ref()
                        .map(|l| l.cookie == acc.cookie && l.refresh_token == acc.refresh_token)
                        .unwrap_or(false);
                    if unchanged {
                        let _ = save_account(store, updated).await;
                    }
                }
                Err(err) => {
                    if err.is_auth_failure() {
                        let latest = get_account(store, id);
                        let unchanged = latest
                            .as_ref()
                            .map(|l| l.cookie == acc.cookie && l.refresh_token == acc.refresh_token)
                            .unwrap_or(false);
                        if unchanged {
                            let _ = update_account_patch(store, id, |cur| {
                                cur.expired = Some(true);
                                cur.checked_at = Some(now_ms());
                            })
                            .await;
                        }
                    }
                    errors.insert(id, err.message);
                }
            }
        }
        self.list_accounts(store)
            .into_iter()
            .map(|mut st| {
                if let Some(err) = errors.remove(&st.provider) {
                    st.error = Some(err);
                }
                st
            })
            .collect()
    }

    /// 注销指定网盘账号并清除其本地缓存账本
    pub async fn logout(
        &self,
        store: &Store,
        provider: NetdiskProviderId,
    ) -> Result<Vec<NetdiskAccountStatus>, String> {
        remove_account(store, provider).await?;
        Ok(self.list_accounts(store))
    }

    /// 并发列出多条网盘分享内的视频文件并转为详情页播放线路与提示
    pub async fn resolve_shares_to_lines(
        &self,
        store: &Store,
        http: &HttpClient,
        shares: &[ShareRef],
    ) -> (Vec<Line>, Vec<NetdiskShareNotice>) {
        if shares.is_empty() {
            return (Vec::new(), Vec::new());
        }
        let data = read_netdisk_store(store);
        let mut tasks = Vec::with_capacity(shares.len());

        for share in shares.iter().cloned() {
            let mgr = self.clone();
            let client = http.clone();
            let st = store.clone();
            let acc_opt = data.accounts.get(&share.provider).cloned();
            tasks.push(tokio::spawn(async move {
                let p_name = provider_name(share.provider);
                if !provider_supported(share.provider) {
                    return (
                        None,
                        Some(NetdiskShareNotice {
                            provider: share.provider,
                            share_url: share.share_url,
                            reason: "unsupported".to_string(),
                            message: format!("{p_name}暂未适配（已预留扩展接口）"),
                        }),
                    );
                }
                let Some(acc) = acc_opt.filter(|a| {
                    a.cookie.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                        || a.refresh_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                }) else {
                    return (
                        None,
                        Some(NetdiskShareNotice {
                            provider: share.provider,
                            share_url: share.share_url,
                            reason: "unauthenticated".to_string(),
                            message: format!("检测到{p_name}资源，登录后即可加载 4K 剧集列表"),
                        }),
                    );
                };
                if acc.expired == Some(true) {
                    return (
                        None,
                        Some(NetdiskShareNotice {
                            provider: share.provider,
                            share_url: share.share_url,
                            reason: "expired".to_string(),
                            message: format!("{p_name}登录已过期，请重新扫码登录"),
                        }),
                    );
                }

                let cache_key = format!(
                    "{}:{}:{}",
                    share.provider.as_str(),
                    share.share_id,
                    share.passcode.as_deref().unwrap_or("")
                );
                {
                    let guard = mgr.share_cache.lock().await;
                    if let Some((at, items)) = guard.get(&cache_key) {
                        if at.elapsed() < SHARE_CACHE_TTL {
                            return (Some((share, items.clone())), None);
                        }
                    }
                }

                let res = match share.provider {
                    NetdiskProviderId::Quark => mgr.quark.list_share_files(&client, &acc, &share).await,
                    NetdiskProviderId::Uc => mgr.uc.list_share_files(&client, &acc, &share).await,
                    NetdiskProviderId::Alipan => alipan::list_share_files(&client, &acc, &share).await,
                    NetdiskProviderId::Baidu => baidu::list_share_files(&client, &acc, &share).await,
                    _ => Err(NetdiskError::other("不支持的网盘类型")),
                };
                match res {
                    Ok(files) => {
                        mgr.share_cache
                            .lock()
                            .await
                            .insert(cache_key, (Instant::now(), files.clone()));
                        (Some((share, files)), None)
                    }
                    Err(e) => {
                        if e.is_auth_failure() {
                            let _ = update_account_patch(&st, share.provider, |cur| {
                                cur.expired = Some(true);
                                cur.checked_at = Some(now_ms());
                            })
                            .await;
                            (
                                None,
                                Some(NetdiskShareNotice {
                                    provider: share.provider,
                                    share_url: share.share_url,
                                    reason: "expired".to_string(),
                                    message: format!("{p_name}登录已过期，请重新扫码登录"),
                                }),
                            )
                        } else {
                            (
                                None,
                                Some(NetdiskShareNotice {
                                    provider: share.provider,
                                    share_url: share.share_url,
                                    reason: "error".to_string(),
                                    message: format!("{p_name}分享解析失败：{}", e.message),
                                }),
                            )
                        }
                    }
                }
            }));
        }

        let mut lines = Vec::new();
        let mut notices = Vec::new();
        let mut seen_name: HashMap<String, usize> = HashMap::new();

        for task in tasks {
            let Ok((line_opt, notice_opt)) = task.await else {
                continue;
            };
            if let Some(n) = notice_opt {
                notices.push(n);
            }
            if let Some((share, files)) = line_opt {
                if files.is_empty() {
                    continue;
                }
                let base_name = share
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        let short = provider_name(share.provider).replace("网盘", "");
                        format!("{}原画", short.trim())
                    });
                let count = seen_name.entry(base_name.clone()).or_insert(0);
                *count += 1;
                let line_name = if *count == 1 {
                    base_name
                } else {
                    format!("{base_name} #{count}")
                };
                let episodes: Vec<Episode> = files
                    .iter()
                    .enumerate()
                    .map(|(idx, item)| Episode {
                        name: format_episode_display_name(&item.file_name, item.file_size),
                        url: encode_netdisk_uri(item),
                        index: idx,
                        size: if item.file_size > 0 { Some(item.file_size) } else { None },
                        provider: Some(item.provider),
                    })
                    .collect();
                lines.push(Line {
                    name: line_name,
                    episodes,
                });
            }
        }
        (lines, notices)
    }

    /// 将内部带请求头的网盘播放结果注册到本地代理并转为对外脱敏结果
    async fn wrap_play_result(
        proxy: &LocalProxy,
        resolved: ProviderPlayResolved,
    ) -> Result<NetdiskPlayResult, String> {
        let concurrency = match resolved.provider {
            NetdiskProviderId::Baidu => 4,
            _ => 6,
        };
        let proxied_url = proxy
            .register_stream_with_options(
                resolved.url,
                resolved.headers.clone(),
                Some(resolved.file_name.clone()),
                None,
                true,
                concurrency,
            )
            .await?;
        let proxied_transcode = match resolved.transcode_url {
            Some(ref tu) if tu.starts_with("http://127.0.0.1:") => Some(tu.clone()),
            Some(tu) => {
                let lower = tu.to_ascii_lowercase();
                let clean_path = lower.split('?').next().unwrap_or("");
                let looks_single_file = clean_path.ends_with(".mp4")
                    || clean_path.ends_with(".mkv")
                    || clean_path.ends_with(".webm")
                    || clean_path.ends_with(".flv");
                if looks_single_file {
                    proxy
                        .register_stream_with_options(
                            tu,
                            resolved.headers.clone(),
                            Some(format!("transcode_{}", resolved.file_name)),
                            None,
                            true,
                            concurrency,
                        )
                        .await
                        .ok()
                } else {
                    proxy.register_hls(tu, resolved.headers.clone(), None).await.ok()
                }
            }
            None => None,
        };
        let mut subtitles = Vec::new();
        for sub in resolved.subtitles {
            if let Ok(sub_proxy) = proxy
                .register_stream(
                    sub.track.url,
                    sub.headers,
                    Some(sub.track.name.clone()),
                    None,
                )
                .await
            {
                subtitles.push(SubtitleTrack {
                    name: sub.track.name,
                    url: sub_proxy,
                    format: sub.track.format,
                });
            }
        }
        Ok(NetdiskPlayResult {
            url: proxied_url,
            transcode_url: proxied_transcode,
            file_name: resolved.file_name,
            file_size: resolved.file_size,
            format: resolved.format,
            provider: resolved.provider,
            subtitles: if subtitles.is_empty() {
                None
            } else {
                Some(subtitles)
            },
        })
    }

    /// 执行一次单集转存、账本登记、超额 FIFO 触发及本地代理注册
    async fn run_resolve_once(
        &self,
        store: &Store,
        http: &HttpClient,
        proxy: &LocalProxy,
        account: &StoredNetdiskAccount,
        req: &crate::netdisk::types::NetdiskPlayRequest,
        max_cache_files: u32,
    ) -> Result<NetdiskPlayResult, NetdiskError> {
        let resolved = match req.provider {
            NetdiskProviderId::Quark => {
                let (r, fid) = self.quark.resolve_play(http, account, req).await?;
                if let Some(folder_id) = fid {
                    let _ = update_account_patch(store, req.provider, |cur| {
                        cur.cache_folder_id = Some(folder_id);
                        cur.cache_folder_name = Some(req.cache_dir_name.clone());
                    })
                    .await;
                }
                r
            }
            NetdiskProviderId::Uc => {
                let (r, fid) = self.uc.resolve_play(http, account, req).await?;
                if let Some(folder_id) = fid {
                    let _ = update_account_patch(store, req.provider, |cur| {
                        cur.cache_folder_id = Some(folder_id);
                        cur.cache_folder_name = Some(req.cache_dir_name.clone());
                    })
                    .await;
                }
                r
            }
            NetdiskProviderId::Alipan => {
                let (r, updated) = alipan::resolve_play(http, account, req).await?;
                let _ = update_account_patch(store, req.provider, |cur| {
                    cur.access_token = updated.access_token;
                    cur.refresh_token = updated.refresh_token;
                    cur.expires_at = updated.expires_at;
                    cur.drive_id = updated.drive_id;
                    cur.cache_folder_id = updated.cache_folder_id;
                    cur.cache_folder_name = updated.cache_folder_name;
                })
                .await;
                r
            }
            NetdiskProviderId::Baidu => {
                let (r, new_cookie, clean_dir) = baidu::resolve_play(http, proxy, account, req).await?;
                let _ = update_account_patch(store, req.provider, |cur| {
                    cur.cookie = Some(new_cookie);
                    cur.cache_folder_name = Some(clean_dir);
                })
                .await;
                r
            }
            _ => return Err(NetdiskError::other(format!("暂不支持 {} 网盘播放", req.provider.as_str()))),
        };

        if let Some(saved_id) = resolved.saved_file_id.clone() {
            let entry = CacheLedgerEntry {
                provider: req.provider,
                file_id: saved_id,
                file_name: resolved.file_name.clone(),
                source_key: format!("{}/{}", req.share_id, req.file_id),
                saved_at: now_ms(),
                extra_file_ids: resolved.saved_subtitle_id.clone().map(|s| vec![s]),
            };
            let _ = record_cache_entry(store, entry).await;
            let mgr = self.clone();
            let st = store.clone();
            let cl = http.clone();
            let pid = req.provider;
            let dir = req.cache_dir_name.clone();
            tokio::spawn(async move {
                mgr.enforce_cache_limit(&st, &cl, pid, max_cache_files, &dir).await;
            });
        }

        Self::wrap_play_result(proxy, resolved)
            .await
            .map_err(NetdiskError::other)
    }

    /// 解析 `netdisk://` 播放 URI（带单飞锁与空间不足自动清缓存重试）
    pub async fn resolve_netdisk_play(
        &self,
        store: &Store,
        http: &HttpClient,
        proxy: &LocalProxy,
        uri: &str,
    ) -> Result<NetdiskPlayResult, String> {
        let mut parsed = decode_netdisk_uri(uri).ok_or_else(|| "无效的网盘播放地址".to_string())?;

        // 单飞锁：并发点击同一集时共享同一次转存任务
        let (slot, is_owner) = {
            let mut map = self.play_inflight.lock().await;
            if let Some(existing) = map.get(uri) {
                (existing.clone(), false)
            } else {
                let s = Arc::new(InflightSlot {
                    notify: Arc::new(Notify::new()),
                    result: Mutex::new(None),
                });
                map.insert(uri.to_string(), s.clone());
                (s, true)
            }
        };

        if !is_owner {
            slot.notify.notified().await;
            if let Some(res) = slot.result.lock().await.clone() {
                return res;
            }
            return Err("网盘转存任务已取消".to_string());
        }

        let outcome = async {
            if !provider_supported(parsed.provider) {
                return Err(format!("暂不支持 {} 网盘播放", parsed.provider.as_str()));
            }
            let p_name = provider_name(parsed.provider);
            let account = get_account(store, parsed.provider)
                .filter(|a| {
                    a.cookie.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                        || a.refresh_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                })
                .ok_or_else(|| format!("请先前往「网盘账号」登录{p_name}"))?;
            if account.expired == Some(true) {
                return Err(format!("{p_name}登录已过期，请重新扫码"));
            }
            let settings = get_settings(store);
            parsed.cache_dir_name = if settings.netdisk.cache_dir_name.is_empty() {
                "TVBoxDesktop_Cache".to_string()
            } else {
                settings.netdisk.cache_dir_name
            };
            let max_files = settings.netdisk.max_cache_files;

            match self
                .run_resolve_once(store, http, proxy, &account, &parsed, max_files)
                .await
            {
                Ok(res) => Ok(res),
                Err(err) => {
                    if err.is_auth_failure() {
                        let _ = update_account_patch(store, parsed.provider, |cur| {
                            cur.expired = Some(true);
                            cur.checked_at = Some(now_ms());
                        })
                        .await;
                        return Err(err.message);
                    }
                    if is_capacity_error(&err.message) {
                        let cleaned = self
                            .clean_cache(store, http, Some(parsed.provider))
                            .await;
                        if cleaned.removed > 0 {
                            match self
                                .run_resolve_once(store, http, proxy, &account, &parsed, max_files)
                                .await
                            {
                                Ok(res) => return Ok(res),
                                Err(retry_err) if !is_capacity_error(&retry_err.message) => {
                                    return Err(retry_err.message);
                                }
                                Err(_) => {}
                            }
                        }
                        let tip = if cleaned.removed > 0 {
                            "（已自动清空临时缓存仍无法转存，当前单集可能超过剩余容量）"
                        } else {
                            "（临时缓存为空，请先释放网盘空间）"
                        };
                        return Err(format!("{p_name}可用空间不足{tip}，请清理网盘或切换其它线路"));
                    }
                    Err(err.message)
                }
            }
        }
        .await;

        *slot.result.lock().await = Some(outcome.clone());
        self.play_inflight.lock().await.remove(uri);
        slot.notify.notify_waiters();
        outcome
    }

    /// 按 FIFO 规则执行单个网盘缓存数量上限控制
    async fn enforce_cache_limit(
        &self,
        store: &Store,
        http: &HttpClient,
        provider: NetdiskProviderId,
        max_files: u32,
        cache_dir_name: &str,
    ) {
        let limit = max_files.max(1) as usize;
        let mut ledger = get_cache_ledger(store, Some(provider));
        if ledger.len() <= limit {
            return;
        }
        ledger.sort_by_key(|e| e.saved_at);
        let victim_count = ledger.len() - limit;
        let victims = &ledger[..victim_count];
        let mut file_ids = Vec::new();
        let mut ledger_ids = Vec::new();
        for v in victims {
            ledger_ids.push(v.file_id.clone());
            file_ids.push(v.file_id.clone());
            if let Some(extra) = &v.extra_file_ids {
                file_ids.extend(extra.clone());
            }
        }
        let Some(account) = get_account(store, provider) else {
            return;
        };
        let res = self
            .cleanup_provider(http, provider, &account, &file_ids, false, cache_dir_name)
            .await;
        if !res.removed_ids.is_empty() {
            let _ = remove_cache_entries(store, provider, &ledger_ids).await;
        }
    }

    /// 调用对应网盘驱动执行文件清理
    async fn cleanup_provider(
        &self,
        http: &HttpClient,
        provider: NetdiskProviderId,
        account: &StoredNetdiskAccount,
        file_ids: &[String],
        all: bool,
        cache_dir_name: &str,
    ) -> CleanupResult {
        match provider {
            NetdiskProviderId::Quark => {
                self.quark
                    .cleanup_cache(http, account, file_ids, all, cache_dir_name)
                    .await
            }
            NetdiskProviderId::Uc => {
                self.uc
                    .cleanup_cache(http, account, file_ids, all, cache_dir_name)
                    .await
            }
            NetdiskProviderId::Alipan => {
                alipan::cleanup_cache(http, account, file_ids, all, cache_dir_name).await
            }
            NetdiskProviderId::Baidu => {
                baidu::cleanup_cache(http, account, file_ids, all, cache_dir_name).await
            }
            _ => CleanupResult::default(),
        }
    }

    /// 清理指定或全部网盘的临时转存缓存
    pub async fn clean_cache(
        &self,
        store: &Store,
        http: &HttpClient,
        target: Option<NetdiskProviderId>,
    ) -> NetdiskCleanSummary {
        let data = read_netdisk_store(store);
        let settings = get_settings(store);
        let cache_dir_name = if settings.netdisk.cache_dir_name.is_empty() {
            "TVBoxDesktop_Cache"
        } else {
            &settings.netdisk.cache_dir_name
        };

        let mut removed = 0usize;
        let mut errors = Vec::new();
        for &id in &ALL_PROVIDERS {
            if let Some(t) = target {
                if id != t {
                    continue;
                }
            }
            if !provider_supported(id) {
                continue;
            }
            let Some(acc) = data.accounts.get(&id) else {
                continue;
            };
            let has_cred = acc.cookie.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                || acc.refresh_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
            if !has_cred {
                continue;
            }
            let mut file_ids = Vec::new();
            let mut ledger_ids = Vec::new();
            for entry in data.cache_files.iter().filter(|f| f.provider == id) {
                ledger_ids.push(entry.file_id.clone());
                file_ids.push(entry.file_id.clone());
                if let Some(extra) = &entry.extra_file_ids {
                    file_ids.extend(extra.clone());
                }
            }
            let res = self
                .cleanup_provider(http, id, acc, &file_ids, true, cache_dir_name)
                .await;
            removed += res.removed_ids.len();
            let had_err = !res.errors.is_empty();
            errors.extend(res.errors);
            if !had_err || !res.removed_ids.is_empty() {
                let _ = remove_cache_entries(store, id, &ledger_ids).await;
            }
        }
        NetdiskCleanSummary { removed, errors }
    }

    /// 退出前按设置开关自动清理全部网盘临时缓存
    pub async fn cleanup_all_on_quit(&self, store: &Store, http: &HttpClient) {
        if !get_settings(store).netdisk.clean_on_quit {
            return;
        }
        let _ = self.clean_cache(store, http, None).await;
    }

    /// 启动每 30 分钟一次的定时防爆盘清理（清理超过 24 小时的缓存记录）
    pub fn spawn_periodic_cleanup(&self, store: Store, http: HttpClient) {
        let mgr = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(30 * 60));
            interval.tick().await;
            loop {
                interval.tick().await;
                let data = read_netdisk_store(&store);
                let settings = get_settings(&store);
                let cache_dir_name = if settings.netdisk.cache_dir_name.is_empty() {
                    "TVBoxDesktop_Cache"
                } else {
                    &settings.netdisk.cache_dir_name
                };
                let cutoff = now_ms().saturating_sub(PERIODIC_TTL_MS);
                for &id in &ALL_PROVIDERS {
                    if !provider_supported(id) {
                        continue;
                    }
                    let Some(acc) = data.accounts.get(&id) else {
                        continue;
                    };
                    let expired: Vec<&CacheLedgerEntry> = data
                        .cache_files
                        .iter()
                        .filter(|f| f.provider == id && f.saved_at < cutoff)
                        .collect();
                    if expired.is_empty() {
                        continue;
                    }
                    let mut ids = Vec::new();
                    let mut ledger_ids = Vec::new();
                    for e in expired {
                        ledger_ids.push(e.file_id.clone());
                        ids.push(e.file_id.clone());
                        if let Some(extra) = &e.extra_file_ids {
                            ids.extend(extra.clone());
                        }
                    }
                    let res = mgr
                        .cleanup_provider(&http, id, acc, &ids, false, cache_dir_name)
                        .await;
                    if !res.removed_ids.is_empty() {
                        let _ = remove_cache_entries(&store, id, &ledger_ids).await;
                    }
                }
            }
        });
    }

    /// 读取指定网盘供用户显式复制的凭证内容与标签（不在日志中输出）
    pub fn get_credential_for_copy(
        &self,
        store: &Store,
        provider: NetdiskProviderId,
    ) -> Result<(String, String), String> {
        let name = provider_name(provider);
        let acc = get_account(store, provider)
            .ok_or_else(|| format!("{name}尚未登录或未配置凭证"))?;
        if provider == NetdiskProviderId::Alipan {
            if let Some(rt) = acc.refresh_token.as_deref().filter(|s| !s.is_empty()) {
                return Ok((rt.to_string(), format!("{name} Refresh Token")));
            }
        }
        if let Some(c) = acc.cookie.filter(|s| !s.is_empty()) {
            return Ok((c, format!("{name} Cookie")));
        }
        if let Some(rt) = acc.refresh_token.filter(|s| !s.is_empty()) {
            return Ok((rt, format!("{name} Refresh Token")));
        }
        Err(format!("{name}当前没有可复制的凭证"))
    }

    /// 构建网盘凭证导出 JSON 载荷
    pub fn build_export_data(&self, store: &Store) -> (NetdiskExportPayload, usize) {
        let data = read_netdisk_store(store);
        let mut accounts = HashMap::new();
        for &id in &ALL_PROVIDERS {
            if !provider_supported(id) {
                continue;
            }
            let Some(acc) = data.accounts.get(&id) else {
                continue;
            };
            let has_cookie = acc.cookie.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
            let has_rt = acc.refresh_token.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
            if !has_cookie && !has_rt {
                continue;
            }
            accounts.insert(
                id,
                NetdiskExportAccount {
                    cookie: acc.cookie.clone().filter(|s| !s.is_empty()),
                    refresh_token: acc.refresh_token.clone().filter(|s| !s.is_empty()),
                    nickname: acc.nickname.clone(),
                },
            );
        }
        let count = accounts.len();
        (
            NetdiskExportPayload {
                format: "tvbox-desktop-netdisk/1".to_string(),
                exported_at: now_ms(),
                accounts,
            },
            count,
        )
    }

    /// 从导出的 JSON 对象批量导入网盘凭证并尽力校验在线状态
    pub async fn import_data(
        &self,
        store: &Store,
        http: &HttpClient,
        raw: &Value,
    ) -> Result<NetdiskImportResult, String> {
        let accounts_obj = raw
            .get("accounts")
            .and_then(Value::as_object)
            .ok_or_else(|| "配置文件缺少 accounts 字段".to_string())?;
        let mut imported = Vec::new();
        let mut skipped = Vec::new();
        let mut imported_ids = Vec::new();

        for (key, val) in accounts_obj {
            let Some(provider_id) = NetdiskProviderId::from_id(key) else {
                skipped.push(key.clone());
                continue;
            };
            if !provider_supported(provider_id) {
                skipped.push(key.clone());
                continue;
            }
            let Some(obj) = val.as_object() else {
                skipped.push(key.clone());
                continue;
            };
            let cookie = obj
                .get("cookie")
                .and_then(Value::as_str)
                .map(|s| s.replace(['\r', '\n'], "").trim().to_string())
                .filter(|s| !s.is_empty());
            let refresh_token = obj
                .get("refreshToken")
                .and_then(Value::as_str)
                .map(|s| s.chars().filter(|c| !c.is_whitespace()).collect::<String>())
                .filter(|s| !s.is_empty());
            let nickname = obj
                .get("nickname")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());

            if cookie.is_none() && refresh_token.is_none() {
                skipped.push(provider_name(provider_id).to_string());
                continue;
            }
            save_account(
                store,
                StoredNetdiskAccount {
                    provider: provider_id,
                    cookie,
                    refresh_token,
                    access_token: None,
                    expires_at: None,
                    drive_id: None,
                    nickname,
                    vip_type: None,
                    used_bytes: None,
                    total_bytes: None,
                    cache_folder_id: None,
                    cache_folder_name: None,
                    expired: Some(false),
                    checked_at: Some(now_ms()),
                },
            )
            .await?;
            imported.push(provider_name(provider_id).to_string());
            imported_ids.push(provider_id);
        }

        let mut accounts = self.list_accounts(store);
        for id in imported_ids {
            accounts = self.check_accounts(store, http, Some(id)).await;
        }
        Ok(NetdiskImportResult {
            imported,
            skipped,
            accounts,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::netdisk::common::{filter_video_and_subtitles, merge_cookie_string};
    use crate::netdisk::store::mask_secret;

    #[test]
    fn matches_all_netdisk_share_urls_and_aligns_play_from() {
        let mgr = NetdiskManager::new();
        let shares = mgr.shares_from_play_urls(
            "夸克原画$$$百度备线",
            "https://pan.quark.cn/s/abc123?pwd=9999$$$https://pan.baidu.com/s/1xyz789?pwd=abcd",
        );
        assert_eq!(shares.len(), 2);
        assert_eq!(shares[0].provider, NetdiskProviderId::Quark);
        assert_eq!(shares[0].name.as_deref(), Some("夸克原画"));
        assert_eq!(shares[0].passcode.as_deref(), Some("9999"));
        assert_eq!(shares[1].provider, NetdiskProviderId::Baidu);
        assert_eq!(shares[1].share_id, "xyz789");
        assert_eq!(shares[1].passcode.as_deref(), Some("abcd"));
        assert!(mgr.match_single_share("https://cloud.189.cn/t/demo").is_some());
        assert!(mgr.match_single_share("https://115cdn.com/s/demo115").is_some());
    }

    #[test]
    fn round_trips_netdisk_uri_filters_ads_and_masks_secrets() {
        let items = vec![
            ShareFileItem {
                provider: NetdiskProviderId::Quark,
                share_id: "sid1".into(),
                passcode: Some("1234".into()),
                file_id: "v1".into(),
                file_name: "Show.S01E02.2160p.mkv".into(),
                file_size: 2_000_000_000,
                is_dir: false,
                parent_path: "/".into(),
                share_fid_token: Some("ftok1".into()),
                subtitles: Vec::new(),
            },
            ShareFileItem {
                provider: NetdiskProviderId::Quark,
                share_id: "sid1".into(),
                passcode: Some("1234".into()),
                file_id: "s1".into(),
                file_name: "Show.S01E02.2160p.ass".into(),
                file_size: 50_000,
                is_dir: false,
                parent_path: "/".into(),
                share_fid_token: Some("stok1".into()),
                subtitles: Vec::new(),
            },
            ShareFileItem {
                provider: NetdiskProviderId::Quark,
                share_id: "sid1".into(),
                passcode: Some("1234".into()),
                file_id: "ad1".into(),
                file_name: "公众号防失联广告.mp4".into(),
                file_size: 500_000,
                is_dir: false,
                parent_path: "/".into(),
                share_fid_token: None,
                subtitles: Vec::new(),
            },
        ];
        let videos = filter_video_and_subtitles(items);
        assert_eq!(videos.len(), 1);
        assert_eq!(videos[0].subtitles.len(), 1);

        let uri = encode_netdisk_uri(&videos[0]);
        let decoded = decode_netdisk_uri(&uri).unwrap();
        assert_eq!(decoded.provider, NetdiskProviderId::Quark);
        assert_eq!(decoded.file_id, "v1");
        assert_eq!(decoded.subtitle_file_id.as_deref(), Some("s1"));
        assert_eq!(decoded.passcode.as_deref(), Some("1234"));

        let merged = merge_cookie_string(
            "a=1; b=2",
            &[
                "b=3; Path=/".to_string(),
                "a=; Max-Age=0".to_string(),
                "c=4; Path=/".to_string(),
            ],
        );
        assert_eq!(merged, "b=3; c=4");

        assert_eq!(mask_secret(Some("BDUSS=secret_token_9999")).as_deref(), Some("已配置（...9999）"));
        assert!(!mask_secret(Some("BDUSS=secret_token_9999")).unwrap().contains("secret_token"));
    }

    #[test]
    fn parses_baidu_safe_json_and_qr_placeholder() {
        let raw = r#"cb({'errno':0,"fs_id":1234567890123456789});"#;
        let val = baidu::parse_safe_json(raw).unwrap();
        assert_eq!(val["errno"], 0);
        assert_eq!(val["fs_id"], "1234567890123456789");

        assert!(common::render_qr_data_url("https://example.com/login").is_empty());
    }
}
