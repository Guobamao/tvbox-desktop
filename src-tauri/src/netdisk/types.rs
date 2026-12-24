//! 网盘模块内部数据结构与错误分类定义

use crate::types::{NetdiskProviderId, QrLoginSession, SubtitleTrack};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// 识别出的网盘分享链接引用
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareRef {
    pub provider: NetdiskProviderId,
    pub share_id: String,
    pub passcode: Option<String>,
    pub share_url: String,
    pub name: Option<String>,
}

/// 分享目录中匹配到的外挂字幕引用
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareSubtitleRef {
    pub file_id: String,
    pub file_name: String,
    pub share_fid_token: Option<String>,
}

/// 分享目录列出的单个文件条目
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShareFileItem {
    pub provider: NetdiskProviderId,
    pub share_id: String,
    pub passcode: Option<String>,
    pub file_id: String,
    pub file_name: String,
    pub file_size: u64,
    pub is_dir: bool,
    pub parent_path: String,
    pub share_fid_token: Option<String>,
    pub subtitles: Vec<ShareSubtitleRef>,
}

/// 单集按需转存与取直链请求参数
#[derive(Debug, Clone)]
pub struct NetdiskPlayRequest {
    pub provider: NetdiskProviderId,
    pub share_id: String,
    pub passcode: Option<String>,
    pub file_id: String,
    pub file_name: String,
    pub file_size: Option<u64>,
    pub share_fid_token: Option<String>,
    pub subtitle_file_id: Option<String>,
    pub subtitle_file_name: Option<String>,
    pub subtitle_share_fid_token: Option<String>,
    pub cache_dir_name: String,
}

/// 内部带请求头的字幕轨道
#[derive(Debug, Clone)]
pub struct InternalSubtitleTrack {
    pub track: SubtitleTrack,
    pub headers: HashMap<String, String>,
}

/// 网盘提供商解析出的内部播放结果（含仅限主进程代理使用的请求头）
#[derive(Debug, Clone)]
pub struct ProviderPlayResolved {
    pub url: String,
    pub transcode_url: Option<String>,
    pub headers: HashMap<String, String>,
    pub file_name: String,
    pub file_size: Option<u64>,
    pub format: String,
    pub provider: NetdiskProviderId,
    pub saved_file_id: Option<String>,
    pub saved_subtitle_id: Option<String>,
    pub subtitles: Vec<InternalSubtitleTrack>,
}

/// 网盘临时转存账本条目（用于 FIFO 与定时防爆盘清理）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheLedgerEntry {
    pub provider: NetdiskProviderId,
    pub file_id: String,
    pub file_name: String,
    pub source_key: String,
    pub saved_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra_file_ids: Option<Vec<String>>,
}

/// 持久化在 `netdisk.json` 中的单个网盘账号凭证与元数据
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredNetdiskAccount {
    pub provider: NetdiskProviderId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cookie: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drive_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vip_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_folder_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_folder_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expired: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<u64>,
}

/// `netdisk.json` 完整存储结构
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskStoreData {
    #[serde(default)]
    pub accounts: HashMap<NetdiskProviderId, StoredNetdiskAccount>,
    #[serde(default)]
    pub cache_files: Vec<CacheLedgerEntry>,
}

/// 网盘错误分类（用于驱动过期标记与提示）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetdiskErrorKind {
    AuthExpired,
    Unauthenticated,
    RateLimit,
    ShareInvalid,
    Other,
}

/// 带错误分类的网盘统一错误类型
#[derive(Debug, Clone)]
pub struct NetdiskError {
    pub kind: NetdiskErrorKind,
    pub message: String,
}

impl NetdiskError {
    /// 构造认证过期错误
    pub fn auth_expired(msg: impl Into<String>) -> Self {
        Self {
            kind: NetdiskErrorKind::AuthExpired,
            message: msg.into(),
        }
    }

    /// 构造未登录错误
    pub fn unauthenticated(msg: impl Into<String>) -> Self {
        Self {
            kind: NetdiskErrorKind::Unauthenticated,
            message: msg.into(),
        }
    }

    /// 构造限流错误
    pub fn rate_limit(msg: impl Into<String>) -> Self {
        Self {
            kind: NetdiskErrorKind::RateLimit,
            message: msg.into(),
        }
    }

    /// 构造分享无效或提取码错误
    pub fn share_invalid(msg: impl Into<String>) -> Self {
        Self {
            kind: NetdiskErrorKind::ShareInvalid,
            message: msg.into(),
        }
    }

    /// 构造通用网盘错误
    pub fn other(msg: impl Into<String>) -> Self {
        Self {
            kind: NetdiskErrorKind::Other,
            message: msg.into(),
        }
    }

    /// 判断是否属于需要重新登录的鉴权类错误
    pub fn is_auth_failure(&self) -> bool {
        matches!(
            self.kind,
            NetdiskErrorKind::AuthExpired | NetdiskErrorKind::Unauthenticated
        )
    }
}

/// 内部扫码会话状态（含不暴露给前端的轮询上下文）
#[derive(Debug, Clone)]
pub struct InternalQrSession {
    pub public: QrLoginSession,
    pub internal: HashMap<String, String>,
}

/// 内部扫码轮询状态
#[derive(Debug, Clone)]
pub struct InternalQrPoll {
    pub status: String,
    pub message: Option<String>,
    pub account: Option<StoredNetdiskAccount>,
}

/// 清理网盘临时缓存的返回结果
#[derive(Debug, Clone, Default)]
pub struct CleanupResult {
    pub removed_ids: Vec<String>,
    pub errors: Vec<String>,
}
