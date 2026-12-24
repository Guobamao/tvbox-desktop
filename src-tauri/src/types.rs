//! 共享领域模型定义，与前端 `src/shared/types.ts` 及 1.x JSON 格式保持字段对齐

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

/// 站点协议类型（兼容 TVBox 数字编号与扩展字符串标识）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum SiteType {
    /// 传统数字类型：`0` 蜘蛛，`1` 网页规则，`2` 未知，`3` 苹果CMS，`4` JSON API
    Code(u8),
    /// 扩展类型：`netdisk_spider`、`js_spider`、`t4`
    Kind(String),
}

impl SiteType {
    /// 判断是否为苹果CMS 或 JSON API 站点
    pub fn is_cms(&self) -> bool {
        matches!(self, Self::Code(3) | Self::Code(4))
    }

    /// 判断是否为网页规则站点
    pub fn is_html(&self) -> bool {
        matches!(self, Self::Code(1))
    }

    /// 判断是否为内置蜘蛛或 T4 协议站点
    pub fn is_spider(&self) -> bool {
        matches!(self, Self::Kind(k) if k == "netdisk_spider" || k == "js_spider" || k == "t4")
    }

    /// 判断是否为 T4 远程协议站点
    pub fn is_t4(&self) -> bool {
        matches!(self, Self::Kind(k) if k == "t4")
    }

    /// 返回规范化类型字符串（仅扩展类型）
    pub fn kind_str(&self) -> Option<&str> {
        match self {
            Self::Kind(k) => Some(k.as_str()),
            Self::Code(_) => None,
        }
    }
}

/// 网页规则站的 CSS 选择器与取值表达式集合
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HtmlRules {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub list: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pic: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remarks: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub search: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail_content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub play_list: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub play_item: Option<String>,
}

/// 站点卡片样式提示
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SiteStyle {
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub style_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ratio: Option<f64>,
}

/// 归一化后的影视站点定义
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Site {
    pub key: String,
    pub name: String,
    #[serde(rename = "type")]
    pub site_type: SiteType,
    pub api: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ext: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jar: Option<String>,
    #[serde(default = "default_true")]
    pub searchable: bool,
    #[serde(default = "default_true")]
    pub quick_search: bool,
    #[serde(default)]
    pub filterable: bool,
    #[serde(default = "default_one")]
    pub player_type: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub categories: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<SiteStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub header: Option<HashMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timeout: Option<u64>,
    pub source_id: String,
    pub source_name: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rules: Option<HtmlRules>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spider_template: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sites: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_site: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub health: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsupported: Option<String>,
}

fn default_true() -> bool {
    true
}

fn default_one() -> u32 {
    1
}

/// 外部解析接口配置条目
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParseItem {
    pub name: String,
    #[serde(rename = "type")]
    pub parse_type: u32,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ext: Option<Value>,
}

/// 直播源配置条目
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LiveSource {
    pub name: String,
    #[serde(rename = "type")]
    pub live_type: Value,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub epg: Option<String>,
}

/// 配置源中按域名通配符注入的请求头规则
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConfigHeaderRule {
    pub host: String,
    pub header: HashMap<String, String>,
}

/// 单个配置订阅源元数据与缓存状态
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigSource {
    pub id: String,
    pub name: String,
    pub url: String,
    pub kind: String,
    pub enabled: bool,
    pub last_sync: u64,
    pub site_count: usize,
    pub live_count: usize,
    pub parse_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw: Option<Value>,
}

/// 归一化后的整份配置解析结果
#[derive(Debug, Clone)]
pub struct ParsedConfig {
    pub name: String,
    pub notice: Option<String>,
    pub sites: Vec<Site>,
    pub parses: Vec<ParseItem>,
    pub lives: Vec<LiveSource>,
    pub flags: Vec<String>,
    pub headers: Vec<ConfigHeaderRule>,
    pub raw: Value,
}

/// 内置订阅模板对外展示信息
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourcePresetInfo {
    pub id: String,
    pub name: String,
    pub desc: String,
    pub site_count: usize,
    pub live_count: usize,
}

/// 站点或解析接口连通性测试结果
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TestResult {
    pub ok: bool,
    pub ms: u64,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample: Option<String>,
}

/// 归一化后的影片列表条目（与 1.x `vod_*` 字段命名一致）
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Vod {
    pub vod_id: String,
    pub vod_name: String,
    pub vod_pic: String,
    pub vod_remarks: String,
    pub vod_year: String,
    pub vod_area: String,
    pub vod_actor: String,
    pub vod_director: String,
    pub type_name: String,
    pub vod_score: String,
    #[serde(rename = "siteKey")]
    pub site_key: String,
    #[serde(rename = "siteName")]
    pub site_name: String,
    #[serde(rename = "sourceId")]
    pub source_id: String,
}

/// 单个剧集条目
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Episode {
    pub name: String,
    pub url: String,
    pub index: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<NetdiskProviderId>,
}

/// 单个播放线路及其剧集列表
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Line {
    pub name: String,
    pub episodes: Vec<Episode>,
}

/// 影片详情（含简介、线路与网盘提示）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VodDetail {
    pub vod_id: String,
    pub vod_name: String,
    pub vod_pic: String,
    pub vod_remarks: String,
    pub vod_year: String,
    pub vod_area: String,
    pub vod_actor: String,
    pub vod_director: String,
    pub type_name: String,
    pub vod_score: String,
    pub vod_content: String,
    #[serde(rename = "siteKey")]
    pub site_key: String,
    #[serde(rename = "siteName")]
    pub site_name: String,
    #[serde(rename = "sourceId")]
    pub source_id: String,
    pub lines: Vec<Line>,
    #[serde(rename = "netdiskNotices", default, skip_serializing_if = "Option::is_none")]
    pub netdisk_notices: Option<Vec<String>>,
}

