//! 网盘通用工具：视频/字幕过滤、自然排序、`netdisk://` 编解码、Cookie 合并与二维码生成

use crate::netdisk::types::{NetdiskPlayRequest, ShareFileItem, ShareSubtitleRef};
use crate::types::NetdiskProviderId;
use regex::Regex;
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};
use url::{form_urlencoded, Url};

/// 受支持的视频文件扩展名集合
const VIDEO_EXTS: &[&str] = &[
    ".mp4", ".mkv", ".ts", ".flv", ".mov", ".avi", ".webm", ".m4v", ".rmvb", ".wmv", ".iso",
    ".mpg", ".mpeg",
];
/// 受支持的外挂字幕文件扩展名集合
const SUBTITLE_EXTS: &[&str] = &[".srt", ".ass", ".ssa", ".vtt"];
/// 伪装扩展名视频的最小识别体积（50 MB）
const DISGUISED_VIDEO_MIN_BYTES: u64 = 50 * 1024 * 1024;
/// 永远不视为伪装视频的系统或压缩包扩展名
const EXCLUDED_EXTS: &[&str] = &[
    ".exe", ".msi", ".apk", ".dmg", ".pkg", ".bat", ".cmd", ".dll", ".sys", ".zip", ".rar", ".7z",
    ".tar", ".gz", ".bz2", ".xz", ".z01",
];

/// 获取当前 Unix 毫秒时间戳
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 提取小写文件扩展名（含前导点）
pub fn file_ext(name: &str) -> String {
    let trimmed = name.trim();
    let base = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    match base.rfind('.') {
        Some(idx) if idx > 0 => base[idx..].to_ascii_lowercase(),
        _ => String::new(),
    }
}

/// 去除文件名末尾扩展名
pub fn strip_ext(name: &str) -> String {
    let ext = file_ext(name);
    if ext.is_empty() {
        name.to_string()
    } else {
        name[..name.len() - ext.len()].to_string()
    }
}

/// 判断文件名是否为标准视频格式
pub fn is_video_file_name(name: &str) -> bool {
    VIDEO_EXTS.contains(&file_ext(name).as_str())
}

/// 判断文件名是否为受支持的外挂字幕格式
pub fn is_subtitle_file_name(name: &str) -> bool {
    SUBTITLE_EXTS.contains(&file_ext(name).as_str())
}

/// 判断大体积非视频扩展名文件是否为防和谐伪装视频（>= 50MB）
pub fn is_disguised_video_file(name: &str, size: u64) -> bool {
    let ext = file_ext(name);
    if ext.is_empty()
        || VIDEO_EXTS.contains(&ext.as_str())
        || SUBTITLE_EXTS.contains(&ext.as_str())
        || EXCLUDED_EXTS.contains(&ext.as_str())
    {
        return false;
    }
    size >= DISGUISED_VIDEO_MIN_BYTES
}

/// 检测媒体容器格式标识（未知或伪装扩展名统一按 `mp4`）
pub fn detect_media_format(name: &str) -> String {
    let ext = file_ext(name);
    if VIDEO_EXTS.contains(&ext.as_str()) {
        ext[1..].to_string()
    } else {
        "mp4".to_string()
    }
}

/// 剧集自然排序键
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SortKey {
    pub has_number: bool,
    pub explicit: bool,
    pub season: u32,
    pub episode: u32,
}

