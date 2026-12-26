//! 本机外部播放器探测与安全拉起模块，支持常见安装路径、PATH 与 Windows 文件关联

use crate::settings::get_settings;
use crate::store::Store;
use crate::types::PlayerInfo;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;

/// 常见外部播放器默认候选列表（名称与常见相对安装路径）
const CANDIDATES: &[(&str, &[&str])] = &[
    (
        "PotPlayer",
        &[
            r"DAUM\PotPlayer\PotPlayerMini64.exe",
            r"DAUM\PotPlayer\PotPlayerMini.exe",
            r"PotPlayer\PotPlayerMini64.exe",
            r"PotPlayer\PotPlayerMini.exe",
        ],
    ),
    (
        "mpv",
        &[r"mpv\mpv.exe", r"mpv-player\mpv.exe", r"mpv.net\mpvnet.exe"],
    ),
    ("VLC", &[r"VideoLAN\VLC\vlc.exe"]),
    (
        "MPC-HC",
        &[
            r"MPC-HC\mpc-hc64.exe",
            r"MPC-HC64\mpc-hc64.exe",
            r"K-Lite Codec Pack\MPC-HC64\mpc-hc64.exe",
        ],
    ),
    ("MPC-BE", &[r"MPC-BE x64\mpc-be64.exe"]),
    ("KMPlayer", &[r"The KMPlayer\KMPlayer64.exe", r"KMPlayer\KMPlayer.exe"]),
    ("SMPlayer", &[r"SMPlayer\smplayer.exe"]),
];

/// 允许拉起外部播放器的协议白名单
const ALLOWED_SCHEMES: &[&str] = &["http://", "https://", "rtmp://", "rtsp://", "file://"];

/// 收集 Windows 常见程序安装根目录
fn install_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for key in ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "LOCALAPPDATA"] {
        if let Ok(val) = std::env::var(key) {
            if !val.is_empty() {
                roots.push(PathBuf::from(val));
            }
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.is_empty() {
            roots.push(PathBuf::from(local).join("Programs"));
        }
    }
    roots
}

/// 在环境变量 `PATH` 目录中查找指定可执行文件
fn find_on_path(exe_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(exe_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// 扫描本机常见安装目录与 `PATH`，并按偏好顺序返回已发现的播放器列表
pub fn detect_players(store: &Store) -> Vec<PlayerInfo> {
    let roots = install_roots();
    let mut found = Vec::new();
    let mut seen = HashSet::new();

    for &(name, rels) in CANDIDATES {
        let mut hit: Option<PathBuf> = None;
        for root in &roots {
            for rel in rels {
                let p = root.join(rel);
                if p.is_file() {
                    hit = Some(p);
                    break;
                }
            }
            if hit.is_some() {
                break;
            }
        }
        if hit.is_none() {
            for rel in rels {
                if let Some(exe_name) = Path::new(rel).file_name().and_then(|s| s.to_str()) {
                    if let Some(p) = find_on_path(exe_name) {
                        hit = Some(p);
                        break;
                    }
                }
            }
        }
        if let Some(path) = hit {
            let key = path.to_string_lossy().to_ascii_lowercase();
            if seen.insert(key) {
                found.push(PlayerInfo {
                    name: name.to_string(),
                    path: path.to_string_lossy().to_string(),
                    source: Some("scan".into()),
                });
            }
        }
    }

    let settings = get_settings(store);
    let prefer = settings.external_player.prefer;
    found.sort_by_key(|p| {
        prefer
            .iter()
            .position(|pref| pref.eq_ignore_ascii_case(&p.name))
            .unwrap_or(usize::MAX)
    });
    found
}

/// 校验播放地址协议是否位于安全白名单中
pub fn is_supported_play_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    ALLOWED_SCHEMES.iter().any(|scheme| lower.starts_with(scheme))
}

/// 校验并返回要启动的播放器路径：前端指定时仅允许匹配已配置命令或本机探测结果
fn resolve_player_exe(
    store: &Store,
    requested: Option<&str>,
    manual: &str,
) -> Result<String, String> {
    if let Some(req) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        if !manual.is_empty() && manual.eq_ignore_ascii_case(req) {
            return Ok(manual.to_string());
        }
        if let Some(hit) = detect_players(store)
            .into_iter()
            .find(|p| p.path.eq_ignore_ascii_case(req))
        {
            return Ok(hit.path);
        }
        return Err("指定的播放器不在可信列表中".to_string());
    }

    if !manual.is_empty() {
        Ok(manual.to_string())
    } else {
        detect_players(store)
            .into_iter()
            .next()
            .map(|p| p.path)
            .ok_or_else(|| "未检测到可用的本机播放器，请在设置中手动指定".to_string())
    }
}

/// 使用用户指定、配置或自动探测到的首个外部播放器拉起播放地址
pub fn open_in_player(
    store: &Store,
    url: &str,
    title: Option<&str>,
    player_path: Option<&str>,
) -> Result<String, String> {
    if !is_supported_play_url(url) {
        return Err("播放地址不是受支持的协议".to_string());
    }
    let settings = get_settings(store);
    let manual = settings.external_player.command.trim().to_string();
    let exe = resolve_player_exe(store, player_path, &manual)?;

    let mut args = Vec::new();
    let templates = if settings.external_player.args.is_empty() {
        vec!["{url}".to_string()]
    } else {
        settings.external_player.args
    };
    for tpl in templates {
        let val = tpl
            .replace("{url}", url)
            .replace("{title}", title.unwrap_or(""));
        args.push(val);
    }

    Command::new(&exe)
        .args(&args)
        .spawn()
        .map_err(|e| format!("启动外部播放器失败: {e}"))?;
    Ok(exe)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_external_player_url_schemes() {
        assert!(is_supported_play_url("https://cdn.example/a.m3u8"));
        assert!(is_supported_play_url("rtmp://live.example/app/s"));
        assert!(!is_supported_play_url("javascript:alert(1)"));
        assert!(!is_supported_play_url("cmd://whoami"));
    }

    #[test]
    fn rejects_untrusted_requested_player_path() {
        let temp = std::env::temp_dir().join(format!(
            "tvbox-player-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let store = Store::new(temp.clone());
        let res = resolve_player_exe(&store, Some(r"C:\Windows\System32\cmd.exe"), "");
        assert!(res.is_err());
        let ok = resolve_player_exe(&store, Some(r"C:\Tools\mpv.exe"), r"C:\Tools\mpv.exe");
        assert_eq!(ok.unwrap(), r"C:\Tools\mpv.exe");
        let _ = std::fs::remove_dir_all(temp);
    }
}
