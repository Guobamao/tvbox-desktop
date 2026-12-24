# TVBox Desktop 2.0（Rust + Tauri 2）架构迁移路线图

> 分支：`v2-tauri`（基于 `main` 的 1.x 稳定版本切出；1.x 继续在 `main` 维护，互不影响）。

## 1. 已对齐的核心决策

| 决策项 | 结论 |
| --- | --- |
| **核心驱动力** | 大幅减小安装包体积（`115 MB` → 约 `10–15 MB`）与常驻内存占用，并借机重构代码与界面 |
| **首版功能边界** | 支持 CMS / HTML / Wogg + FishCloud / T4 内置适配 + 四大网盘（夸克/UC/阿里/百度）+ 直播 + 弹幕 + M3U8 去广告；**首版砍掉外置 JS 蜘蛛（`js_spider`）**，后续如确有需求再评估 QuickJS |
| **播放器内核** | 沿用 **ArtPlayer + hls.js（WebView2）**；复杂编码（HEVC/MKV/杜比音轨）继续一键拉起本机外部播放器，代码层预留将来嵌入 `libmpv` 的抽象边界 |
| **数据兼容性** | 保持便携 `<exeDir>/data/` 目录与 1.x 的 JSON 数据格式（`settings.json`、`sources.json`、`sites.json`、`library.json`、`netdisk.json`）1:1 兼容，覆盖升级无缝保留订阅、收藏历史与网盘登录态 |
| **界面重设计** | 待 Tauri 2 骨架与核心后端跑通后，出几套视觉方案再拍板（继续完整兼容浅色 / 深色 / 跟随系统三态主题） |

## 2. 1.x → 2.0 关键架构映射

当前 `src/main` 共 42 个文件、约 11,351 行；迁移时按以下边界重组到 `src-tauri/src/`：

| 1.x（Electron / Node） | 2.0（Rust / Tauri 2） | 说明 |
| --- | --- | --- |
| `store.ts` / `settings.ts` / `library.ts` | `store.rs` / `settings.rs` / `library.rs` | 原子写（临时文件 + rename，注意 Windows `EPERM` 重试）兼容 1.x JSON |
| `http.ts` / `proxy.ts` | `http.rs` | `reqwest`（rustls），支持自定义请求头、代理与 GBK 解码（`encoding_rs`） |
| `localProxy.ts`（995 行） | `proxy.rs` + `hls_ads.rs` | `axum` 本地 HTTP 服务：统一转发防盗链图片、HLS、直播与网盘 `Range` 流（替代 Electron `session.webRequest`） |
| `config.ts` / `sources.ts` / `presets.ts` / `sites.ts` | `sources/` | 保持同步并发取消/版本戳逻辑与多域名容灾 |
| `cms.ts` / `htmlRules.ts` / `spiders/{wogg,fishcloud,t4,shareExtract}.ts` | `adapters/` | HTML 选择器用 `scraper`；**不包含 `jsRunner.ts`** |
| `search.ts` / `detail.ts` / `home.ts` / `category.ts` / `parse.ts` | `vod/` | 并发搜索通过 Tauri Event (`search:progress`) 推送进度 |
| `live.ts` / `liveHealth.ts` / `streamResolve.ts` | `live/` | 虎牙 / 抖音地址解析后统一走本地 `axum` 代理带 `Referer` |
| `danmaku.ts`（1,030 行） | `danmaku.rs` | 保留来源匹配、时间窗口分批与本地 XML 导入 |
| `netdisk/*.ts`（约 2,800 行） | `netdisk/` | 夸克 / UC / 阿里 / 百度二维码登录、转存、直链代理与缓存清理；**严禁日志泄露明文凭证** |
| `player.ts` / `updates.ts` | `player.rs` / `updates.rs` | 本机播放器探测/启动与 GitHub Release 检查 |
| `preload` + `ipc.ts` | Tauri `#[tauri::command]` + 前端适配层 | 保持与 `src/shared/types.ts` 对齐的强类型接口 |

## 3. 分阶段实施计划

- **Phase 0（当前）**：创建 `v2-tauri` 分支，搭好最小可运行 Tauri 2 骨架、便携 `data/` 路径解析与 `app_info` IPC 闭环。
- **Phase 1（数据与代理底座）**：迁入 `store`/`settings`/`library`/`http`/`axum` 本地代理与 M3U8 广告过滤（用 Rust `cargo test` 复刻 `hls-ads.test.mjs`）。
- **Phase 2（核心点播链路）**：迁入 `sources`/`sites`/CMS/HTML/Wogg+FishCloud/T4/`search`/`detail`/`home`/`category`/`parse`/`player`，打通搜索→详情→播放闭环。
- **Phase 3（直播、弹幕与网盘）**：迁入直播解析与体检、弹幕服务、四大网盘账号与防爆盘缓存。
- **Phase 4（新界面与测试）**：确定 2.0 视觉方案，接入新 React 19 前端（保留 ArtPlayer + hls.js 与 `libmpv` 扩展口），建立 Rust 单测 + WebDriver/Playwright 回归。
- **Phase 5（打包与发布）**：配置 NSIS 自定义脚本（覆盖升级/卸载保留安装目录 `data/`），对比安装包体积、冷启动与内存占用，发布 `v2.0.0`。

## 4. 关键风险与应对

1. **无 `session.webRequest`**：所有需要伪造 `Referer`/`Origin` 的外站海报与视频流**必须**经由本地 `axum` 代理重写请求头并补充 CORS。
2. **WebView2 视频编码差异**：H.264/AAC/HLS 原生支持；HEVC/EAC3/AC3/MKV 等依赖系统扩展，遇到不支持时明确引导外部播放器（后续可评估嵌入 `libmpv`）。
3. **Windows 原子写偶发 `EPERM`**：在 `store.rs` 的 `rename` 操作中加入短退避重试，避免防病毒或并发读写报错。
4. **测试体系重构**：现有 `scripts/selftest.mjs` 强依赖 Electron CDP，迁移阶段按模块补 `cargo test`，UI 阶段引入端到端测试。
