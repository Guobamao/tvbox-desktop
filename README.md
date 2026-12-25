# TVBox Desktop

[![Version](https://img.shields.io/badge/version-v2.0.0-2563EB)](CHANGELOG.md)
[![License](https://img.shields.io/badge/license-MIT-16A34A)](LICENSE)

现代影院级 Windows 桌面影视聚合客户端（**Rust + Tauri 2 + React 19 / Tailwind CSS v4**）。兼容 TVBox 配置订阅与原生 4K 网盘蜘蛛源，提供 Apple TV / Infuse 风格视觉体验、原画直连、内置多平台弹幕与沉浸式播放器。

> 本仓库最初基于 [hgtuj5688/tvbox-desktop](https://github.com/hgtuj5688/tvbox-desktop) 二次开发，并在 `v2.0.0` 完成 Rust + Tauri 2 全量重构。

![首页](docs/shots/home1.png)

| 项目 | 说明 |
| --- | --- |
| **技术栈** | Tauri 2 · Rust (`axum` / `reqwest` + `rustls` / `tokio`) · React 19 · TypeScript · Tailwind CSS v4 · Zustand · ArtPlayer + hls.js |
| **形态** | 绿色便携，配置与缓存均落在程序同级 `data/` 目录（兼容 1.x JSON 格式） |
| **变更记录** | 见 [CHANGELOG.md](CHANGELOG.md) |
| **设计规范** | 见 [docs/design-system.md](docs/design-system.md) · [docs/ui-patterns.md](docs/ui-patterns.md) · [docs/design-tokens.md](docs/design-tokens.md) |
| **许可证** | [MIT](LICENSE) |

---

## 核心特性

- **原生 4K 网盘直连与防爆盘**
  - 支持 **夸克网盘 / UC 网盘 / 阿里云盘 / 百度网盘** 扫码或手动凭证登录，支持配置导入/导出与启动静默巡检。
  - 详情页只读列目录（零转存）；点播单集时按需转存到 `/TVBoxDesktop_Cache` 并按 FIFO 自动清理。
  - 内嵌播放优先拉取 **4K 原画流**（本地 `axum` HTTP 代理透传请求头、支持 Range 与多连接分片预读加速），解码不兼容时自动回退官方转码流；同时支持一键唤起外部播放器（PotPlayer / mpv / VLC 等）。
- **内置多平台弹幕与自定义 API**
  - 默认开启内置直连弹幕，支持 **腾讯视频、B 站、爱奇艺**（含优酷兜底），也支持在设置页接入自定义弹幕 API 并一键测速。
  - 播放页抽屉提供不透明度、字号、显示区域、滚动速度、防重叠轨道实时调节与手动跨平台匹配。
- **沉浸式播放器**
  - 基于 ArtPlayer + hls.js，深色毛玻璃悬浮控制栏与低干扰 HUD；左上角实时展示视频分辨率与传输速率（兼容网盘直连与 HLS 分片速率）。
  - 进度条支持点击、拖动、缓冲/播放分轨与真实视频帧缩略图预览。
  - 支持 `Space` 播放/暂停、`←/→` 快退/快进、**长按 `→` 临时 `3x` 倍速**（松开恢复原速，支持暂停态临时播放）、`↑/↓` 与**鼠标滚轮调音量**（左下角滑块悬停/拖动气泡 + 防闪烁中央 OSD）、双击全屏、`Esc` 逐层关闭。
  - 右侧主题自适应毛玻璃抽屉整合「选集（季切换 / 40 集分组 / 正倒序）」「弹幕」「播放线路」。
- **全局命令面板与统一体验**
  - 随时按 `Ctrl+K` 唤起居中毛玻璃命令面板，支持检索**影片、页面、设置项与影视源**（键盘上下选择、高亮、回车执行、`Esc` 关闭）。
  - 顶栏支持窗口态双击最大化/还原、主 Tab 平滑滑块与 Liquid Glass 按住拖动切换、以及首页/详情页滚动 GPU `opacity` 连续渐变。
  - 全局语义 Toast 去重（播放页自动避让底部控制栏）、统一 `EmptyState` 空状态、浅色 / 深色 / 跟随系统三态主题、6 色强调色与三档界面密度。
- **多协议影视源与聚合搜索**
  - 支持标准 TVBox 订阅、`netdisk_spider`（`wogg` / `fishcloud` 多域名故障切换）、`t4`、苹果 CMS（`cms`/`api`）及网页规则站（`html`）。
  - 并发聚合搜索、实时进度条、站点筛选、4K 优先/最新排序与搜索历史；跨路由保持滚动位置与首页视图快照。

---

## 界面预览

| 首页推荐与分类 | 聚合搜索 |
| --- | --- |
| ![首页推荐与分类](docs/shots/home2.png) | ![聚合搜索](docs/shots/search.png) |

| 影片详情 | 沉浸式播放器 |
| --- | --- |
| ![影片详情](docs/shots/detail.png) | ![沉浸式播放器](docs/shots/player1.png) |

| 我的收藏 | 观看历史 |
| --- | --- |
| ![我的收藏](docs/shots/library.png) | ![观看历史](docs/shots/history.png) |

| 影视源管理 | 网盘账号 |
| --- | --- |
| ![影视源管理](docs/shots/source.png) | ![网盘账号](docs/shots/netdisk.png) |

| 系统设置 |
| --- |
| ![系统设置](docs/shots/settings.png) |

---

## 开发与构建

### 环境要求
- Node.js 22+ 与 npm
- Rust 工具链（`rustup` / `cargo`，用于编译 `src-tauri/`）

### 常用命令

```bash
npm install                                          # 安装前端依赖
npm run v2:dev                                       # 启动前端 Vite 开发服务 (http://127.0.0.1:5173)
npm run v2:typecheck                                 # 前端 TypeScript 类型检查
npm run v2:build                                     # 构建前端静态产物至 dist/
npm run v2:selftest                                  # 运行零依赖前端 CDP 回归自检（Mock IPC + Chrome/Edge）
cargo test --manifest-path src-tauri/Cargo.toml      # 运行 Rust 后端单元测试
```

---

## 目录结构

```text
src-tauri/
  Cargo.toml               Rust 依赖与版本号
  tauri.conf.json          Tauri 2 应用配置、窗口与打包配置
  capabilities/            窗口与系统权限配置
  icons/                   应用图标
  src/                     lib.rs / proxy.rs / hls_ads.rs / netdisk / danmaku / cms / spider / store 等
web/
  index.html               前端入口
  src/
    api/tauri.ts           Tauri IPC 与窗口控制封装
    store/appStore.ts      Zustand 全局状态（设置、片库、源、Toast、命令面板）
    pages/                 Home / Search / Detail / Player / Library / Sources / Netdisk / Settings
    components/            TopNav / CommandPalette / EmptyState / Toast / ConfirmModal / VodCard / PosterImage 等
    styles/theme.css       全局设计 Token、三级材质与三态主题样式
    utils/                 media.ts / useScrollMemory.ts
scripts/
  v2-selftest.mjs          零依赖前端 CDP 端到端回归自检
  make-icon.mjs            图标生成脚本
docs/                      设计系统规范、页面模式、设计 Token 与一致性审计文档
build/                     NSIS 安装脚本与图标资源
```

---

## 数据目录

便携模式下，所有用户数据保存在程序同级 `data/` 中（开发环境为仓库根目录 `data/`）：

```text
data/
  settings.json            应用、主题、弹幕与网盘缓存设置
  sources.json             已添加的配置源
  sites.json               影视源启用状态与覆盖配置
  netdisk.json             网盘账号登录凭证（本地保存，切勿泄露）
  history.json             观看历史
  favorites.json           收藏列表
```

---

## 已知限制与免责声明

- 依赖安卓 jar/dex 的 Java Spider（`type: 0`）无法在桌面端直接运行，界面会自动标记为「暂不支持」。
- 天翼云盘与 115 网盘目前为「预留扩展 / 暂未开放」状态。
- 本项目**仅为一个桌面端播放器与聚合浏览工具**，不提供、不托管、不存储任何影视内容；所有数据均由使用者自行添加的第三方订阅源或个人网盘账号实时获取。
- 请仅将本项目用于学习 Rust / Tauri / React 桌面应用开发，遵守当地法律法规。
