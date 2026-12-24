//! HLS (`.m3u8`) 插播广告识别与过滤模块，支持时间轴裁剪、GAP 兜底及播放时间双向映射

use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::OnceLock;
use url::Url;

/// HLS 分片组切换标记，用于切分潜在的插播广告边界
const DISCONTINUITY: &str = "#EXT-X-DISCONTINUITY";
/// HLS 占位跳过标记，无法安全裁剪时间轴时用它标记广告分片
const GAP: &str = "#EXT-X-GAP";
/// 非凡直连已知插播广告的 5 段分片时长指纹（秒）
const FFZY_AD_DURATIONS: [f64; 5] = [4.866667, 3.333333, 5.6, 2.866667, 2.966667];
/// 已知广告首片前 64KB 内容的 SHA-256 指纹，用于避免仅凭时长误判
const FFZY_AD_PREFIX_SHA256: &str = "69dfdfadca92d581135a1826c66006d4c7a2724ae14029f46f32adfc1bc8deb0";
/// 广告指纹 Range 探测读取的前缀字节数（64KB）
pub const AD_PREFIX_BYTES: usize = 64 * 1024;

/// 广告裁剪区间（源时间起止秒数）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HlsTimeCut {
    pub start: f64,
    pub end: f64,
}

/// M3U8 广告过滤结果（改写后文本、裁剪区间与广告组数）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilteredPlaylist {
    pub playlist: String,
    pub cuts: Vec<HlsTimeCut>,
    pub ad_count: usize,
}

/// 单个 HLS 分片的 URI、行号、时长与 GAP 状态
#[derive(Debug, Clone)]
struct Segment {
    uri: String,
    uri_line: usize,
    duration_line: usize,
    duration: f64,
    gap: bool,
}

/// 按 `#EXT-X-DISCONTINUITY` 切分的一组连续分片
#[derive(Debug, Clone)]
struct Group {
    segments: Vec<Segment>,
    duration: f64,
    discontinuity_lines: Vec<usize>,
}

/// 返回广告路径匹配正则
fn ad_path_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)/(?:ads?|adjump|adverts?|advertisements?)(?:[/_.-]|$)").unwrap())
}

/// 返回依赖原分片序号或时间轴的 HLS 标签正则
fn time_sensitive_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^#EXT-X-(?:KEY|MAP|BYTERANGE|GAP|PART|SKIP|PRELOAD-HINT|PROGRAM-DATE-TIME|DATERANGE|START|DISCONTINUITY-SEQUENCE|SESSION-KEY|I-FRAMES-ONLY)(?::|$)").unwrap()
    })
}

/// 返回无加密 `METHOD=NONE` 密钥声明正则
fn key_none_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^#EXT-X-KEY:METHOD=NONE(?:\s*,|\s*$)").unwrap())
}

/// 返回本地 HLS 代理分片路径正则
fn local_hls_item_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^/hls/[0-9a-f]{40}/item$").unwrap())
}

/// 将源视频时间映射为裁剪广告后的播放时间
pub fn to_filtered_hls_time(time: f64, cuts: &[HlsTimeCut]) -> f64 {
    let mut removed = 0.0;
    for cut in cuts {
        if time < cut.start {
            break;
        }
        if time < cut.end {
            return cut.start - removed;
        }
        removed += cut.end - cut.start;
    }
    time - removed
}

/// 将裁剪后的播放时间还原为源视频时间
pub fn to_original_hls_time(mut time: f64, cuts: &[HlsTimeCut]) -> f64 {
    for cut in cuts {
        if time < cut.start {
            break;
        }
        time += cut.end - cut.start;
    }
    time
}