/// 从文件名提取季号与集号排序键（避开年份、分辨率、编码与声道数字）
pub fn extract_episode_sort_key(name: &str) -> SortKey {
    static SE_RE: OnceLock<Regex> = OnceLock::new();
    static EP_RE: OnceLock<Regex> = OnceLock::new();
    static RES_RE: OnceLock<Regex> = OnceLock::new();
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    static CODEC_RE: OnceLock<Regex> = OnceLock::new();
    static AUDIO_RE: OnceLock<Regex> = OnceLock::new();
    static YEAR_RE: OnceLock<Regex> = OnceLock::new();
    static NUM_RE: OnceLock<Regex> = OnceLock::new();

    let base = strip_ext(name);
    if let Some(caps) = SE_RE
        .get_or_init(|| Regex::new(r"(?i)\bS(\d{1,3})\s*[._-]?E(\d{1,4})\b").unwrap())
        .captures(&base)
    {
        if let (Ok(s), Ok(e)) = (caps[1].parse::<u32>(), caps[2].parse::<u32>()) {
            return SortKey {
                has_number: true,
                explicit: true,
                season: s,
                episode: e,
            };
        }
    }
    if let Some(caps) = EP_RE
        .get_or_init(|| {
            Regex::new(r"(?i)(?:第\s*(\d{1,4})\s*[集话期回篇]|(?:EP?|集)\s*0*(\d{1,4})\b)").unwrap()
        })
        .captures(&base)
    {
        if let Some(num) = caps
            .get(1)
            .or_else(|| caps.get(2))
            .and_then(|m| m.as_str().parse::<u32>().ok())
        {
            return SortKey {
                has_number: true,
                explicit: true,
                season: 1,
                episode: num,
            };
        }
    }

    let c1 = RES_RE
        .get_or_init(|| Regex::new(r"(?i)\b(?:2160|1080|720|480)[pi]\b").unwrap())
        .replace_all(&base, " ");
    let c2 = TAG_RE
        .get_or_init(|| Regex::new(r"(?i)\b(?:4k|8k|60fps|120fps|10bit|8bit|hdr\d*\+?)\b").unwrap())
        .replace_all(&c1, " ");
    let c3 = CODEC_RE
        .get_or_init(|| Regex::new(r"(?i)\b(?:x|h)\.?(?:264|265)\b").unwrap())
        .replace_all(&c2, " ");
    let c4 = AUDIO_RE
        .get_or_init(|| {
            Regex::new(r"(?i)\b(?:ddp?|dts|aac|ac3|atmos|truehd)?\s*(?:2\.0|5\.1|7\.1)\b").unwrap()
        })
        .replace_all(&c3, " ");
    let c5 = YEAR_RE
        .get_or_init(|| Regex::new(r"\b(?:19|20)\d{2}\b").unwrap())
        .replace_all(&c4, " ");

    let num_re = NUM_RE.get_or_init(|| Regex::new(r"(?:^|[\s._\-\[\(])(\d{1,3})(?:$|[\s._\-\]\)])").unwrap());
    if let Some(caps) = num_re.captures_iter(&c5).last() {
        if let Ok(last) = caps[1].parse::<u32>() {
            if last > 0 {
                return SortKey {
                    has_number: true,
                    explicit: false,
                    season: 1,
                    episode: last,
                };
            }
        }
    }
    SortKey {
        has_number: false,
        explicit: false,
        season: 0,
        episode: 0,
    }
}

/// 过滤广告推广与贴片小视频，并按目录/集号为视频自动匹配外挂字幕
pub fn filter_video_and_subtitles(items: Vec<ShareFileItem>) -> Vec<ShareFileItem> {
    static AD_RE: OnceLock<Regex> = OnceLock::new();
    let ad_re = AD_RE.get_or_init(|| {
        Regex::new(r"(?i)(广告|宣传|扫码|公众号|微信号?|加群|防失联|网址|发布页|备用域名|sample|trailer|预告|福利)")
            .unwrap()
    });

    let raw_videos: Vec<ShareFileItem> = items
        .iter()
        .filter(|f| {
            !f.is_dir
                && (is_video_file_name(&f.file_name)
                    || is_disguised_video_file(&f.file_name, f.file_size))
        })
        .cloned()
        .collect();
    let subtitles: Vec<ShareFileItem> = items
        .into_iter()
        .filter(|f| !f.is_dir && is_subtitle_file_name(&f.file_name))
        .collect();

    let has_feature = raw_videos.iter().any(|v| v.file_size > 120 * 1024 * 1024);
    let mut videos: Vec<ShareFileItem> = raw_videos
        .into_iter()
        .filter(|v| {
            if ad_re.is_match(&v.file_name) {
                return false;
            }
            if has_feature && v.file_size > 0 && v.file_size < 8 * 1024 * 1024 {
                return false;
            }
            true
        })
        .collect();

    let mut sub_by_dir: HashMap<String, Vec<&ShareFileItem>> = HashMap::new();
    for s in &subtitles {
        sub_by_dir.entry(s.parent_path.clone()).or_default().push(s);
    }

    for v in &mut videos {
        let dir_subs: Vec<&ShareFileItem> = sub_by_dir
            .get(&v.parent_path)
            .cloned()
            .unwrap_or_else(|| subtitles.iter().collect());
        if dir_subs.is_empty() {
            continue;
        }
        let stem = strip_ext(&v.file_name).to_lowercase();
        let ep = extract_episode_sort_key(&v.file_name);
        let matched: Vec<ShareSubtitleRef> = dir_subs
            .into_iter()
            .filter(|s| {
                let sub_stem = strip_ext(&s.file_name).to_lowercase();
                if sub_stem == stem || sub_stem.starts_with(&stem) || stem.starts_with(&sub_stem) {
                    return true;
                }
                if ep.has_number {
                    let sep = extract_episode_sort_key(&s.file_name);
                    return sep.has_number && sep.season == ep.season && sep.episode == ep.episode;
                }
                false
            })
            .map(|m| ShareSubtitleRef {
                file_id: m.file_id.clone(),
                file_name: m.file_name.clone(),
                share_fid_token: m.share_fid_token.clone(),
            })
            .collect();
        v.subtitles = matched;
    }

    videos.sort_by(|a, b| {
        let ka = extract_episode_sort_key(&a.file_name);
        let kb = extract_episode_sort_key(&b.file_name);
        if ka.has_number && kb.has_number {
            let ord = ka.season.cmp(&kb.season).then_with(|| ka.episode.cmp(&kb.episode));
            if ord != std::cmp::Ordering::Equal {
                return ord;
            }
        }
        a.file_name.cmp(&b.file_name)
    });
    videos
}