/// 单站点的搜索或分类抓取结果
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteSearchResult {
    pub site_key: String,
    pub site_name: String,
    pub ok: bool,
    pub ms: u64,
    pub message: String,
    pub list: Vec<Vod>,
}

/// 聚合搜索进度事件载荷
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchProgress {
    pub wd: String,
    pub done: usize,
    pub total: usize,
    pub result: SiteSearchResult,
}

/// 聚合搜索完整响应
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SearchResponse {
    pub wd: String,
    pub ms: u64,
    pub total: usize,
    pub results: Vec<SiteSearchResult>,
}

/// 聚合搜索可选参数
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    #[serde(default)]
    pub sites: Option<Vec<String>>,
    #[serde(default)]
    pub limit_per_site: Option<usize>,
    #[serde(default)]
    pub concurrency: Option<usize>,
}

/// 站点原始分类节点
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SiteClass {
    pub id: String,
    pub name: String,
    pub pid: String,
}

/// 某子分类下某站点对应的叶子分类 ID 集合
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategorySiteIds {
    pub site_key: String,
    pub site_name: String,
    pub type_ids: Vec<String>,
}

/// 归并后的子分类
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CategorySub {
    pub name: String,
    pub sites: Vec<CategorySiteIds>,
}

/// 顶级分类大类及其子分类列表
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CategoryBucket {
    pub name: String,
    pub subs: Vec<CategorySub>,
}

/// 分类浏览单页结果
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryPage {
    pub page: usize,
    pub page_count: usize,
    pub bucket: String,
    pub sub: String,
    pub results: Vec<SiteSearchResult>,
}

/// 首页单个推荐内容位
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeSection {
    pub key: String,
    pub title: String,
    pub origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub site_name: Option<String>,
    pub items: Vec<Vod>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 检测到的本机外部播放器信息
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlayerInfo {
    pub name: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

/// 播放地址解析结果
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseResult {
    pub ok: bool,
    pub url: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headers: Option<HashMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// 弹幕来源标识
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DanmakuSource {
    Dandan,
    Tencent,
    Bilibili,
    Iqiyi,
    Youku,
}

impl DanmakuSource {
    /// 返回弹幕来源的中文展示名
    pub fn label(self) -> &'static str {
        match self {
            Self::Dandan => "自定义弹幕源",
            Self::Tencent => "腾讯视频",
            Self::Bilibili => "哔哩哔哩",
            Self::Iqiyi => "爱奇艺",
            Self::Youku => "优酷",
        }
    }
}

/// 单条标准弹幕数据
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DanmakuItem {
    pub text: String,
    pub time: f64,
    pub mode: u8,
    pub color: String,
}

/// 弹幕剧目下的单集选项
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DanmakuEpisodeOption {
    pub id: String,
    pub title: String,
    pub source: DanmakuSource,
}

/// 弹幕搜索命中的剧目选项
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DanmakuAnimeOption {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub r#type: Option<String>,
    pub source: DanmakuSource,
    pub episodes: Vec<DanmakuEpisodeOption>,
}

/// 弹幕加载结果
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DanmakuLoadResult {
    pub ok: bool,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anime_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub episode_id: Option<String>,
    pub items: Vec<DanmakuItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 网盘提供商标识
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NetdiskProviderId {
    Quark,
    Uc,
    Alipan,
    Baidu,
    Tianyi,
    Pan115,
}

impl NetdiskProviderId {
    /// 返回网盘标识对应的字符串名称
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Quark => "quark",
            Self::Uc => "uc",
            Self::Alipan => "alipan",
            Self::Baidu => "baidu",
            Self::Tianyi => "tianyi",
            Self::Pan115 => "pan115",
        }
    }

    /// 从字符串解析网盘标识
    pub fn from_id(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "quark" => Some(Self::Quark),
            "uc" => Some(Self::Uc),
            "alipan" | "aliyundrive" => Some(Self::Alipan),
            "baidu" => Some(Self::Baidu),
            "tianyi" => Some(Self::Tianyi),
            "pan115" | "115" => Some(Self::Pan115),
            _ => None,
        }
    }
}

/// 对外暴露的网盘账号脱敏状态
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskAccountStatus {
    pub provider: NetdiskProviderId,
    pub name: String,
    pub supported: bool,
    pub logged_in: bool,
    pub expired: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vip_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_hint: Option<String>,
    pub cache_dir_name: String,
    pub cache_file_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// 详情页解析网盘分享时生成的提示信息
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskShareNotice {
    pub provider: NetdiskProviderId,
    pub share_url: String,
    pub reason: String,
    pub message: String,
}

/// 对外暴露的扫码登录会话信息
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrLoginSession {
    pub session_id: String,
    pub provider: NetdiskProviderId,
    pub qr_url: String,
    pub qr_image_data_url: String,
    pub expires_at: u64,
}

/// 扫码登录轮询结果
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrPollResult {
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<NetdiskAccountStatus>,
}

/// 播放字幕轨道信息
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SubtitleTrack {
    pub name: String,
    pub url: String,
    pub format: String,
}

/// 对外返回的网盘单集解析结果（直链经本地代理转发，不暴露明文凭证）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NetdiskPlayResult {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcode_url: Option<String>,
    pub file_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_size: Option<u64>,
    pub format: String,
    pub provider: NetdiskProviderId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitles: Option<Vec<SubtitleTrack>>,
}
