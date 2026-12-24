//! 内置影视源推荐模板管理，将模板落盘至 `<data_dir>/presets/` 并注册为本地配置源

use crate::sources::SourceManager;
use crate::store::Store;
use crate::types::{ConfigSource, SourcePresetInfo};
use serde_json::{json, Value};
use std::path::Path;

/// 内置订阅模板定义
struct SourcePreset {
    id: &'static str,
    name: &'static str,
    desc: &'static str,
    site_count: usize,
    live_count: usize,
}

/// 生成内置 `netdisk-4k` 订阅模板 JSON 内容（与 1.x `presets.ts` 一致）
fn netdisk_4k_config() -> Value {
    json!({
        "format": "tvbox-desktop/1",
        "name": "内置影视源",
        "note": "内置 4K 网盘蜘蛛源与免登录直连采集源网盘站可在 ext.site 中配置多个备用域名自动切换；直连站无需登录网盘即可播放",
        "sites": [
            {
                "key": "wogg_4k", "name": "玩偶 4K", "type": "netdisk_spider", "api": "csp_Wogg",
                "searchable": 1, "quickSearch": 1, "filterable": 1,
                "ext": { "template": "wogg", "site": ["https://www.wogg.live", "https://woggpan.888484.xyz", "https://wogg.xxooo.cf"] }
            },
            {
                "key": "muou_4k", "name": "木偶 4K", "type": "netdisk_spider", "api": "csp_Muou",
                "searchable": 1, "quickSearch": 1, "filterable": 1,
                "ext": { "template": "fishcloud", "site": ["https://www.muoua.top", "https://333.333291.xyz", "https://666.666291.xyz", "https://123.666291.xyz"] }
            },
            {
                "key": "duoduo_4k", "name": "多多 4K", "type": "netdisk_spider", "api": "csp_Duoduo",
                "searchable": 1, "quickSearch": 1, "filterable": 1,
                "ext": { "template": "fishcloud", "site": ["https://tv.yydsys.top", "https://tv.214521.xyz", "https://tv.yydsys.cc"] }
            },
            {
                "key": "huajuan_4k", "name": "花卷 4K", "type": "netdisk_spider", "api": "csp_Huajuan",
                "searchable": 1, "quickSearch": 1, "filterable": 1,
                "ext": { "template": "fishcloud", "site": ["https://www.hjzhencai.top", "https://www.huanjuanwp.shop"] }
            },
            {
                "key": "huban_4k", "name": "虎斑 4K", "type": "netdisk_spider", "api": "csp_Huban",
                "searchable": 1, "quickSearch": 1, "filterable": 1,
                "ext": { "template": "fishcloud", "site": ["http://xhban.xyz", "http://38.76.197.172:16969"] }
            },
            {
                "key": "shayang_4k", "name": "傻样 4K", "type": "netdisk_spider", "api": "csp_Shayang",
                "searchable": 1, "quickSearch": 1, "filterable": 1,
                "ext": { "template": "fishcloud", "site": ["http://xsayang.fun", "http://38.76.197.172:12521"] }
            },
            {
                "key": "baling_4k", "name": "八零 4K", "type": "netdisk_spider", "api": "csp_Baling",
                "searchable": 1, "quickSearch": 1, "filterable": 1,
                "ext": { "template": "fishcloud", "site": ["https://woog.430520.xyz", "https://woog.nxog.eu.org", "https://ogkk.nxog.eu.org"] }
            },
            { "key": "ffzy_direct", "name": "非凡直连", "type": 3, "api": "https://api.ffzyapi.com/api.php/provide/vod", "searchable": 1, "quickSearch": 1, "filterable": 1 },
            { "key": "modu_direct", "name": "魔都直连", "type": 3, "api": "https://caiji.moduapi.cc/api.php/provide/vod", "searchable": 1, "quickSearch": 1, "filterable": 1 },
            { "key": "uku_direct", "name": "U酷直连", "type": 3, "api": "https://api.ukuapi88.com/api.php/provide/vod", "searchable": 1, "quickSearch": 1, "filterable": 1 },
            { "key": "hongniu_direct", "name": "红牛直连", "type": 3, "api": "https://www.hongniuzy2.com/api.php/provide/vod", "searchable": 1, "quickSearch": 1, "filterable": 1 },
            { "key": "haohua_direct", "name": "豪华直连", "type": 3, "api": "https://hhzyapi.com/api.php/provide/vod", "searchable": 1, "quickSearch": 1, "filterable": 1 }
        ],
        "lives": [],
        "tvboxDesktop": {
            "home": {
                "sections": [
                    { "title": "玩偶 4K · 推荐更新", "site": "wogg_4k" },
                    { "title": "木偶 4K · 推荐更新", "site": "muou_4k" },
                    { "title": "多多 4K · 推荐更新", "site": "duoduo_4k" }
                ]
            }
        }
    })
}

/// 内置可用模板列表
const PRESETS: &[SourcePreset] = &[SourcePreset {
    id: "netdisk-4k",
    name: "内置影视源",
    desc: "内置 7 个 4K 网盘源（需在「网盘账号」页扫码登录）与 5 个免登录直连 m3u8 源，支持多备用域名自动故障切换",
    site_count: 12,
    live_count: 0,
}];

/// 列出可供用户手动添加的内置订阅模板
pub fn list_presets() -> Vec<SourcePresetInfo> {
    PRESETS
        .iter()
        .map(|p| SourcePresetInfo {
            id: p.id.to_string(),
            name: p.name.to_string(),
            desc: p.desc.to_string(),
            site_count: p.site_count,
            live_count: p.live_count,
        })
        .collect()
}

/// 将指定内置模板写入数据目录并注册为本地配置源
pub async fn add_preset(
    sources: &SourceManager,
    store: &Store,
    id: &str,
) -> Result<ConfigSource, String> {
    let preset = PRESETS
        .iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "没有这个内置订阅模板".to_string())?;
    let dir = store.data_dir().join("presets");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("创建 presets 目录失败: {e}"))?;
    let file = dir.join(format!("{}.json", preset.id));
    let content = serde_json::to_string_pretty(&netdisk_4k_config())
        .map_err(|e| format!("序列化预设模板失败: {e}"))?;
    tokio::fs::write(&file, content)
        .await
        .map_err(|e| format!("写入预设文件失败: {e}"))?;

    let url = file.to_string_lossy().to_string();
    if sources.list().await.iter().any(|s| s.url == url) {
        return Err("这个订阅模板已经添加过了".to_string());
    }
    sources
        .add(store, Some(preset.name.to_string()), url, Some("file".into()))
        .await
}

/// 同步本地内置模板时用最新模板内容覆盖磁盘文件
pub async fn refresh_preset_file(data_dir: &Path, url: &str) {
    let dir = data_dir.join("presets");
    let norm = url.to_ascii_lowercase();
    let Some(preset) = PRESETS
        .iter()
        .find(|p| dir.join(format!("{}.json", p.id)).to_string_lossy().to_ascii_lowercase() == norm)
    else {
        return;
    };
    let _ = tokio::fs::create_dir_all(&dir).await;
    if let Ok(content) = serde_json::to_string_pretty(&netdisk_4k_config()) {
        let _ = tokio::fs::write(dir.join(format!("{}.json", preset.id)), content).await;
    }
}