/// 将字节数格式化为易读单位字符串
pub fn format_bytes(bytes: u64) -> String {
    if bytes == 0 {
        return String::new();
    }
    const UNITS: &[&str] = &["B", "KB", "MB", "GB", "TB"];
    let mut val = bytes as f64;
    let mut idx = 0usize;
    while val >= 1024.0 && idx < UNITS.len() - 1 {
        val /= 1024.0;
        idx += 1;
    }
    if val >= 10.0 || idx < 2 {
        format!("{val:.0} {}", UNITS[idx])
    } else {
        format!("{val:.1} {}", UNITS[idx])
    }
}

/// 生成供剧集按钮展示的短标题（可选前缀文件大小标签）
pub fn format_episode_display_name(file_name: &str, size: u64) -> String {
    let stem = strip_ext(file_name).trim().to_string();
    let ep = extract_episode_sort_key(file_name);
    let size_tag = if size > 0 {
        format!("[{}] ", format_bytes(size))
    } else {
        String::new()
    };
    if ep.explicit && stem.chars().count() > 28 {
        if ep.season > 1 {
            format!("{size_tag}S{:02}E{:02}", ep.season, ep.episode)
        } else {
            format!("{size_tag}第{}集", ep.episode)
        }
    } else {
        format!("{size_tag}{stem}")
    }
}

/// 将网盘分享文件编码为 `netdisk://` 内部播放 URI
pub fn encode_netdisk_uri(item: &ShareFileItem) -> String {
    let mut qs = form_urlencoded::Serializer::new(String::new());
    qs.append_pair("name", &item.file_name);
    if item.file_size > 0 {
        qs.append_pair("size", &item.file_size.to_string());
    }
    if let Some(pwd) = item.passcode.as_deref().filter(|s| !s.is_empty()) {
        qs.append_pair("pwd", pwd);
    }
    if let Some(ftok) = item.share_fid_token.as_deref().filter(|s| !s.is_empty()) {
        qs.append_pair("ftok", ftok);
    }
    if let Some(sub) = item.subtitles.first() {
        qs.append_pair("subId", &sub.file_id);
        qs.append_pair("subName", &sub.file_name);
        if let Some(stok) = sub.share_fid_token.as_deref().filter(|s| !s.is_empty()) {
            qs.append_pair("subTok", stok);
        }
    }
    let share_enc: String = form_urlencoded::byte_serialize(item.share_id.as_bytes()).collect();
    let file_enc: String = form_urlencoded::byte_serialize(item.file_id.as_bytes()).collect();
    format!(
        "netdisk://{}/{share_enc}/{file_enc}?{}",
        item.provider.as_str(),
        qs.finish()
    )
}

/// 将 `netdisk://` 内部播放 URI 解码为转存请求参数
pub fn decode_netdisk_uri(raw: &str) -> Option<NetdiskPlayRequest> {
    if !raw.starts_with("netdisk://") {
        return None;
    }
    let u = Url::parse(raw).ok()?;
    let provider = NetdiskProviderId::from_id(u.host_str()?)?;
    let mut parts = u.path().trim_start_matches('/').split('/');
    let raw_share = parts.next()?;
    let raw_file = parts.next()?;
    if raw_share.is_empty() || raw_file.is_empty() {
        return None;
    }
    let share_id = form_urlencoded::parse(format!("v={raw_share}").as_bytes())
        .find(|(k, _)| k == "v")
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| raw_share.to_string());
    let file_id = form_urlencoded::parse(format!("v={raw_file}").as_bytes())
        .find(|(k, _)| k == "v")
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| raw_file.to_string());
    let mut params: HashMap<String, String> = HashMap::new();
    for (k, v) in u.query_pairs() {
        params.insert(k.into_owned(), v.into_owned());
    }
    let file_name = params
        .get("name")
        .cloned()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("{file_id}.mp4"));
    let file_size = params.get("size").and_then(|s| s.parse::<u64>().ok()).filter(|&n| n > 0);
    Some(NetdiskPlayRequest {
        provider,
        share_id,
        passcode: params.get("pwd").cloned().filter(|s| !s.is_empty()),
        file_id,
        file_name,
        file_size,
        share_fid_token: params.get("ftok").cloned().filter(|s| !s.is_empty()),
        subtitle_file_id: params.get("subId").cloned().filter(|s| !s.is_empty()),
        subtitle_file_name: params.get("subName").cloned().filter(|s| !s.is_empty()),
        subtitle_share_fid_token: params.get("subTok").cloned().filter(|s| !s.is_empty()),
        cache_dir_name: String::new(),
    })
}