/// 按 `#EXT-X-DISCONTINUITY` 切分 VOD 播放列表分片组
fn read_groups(lines: &[&str]) -> Option<Vec<Group>> {
    if lines.first().map(|s| s.trim()) != Some("#EXTM3U")
        || !lines.iter().any(|l| l.trim() == "#EXT-X-ENDLIST")
    {
        return None;
    }
    let mut groups = Vec::new();
    let mut current = Group {
        segments: Vec::new(),
        duration: 0.0,
        discontinuity_lines: Vec::new(),
    };
    let mut duration: Option<f64> = None;
    let mut duration_line: usize = 0;
    let mut gap = false;

    for (uri_line, raw) in lines.iter().enumerate() {
        let line = raw.trim();
        if line == DISCONTINUITY {
            if duration.is_some() || gap {
                return None;
            }
            if current.segments.is_empty() {
                current.discontinuity_lines.push(uri_line);
            } else {
                groups.push(current);
                current = Group {
                    segments: Vec::new(),
                    duration: 0.0,
                    discontinuity_lines: vec![uri_line],
                };
            }
        } else if let Some(rest) = line.strip_prefix("#EXTINF:") {
            if duration.is_some() {
                return None;
            }
            let d = rest
                .split(',')
                .next()
                .and_then(|s| s.trim().parse::<f64>().ok())?;
            if !d.is_finite() || d <= 0.0 {
                return None;
            }
            duration = Some(d);
            duration_line = uri_line;
        } else if line == GAP {
            gap = true;
        } else if !line.is_empty() && !line.starts_with('#') {
            let d = duration?;
            current.segments.push(Segment {
                uri: line.to_string(),
                uri_line,
                duration_line,
                duration: d,
                gap,
            });
            current.duration += d;
            duration = None;
            gap = false;
        }
    }

    if duration.is_some() || gap {
        return None;
    }
    groups.push(current);
    Some(groups)
}

/// 将相对或绝对分片 URI 解析为 HTTP/HTTPS URL
fn resolve_segment(uri: &str, base_url: &str) -> Option<Url> {
    let base = Url::parse(base_url).ok()?;
    let url = base.join(uri).ok()?;
    if url.scheme() == "http" || url.scheme() == "https" {
        Some(url)
    } else {
        None
    }
}

/// 从本地 HLS 代理地址中还原真实上游 URL
fn upstream_url(url: &Url) -> Url {
    if url.host_str() == Some("127.0.0.1") && local_hls_item_re().is_match(url.path()) {
        if let Some((_, upstream)) = url.query_pairs().find(|(k, _)| k == "u") {
            if let Some(resolved) = resolve_segment(&upstream, url.as_str()) {
                return resolved;
            }
        }
    }
    url.clone()
}

/// 判断两个分片时长是否在 1ms 误差内相等
fn same_dur(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.001
}

/// 若整片 95% 以上分片时长一致则返回该固定时长，否则返回 `0.0`
fn detect_fixed_duration(groups: &[Group]) -> f64 {
    let mut counts: HashMap<i64, usize> = HashMap::new();
    let mut total = 0usize;
    let last_group = groups.len().saturating_sub(1);
    let last_seg = groups
        .last()
        .and_then(|g| g.segments.len().checked_sub(1));

    for (gi, group) in groups.iter().enumerate() {
        for (si, seg) in group.segments.iter().enumerate() {
            if (gi == last_group && Some(si) == last_seg) || seg.gap {
                continue;
            }
            let bucket = (seg.duration * 1000.0).round() as i64;
            *counts.entry(bucket).or_insert(0) += 1;
            total += 1;
        }
    }
    if total < 20 {
        return 0.0;
    }
    let (&best_bucket, &best_count) = counts.iter().max_by_key(|(_, &c)| c).unwrap();
    if best_count as f64 / total as f64 >= 0.95 {
        best_bucket as f64 / 1000.0
    } else {
        0.0
    }
}

/// 提取分片上游路径所在的目录前缀
fn segment_dir(uri: &str, base_url: &str) -> Option<String> {
    let url = resolve_segment(uri, base_url)?;
    let up = upstream_url(&url);
    let path = up.path();
    match path.rfind('/') {
        Some(idx) => Some(path[..=idx].to_string()),
        None => Some("/".to_string()),
    }
}

/// 识别占比达到主导阈值的正片分片目录
fn detect_main_directory(groups: &[Group], base_url: &str) -> Option<String> {
    let mut stats: HashMap<String, (f64, usize)> = HashMap::new();
    let mut total_dur = 0.0;
    for group in groups {
        for seg in &group.segments {
            if seg.gap {
                continue;
            }
            if let Some(dir) = segment_dir(&seg.uri, base_url) {
                let entry = stats.entry(dir).or_insert((0.0, 0));
                entry.0 += seg.duration;
                entry.1 += 1;
                total_dur += seg.duration;
            }
        }
    }
    if total_dur < 120.0 {
        return None;
    }
    let (best_dir, (best_dur, best_count)) = stats
        .into_iter()
        .max_by(|a, b| a.1 .0.total_cmp(&b.1 .0))?;
    if best_count >= 10 && best_dur >= 120.0 && best_dur / total_dur >= 0.75 {
        Some(best_dir)
    } else {
        None
    }
}

