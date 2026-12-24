//! 预留网盘扩展占位识别（天翼云盘、115 网盘）

use crate::netdisk::types::ShareRef;
use crate::types::NetdiskProviderId;
use regex::Regex;
use std::sync::OnceLock;

/// 识别天翼云盘分享链接
pub fn match_tianyi_share(url: &str) -> Option<ShareRef> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let caps = RE
        .get_or_init(|| {
            Regex::new(r"(?i)https?://cloud\.189\.cn/(?:t|web/share)/?([a-zA-Z0-9_-]+)").unwrap()
        })
        .captures(url)?;
    Some(ShareRef {
        provider: NetdiskProviderId::Tianyi,
        share_id: caps[1].to_string(),
        passcode: None,
        share_url: url.to_string(),
        name: None,
    })
}

/// 识别 115 网盘分享链接
pub fn match_pan115_share(url: &str) -> Option<ShareRef> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let caps = RE
        .get_or_init(|| {
            Regex::new(r"(?i)https?://(?:115|115cdn)\.com/s/([a-zA-Z0-9]+)").unwrap()
        })
        .captures(url)?;
    Some(ShareRef {
        provider: NetdiskProviderId::Pan115,
        share_id: caps[1].to_string(),
        passcode: None,
        share_url: url.to_string(),
        name: None,
    })
}