/// 将响应头 `Set-Cookie` 增量合并到现有 Cookie 字符串（自动处理空值与删除指令）
pub fn merge_cookie_string(existing: &str, set_cookies: &[String]) -> String {
    let mut order: Vec<String> = Vec::new();
    let mut jar: HashMap<String, String> = HashMap::new();

    for part in existing.split(';') {
        let Some(eq) = part.find('=') else {
            continue;
        };
        let k = part[..eq].trim().to_string();
        let v = part[eq + 1..].trim().to_string();
        if !k.is_empty() && !v.is_empty() {
            if !jar.contains_key(&k) {
                order.push(k.clone());
            }
            jar.insert(k, v);
        }
    }

    for raw in set_cookies {
        let mut segs = raw.split(';');
        let first = segs.next().unwrap_or("");
        let Some(eq) = first.find('=') else {
            continue;
        };
        let k = first[..eq].trim().to_string();
        let v = first[eq + 1..].trim().to_string();
        if k.is_empty() {
            continue;
        }
        let attrs = segs.collect::<Vec<_>>().join(";").to_ascii_lowercase();
        let is_delete = v.is_empty()
            || attrs.contains("max-age=0")
            || attrs.contains("max-age = 0")
            || (attrs.contains("expires=") && attrs.contains("1970"));
        if is_delete {
            jar.remove(&k);
        } else {
            if !jar.contains_key(&k) {
                order.push(k.clone());
            }
            jar.insert(k, v);
        }
    }

    order
        .into_iter()
        .filter_map(|k| jar.get(&k).map(|v| format!("{k}={v}")))
        .collect::<Vec<_>>()
        .join("; ")
}

/// 构造二维码图片字段（后端无 `qrcode` 依赖时返回空串，由前端按 `qr_url` 渲染）
// shortcut: 前端已内置 `qrcode` npm 包，避免为离线 SVG 渲染额外引入 Rust crate，若需纯后端出图可在镜像恢复后接入 `qrcode`
pub fn render_qr_data_url(_text: &str) -> String {
    String::new()
}

/// 将 CMS/T4 的 `vod_play_from` 与 `vod_play_url` 按 `$$$` 对位拆组
pub fn align_play_urls(from: &str, url: &str) -> Vec<(String, Vec<String>)> {
    static URL_RE: OnceLock<Regex> = OnceLock::new();
    let re = URL_RE.get_or_init(|| Regex::new(r"https?://[^\s#$]+").unwrap());
    let names: Vec<String> = if from.is_empty() {
        Vec::new()
    } else {
        from.split("$$$").map(|s| s.trim().to_string()).collect()
    };

    if url.contains("$$$") {
        let groups: Vec<(String, Vec<String>)> = url
            .split("$$$")
            .enumerate()
            .map(|(idx, part)| {
                let urls: Vec<String> = re.find_iter(part).map(|m| m.as_str().to_string()).collect();
                let name = names.get(idx).cloned().unwrap_or_default();
                (name, urls)
            })
            .collect();
        if groups.iter().any(|(_, urls)| !urls.is_empty()) {
            return groups.into_iter().filter(|(_, urls)| !urls.is_empty()).collect();
        }
    }

    re.find_iter(url)
        .enumerate()
        .map(|(idx, m)| {
            let name = names.get(idx).cloned().unwrap_or_default();
            (name, vec![m.as_str().to_string()])
        })
        .collect()
}

/// 从 URL 查询参数中提取非空提取码 `pwd`
pub fn extract_pwd_param(raw_url: &str) -> Option<String> {
    if let Ok(u) = Url::parse(raw_url) {
        if let Some((_, v)) = u.query_pairs().find(|(k, _)| k.eq_ignore_ascii_case("pwd")) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    static PWD_RE: OnceLock<Regex> = OnceLock::new();
    PWD_RE
        .get_or_init(|| Regex::new(r"(?i)[?&]pwd=([^&#\s]+)").unwrap())
        .captures(raw_url)
        .map(|c| c[1].to_string())
        .filter(|s| !s.is_empty())
}