/// 判断标签是否会阻止安全裁剪时间轴（`METHOD=NONE` 除外）
fn is_time_sensitive_line(trimmed: &str) -> bool {
    if key_none_re().is_match(trimmed) {
        return false;
    }
    time_sensitive_re().is_match(trimmed)
}

/// 校验字节前缀是否匹配已知广告分片的 64KB SHA-256 指纹
pub fn has_known_ad_prefix_bytes(prefix: &[u8]) -> bool {
    if prefix.len() < AD_PREFIX_BYTES {
        return false;
    }
    let digest = Sha256::digest(&prefix[..AD_PREFIX_BYTES]);
    hex::encode(digest) == FFZY_AD_PREFIX_SHA256
}

/// 通过 Range 请求拉取分片前 64KB 并比对已知广告指纹
pub async fn probe_ad_prefix(client: &reqwest::Client, url: &Url) -> bool {
    let res = client
        .get(url.as_str())
        .header("Range", format!("bytes=0-{}", AD_PREFIX_BYTES - 1))
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await;
    let Ok(res) = res else { return false };
    if !res.status().is_success() {
        return false;
    }
    match res.bytes().await {
        Ok(b) => has_known_ad_prefix_bytes(&b),
        Err(_) => false,
    }
}

/// 使用 `reqwest::Client` 执行 HLS 播放列表广告过滤
pub async fn filter_hls_playlist(
    client: &reqwest::Client,
    playlist: &str,
    base_url: &str,
    allow_trim: bool,
) -> FilteredPlaylist {
    filter_hls_playlist_with_probe(playlist, base_url, allow_trim, |url| {
        let client = client.clone();
        async move { probe_ad_prefix(&client, &url).await }
    })
    .await
}

/// 使用可注入的指纹探测回调执行 HLS 播放列表广告过滤
pub async fn filter_hls_playlist_with_probe<F, Fut>(
    playlist: &str,
    base_url: &str,
    allow_trim: bool,
    mut probe_fn: F,
) -> FilteredPlaylist
where
    F: FnMut(Url) -> Fut,
    Fut: Future<Output = bool>,
{
    let newline = if playlist.contains("\r\n") { "\r\n" } else { "\n" };
    let lines: Vec<&str> = playlist.split(newline).collect();
    let Some(groups) = read_groups(&lines) else {
        return FilteredPlaylist {
            playlist: playlist.to_string(),
            cuts: Vec::new(),
            ad_count: 0,
        };
    };
    if groups.len() < 2 {
        return FilteredPlaylist {
            playlist: playlist.to_string(),
            cuts: Vec::new(),
            ad_count: 0,
        };
    }

    let has_ad_path = |seg: &Segment| -> bool {
        resolve_segment(&seg.uri, base_url)
            .map(|u| ad_path_re().is_match(upstream_url(&u).path()))
            .unwrap_or(false)
    };
    let fixed_dur = detect_fixed_duration(&groups);
    let main_dir = detect_main_directory(&groups, base_url);
    let is_main_dir_group = |g: &Group| -> bool {
        match &main_dir {
            Some(md) => g
                .segments
                .iter()
                .any(|s| !s.gap && segment_dir(&s.uri, base_url).as_deref() == Some(md.as_str())),
            None => false,
        }
    };

    let mut ads: HashSet<usize> = HashSet::new();
    for i in 0..(groups.len() - 1) {
        let cur = &groups[i];
        let next = &groups[i + 1];
        if !cur.segments.iter().any(|s| !s.gap) || !next.segments.iter().any(|s| !s.gap) {
            continue;
        }
        let mut is_ad = cur.segments.iter().all(has_ad_path)
            && next.segments.iter().any(|s| !has_ad_path(s));

        if !is_ad
            && i > 0
            && cur.duration <= 30.0
            && groups[i - 1].duration >= 120.0
            && next.duration >= 120.0
            && cur.segments.len() == FFZY_AD_DURATIONS.len()
            && cur
                .segments
                .iter()
                .zip(FFZY_AD_DURATIONS.iter())
                .all(|(s, &d)| same_dur(s.duration, d))
        {
            if let Some(first) = resolve_segment(&cur.segments[0].uri, base_url) {
                is_ad = probe_fn(first).await;
            }
        }

        if !is_ad && fixed_dur > 0.0 && i > 0 && cur.duration <= 60.0 && cur.segments.len() >= 2 {
            let prev_last = groups[i - 1].segments.last();
            let next_first = next.segments.first();
            let tail = cur.segments.last();
            if let (Some(pl), Some(nf), Some(t)) = (prev_last, next_first, tail) {
                if same_dur(pl.duration, fixed_dur)
                    && same_dur(nf.duration, fixed_dur)
                    && t.duration < fixed_dur - 0.1
                    && cur.segments[..cur.segments.len() - 1]
                        .iter()
                        .all(|s| same_dur(s.duration, fixed_dur))
                {
                    is_ad = true;
                }
            }
        }

        if !is_ad
            && main_dir.is_some()
            && cur.duration <= 60.0
            && if i == 0 {
                is_main_dir_group(next)
            } else {
                is_main_dir_group(&groups[i - 1]) || is_main_dir_group(next)
            }
        {
            let md = main_dir.as_deref().unwrap();
            is_ad = cur.segments.iter().all(|s| {
                if s.gap {
                    return true;
                }
                match segment_dir(&s.uri, base_url) {
                    Some(d) => d != md,
                    None => false,
                }
            });
        }

        if is_ad {
            ads.insert(i);
        }
    }

    if ads.is_empty() {
        return FilteredPlaylist {
            playlist: playlist.to_string(),
            cuts: Vec::new(),
            ad_count: 0,
        };
    }

    if !allow_trim || lines.iter().any(|l| is_time_sensitive_line(l.trim())) {
        let mut gap_lines: HashSet<usize> = HashSet::new();
        for &gi in &ads {
            for seg in &groups[gi].segments {
                if !seg.gap {
                    gap_lines.insert(seg.uri_line);
                }
            }
        }
        let mapped: Vec<String> = lines
            .iter()
            .enumerate()
            .map(|(idx, &line)| {
                if gap_lines.contains(&idx) {
                    format!("{GAP}{newline}{line}")
                } else {
                    line.to_string()
                }
            })
            .collect();
        return FilteredPlaylist {
            playlist: mapped.join(newline),
            cuts: Vec::new(),
            ad_count: ads.len(),
        };
    }

    let mut removed: HashSet<usize> = HashSet::new();
    let mut cuts = Vec::new();
    let mut time = 0.0;
    let mut first_kept_line = lines.len();
    for (gi, group) in groups.iter().enumerate() {
        if ads.contains(&gi) {
            cuts.push(HlsTimeCut {
                start: time,
                end: time + group.duration,
            });
            for &dl in &group.discontinuity_lines {
                removed.insert(dl);
            }
            for seg in &group.segments {
                removed.insert(seg.duration_line);
                removed.insert(seg.uri_line);
            }
        } else if let Some(first) = group.segments.first() {
            first_kept_line = first_kept_line.min(first.uri_line);
        }
        time += group.duration;
    }

    let kept: Vec<&str> = lines
        .iter()
        .enumerate()
        .filter_map(|(idx, &line)| {
            if removed.contains(&idx) || (idx < first_kept_line && line.trim() == DISCONTINUITY) {
                None
            } else {
                Some(line)
            }
        })
        .collect();

    FilteredPlaylist {
        playlist: kept.join(newline),
        cuts,
        ad_count: ads.len(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    const BASE: &str = "https://video.example/episode/index.m3u8";
    const KEY: &str = "#EXT-X-KEY:METHOD=AES-128,URI=\"key\"";
    const MAP: &str = "#EXT-X-MAP:URI=\"init.mp4\"";

    fn make_playlist(lines: &[&str]) -> String {
        let mut out = vec!["#EXTM3U", "#EXT-X-MEDIA-SEQUENCE:21"];
        out.extend_from_slice(lines);
        out.push("#EXT-X-ENDLIST");
        out.push("");
        out.join("\n")
    }

    fn no_probe(_: Url) -> std::future::Ready<bool> {
        std::future::ready(false)
    }

    #[tokio::test]
    async fn retains_timeline_for_encrypted_or_mapped_playlist() {
        let input = make_playlist(&[
            "#EXTINF:4,", "main1.ts", DISCONTINUITY, KEY, "#EXTINF:15,", "/adjump/ad1.ts",
            "#EXTINF:4,", GAP, "/ads/ad2.ts", DISCONTINUITY, MAP, "#EXTINF:4,", "main2.ts",
        ])
        .replace('\n', "\r\n");

        let res = filter_hls_playlist_with_probe(&input, BASE, true, no_probe).await;
        assert!(res.cuts.is_empty());
        assert_eq!(res.ad_count, 1);
        assert_eq!(
            res.playlist,
            input.replace("/adjump/ad1.ts", &format!("{GAP}\r\n/adjump/ad1.ts"))
        );

        let second = filter_hls_playlist_with_probe(&res.playlist, BASE, true, no_probe).await;
        assert_eq!(second.ad_count, 0);
        assert_eq!(second.playlist, res.playlist);
    }

    #[tokio::test]
    async fn removes_ad_through_local_hls_proxy() {
        let proxy = format!("http://127.0.0.1:10001/hls/{}", "a".repeat(40));
        let ad = format!("{proxy}/item?u=https%3A%2F%2Fvideo.example%2Fads%2Fa.ts");
        let input = make_playlist(&[
            "#EXTINF:5,", "main1.ts", DISCONTINUITY, "#EXTINF:16,", &ad, DISCONTINUITY,
            "#EXTINF:5,", "main2.ts",
        ]);
        let res = filter_hls_playlist_with_probe(&input, &format!("{proxy}/index.m3u8"), true, no_probe).await;
        assert_eq!(
            res.playlist,
            make_playlist(&["#EXTINF:5,", "main1.ts", DISCONTINUITY, "#EXTINF:5,", "main2.ts"])
        );
        assert_eq!(res.cuts, vec![HlsTimeCut { start: 5.0, end: 21.0 }]);
        assert_eq!(res.ad_count, 1);
    }

    #[tokio::test]
    async fn removes_lead_and_mid_roll_ads_and_maps_time() {
        let input = make_playlist(&[
            DISCONTINUITY, "#EXTINF:2,", "/ads/lead.ts",
            DISCONTINUITY, "#EXTINF:10,", "main1.ts",
            DISCONTINUITY, "#EXTINF:4,", "/ads/mid.ts",
            DISCONTINUITY, "#EXTINF:20,", "main2.ts",
        ]);
        let res = filter_hls_playlist_with_probe(&input, BASE, true, no_probe).await;
        assert_eq!(
            res.playlist,
            make_playlist(&["#EXTINF:10,", "main1.ts", DISCONTINUITY, "#EXTINF:20,", "main2.ts"])
        );
        assert_eq!(
            res.cuts,
            vec![
                HlsTimeCut { start: 0.0, end: 2.0 },
                HlsTimeCut { start: 12.0, end: 16.0 }
            ]
        );
        assert_eq!(res.ad_count, 2);
        assert_eq!(to_filtered_hls_time(15.0, &res.cuts), 10.0);
        assert_eq!(to_filtered_hls_time(20.0, &res.cuts), 14.0);
        assert_eq!(to_original_hls_time(0.0, &res.cuts), 2.0);
        assert_eq!(to_original_hls_time(10.0, &res.cuts), 16.0);
        assert_eq!(to_original_hls_time(14.0, &res.cuts), 20.0);
    }

    #[tokio::test]
    async fn preserves_normal_mixed_live_and_master_playlists() {
        let cases = vec![
            make_playlist(&["#EXTINF:150,", "main1.ts", DISCONTINUITY, "#EXTINF:5,", "scene.ts", DISCONTINUITY, "#EXTINF:150,", "main2.ts"]),
            make_playlist(&["#EXTINF:5,", "main1.ts", DISCONTINUITY, "#EXTINF:5,", "/ads/a.ts", "#EXTINF:5,", "scene.ts", DISCONTINUITY, "#EXTINF:5,", "main2.ts"]),
            make_playlist(&["#EXTINF:5,", "/ads/main1.ts", DISCONTINUITY, "#EXTINF:5,", "/ads/main2.ts"]),
            make_playlist(&["#EXTINF:5,", "/ads/a.ts", DISCONTINUITY, "#EXTINF:5,", "main.ts"]).replace("#EXT-X-ENDLIST\n", ""),
            "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nvariant.m3u8\n".to_string(),
        ];
        for input in cases {
            let res = filter_hls_playlist_with_probe(&input, BASE, true, no_probe).await;
            assert_eq!(res.playlist, input);
            assert!(res.cuts.is_empty());
            assert_eq!(res.ad_count, 0);
        }
    }

    #[tokio::test]
    async fn ffzy_duration_pattern_requires_fingerprint_probe() {
        let mut lines = vec!["#EXTINF:150,", "main1.ts", DISCONTINUITY];
        let segs: Vec<String> = FFZY_AD_DURATIONS
            .iter()
            .enumerate()
            .flat_map(|(i, d)| [format!("#EXTINF:{d},"), format!("unknown{i}.ts")])
            .collect();
        for s in &segs {
            lines.push(s.as_str());
        }
        lines.extend_from_slice(&[DISCONTINUITY, "#EXTINF:150,", "main2.ts"]);
        let input = make_playlist(&lines);
        let probed = Arc::new(Mutex::new(Vec::<String>::new()));
        let probed_clone = probed.clone();

        let res = filter_hls_playlist_with_probe(
            &input,
            "https://vip.ffzy-play6.com/vod/index.m3u8",
            true,
            move |url| {
                probed_clone.lock().unwrap().push(url.path().to_string());
                std::future::ready(false)
            },
        )
        .await;
        assert_eq!(res.ad_count, 0);
        assert_eq!(res.playlist, input);
        assert_eq!(*probed.lock().unwrap(), vec!["/vod/unknown0.ts".to_string()]);
    }

    #[tokio::test]
    async fn removes_mid_roll_truncated_ad_in_fixed_duration_playlist() {
        let mut segs = Vec::new();
        for i in 0..10 {
            segs.push("#EXTINF:2.000000,".to_string());
            segs.push(format!("m1_{i}.ts"));
        }
        segs.push(DISCONTINUITY.into());
        for i in 0..8 {
            segs.push("#EXTINF:2.000000,".to_string());
            segs.push(format!("m2_{i}.ts"));
        }
        segs.push(DISCONTINUITY.into());
        segs.push(DISCONTINUITY.into());
        for i in 0..14 {
            segs.push("#EXTINF:2.000000,".to_string());
            segs.push(format!("ad_{i}.ts"));
        }
        segs.push("#EXTINF:1.280000,".into());
        segs.push("ad_end.ts".into());
        segs.push(DISCONTINUITY.into());
        for i in 0..10 {
            segs.push("#EXTINF:2.000000,".to_string());
            segs.push(format!("m3_{i}.ts"));
        }
        segs.push("#EXTINF:1.640000,".into());
        segs.push("m3_end.ts".into());

        let refs: Vec<&str> = segs.iter().map(String::as_str).collect();
        let input = make_playlist(&refs);
        let res = filter_hls_playlist_with_probe(&input, BASE, true, no_probe).await;
        assert_eq!(res.ad_count, 1);
        assert_eq!(res.cuts.len(), 1);
        assert!((res.cuts[0].start - 36.0).abs() < 1e-6);
        assert!((res.cuts[0].end - 65.28).abs() < 1e-6);
        assert!(!res.playlist.contains("ad_0.ts"));
        assert!(!res.playlist.contains("ad_end.ts"));
        assert!(res.playlist.contains("m2_0.ts"));
        assert!(res.playlist.contains("m3_end.ts"));
    }

    #[tokio::test]
    async fn removes_foreign_directory_ads_even_with_key_none() {
        let mut segs = Vec::new();
        segs.push("#EXT-X-KEY:METHOD=NONE".to_string());
        for i in 0..4 {
            segs.push("#EXTINF:3,".into());
            segs.push(format!("/20261009/AD_ID/hls/seg_{i}.ts"));
        }
        segs.push(DISCONTINUITY.into());
        segs.push("#EXT-X-KEY:METHOD=NONE".into());
        for i in 0..25 {
            segs.push("#EXTINF:5,".into());
            segs.push(format!("/20261207/MAIN_ID/hls/seg_{i}.ts"));
        }
        segs.push(DISCONTINUITY.into());
        segs.push("#EXT-X-KEY:METHOD=NONE".into());
        for i in 0..4 {
            segs.push("#EXTINF:3,".into());
            segs.push(format!("/20261009/AD_ID/hls/seg_{i}.ts"));
        }
        segs.push(DISCONTINUITY.into());
        segs.push("#EXT-X-KEY:METHOD=NONE".into());
        for i in 0..25 {
            segs.push("#EXTINF:5,".into());
            segs.push(format!("/20261207/MAIN_ID/hls/seg_{i}.ts"));
        }

        let refs: Vec<&str> = segs.iter().map(String::as_str).collect();
        let input = make_playlist(&refs);
        let res = filter_hls_playlist_with_probe(
            &input,
            "https://example.com/20261207/MAIN_ID/hls/index.m3u8",
            true,
            no_probe,
        )
        .await;
        assert_eq!(res.ad_count, 2);
        assert_eq!(
            res.cuts,
            vec![
                HlsTimeCut { start: 0.0, end: 12.0 },
                HlsTimeCut { start: 137.0, end: 149.0 }
            ]
        );
        assert!(!res.playlist.contains("/AD_ID/"));
        assert!(res.playlist.contains("/MAIN_ID/"));
    }
}
