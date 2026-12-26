# TVBox Desktop 页面设计模式规范（UI Patterns）

> 本文档完整盘点当前活跃 V2 前端（`web/src/`，共 8 个页面 + 4 个核心弹窗/浮层体系）的界面清单、信息层级、页面模式与交互规范，供开发新页面和改造现有页面时复用。文末附表记录仓库内 1.x 旧版 Electron 前端（`src/renderer/`）的 9 个页面对照。

---

## 1. 完整 UI 页面与全局浮层清单（V2 `web/src/`）

路由入口：`web/src/App.tsx`（`HashRouter`）；全局壳层固定挂载 `.ambient-bg`、`TopNav`、`#app-scroll-container`、`ConfirmModal`、`Toast`，以及保活的 `PlayerPage`。

| 编号 | 页面 / 浮层 | 路由 / 入口 | 源码文件 | 核心视觉元素 | 使用的公共组件 | 样式 / Token 来源 |
| --- | --- | --- | --- | --- | --- | --- |
| P1 | **首页 / 分类浏览**（含无源首次引导态） | `/`（根 Tab） | `web/src/pages/HomePage.tsx`、`web/src/pages/home/HomeHero.tsx` | 全宽沉浸式 Hero 轮播（横竖图自适应 + TMDB 剧照交叉淡入）、16:9 继续观看 4 列行、分类/子分类胶囊条、6 列 2:3 热门推荐海报墙；无源时整页居中毛玻璃引导卡 | `HomeHero`、`ContinueCard`、`VodCard`、`EmptyState`、`ScrollDock`、`AddSourceModal` | `theme.css`（`.hero-*`、`.continue-card`、`.poster-*`、`.poster-grid-6`、`.filter-pill`） |
| P2 | **聚合搜索 & 搜索结果** | `/search`（顶栏搜索按钮 / `Ctrl+K`） | `web/src/pages/SearchPage.tsx` | 720px 居中强玻璃大搜索胶囊、历史关键词胶囊行、2px 扫光并发进度条、站点过滤胶囊 + 排序分段条、6 列海报结果墙 | `VodCard`、`ScrollDock` | `theme.css`（`.search-capsule`、`.progress-bar-fill`、`.filter-pill`、`.seg-control`、`.poster-grid-6`） |
| P3 | **影视详情** | `/detail/:siteKey/:vodId` | `web/src/pages/DetailPage.tsx` | 540px 全宽微模糊氛围图、220px 2:3 前景海报、46px 片名 + 20px 评分 + 可展开 3 行简介 + 单行演职员、44px 三连行动按钮、网盘提醒横幅、分组线路卡、8 列多态选集网格 | `PosterImage` | `theme.css`（`.detail-backdrop*`、`.detail-poster`、`.detail-action-btn`、`.detail-line-card`、`.detail-ep-grid`、`.detail-ep-btn`、`.eq-bars`） |
| P4 | **独立播放页（保活）** | `/player/:siteKey/:vodId?line=&ep=` | `web/src/pages/PlayerPage.tsx` | 全视口锁高双栏工作区：左 ArtPlayer 画布 + 强玻璃底控条（下一集/原画转码切换/网速/弹幕/外部播放），右可折叠 340px 强玻璃选集与弹幕状态抽屉 | `DanmakuMatchModal` | `theme.css`（`.player-shell`、`.player-control-bar`、`.player-drawer`、`.player-ep-btn`、`.player-ctl-btn`、`.eq-bars`） |
| P5 | **收藏与历史** | `/library` / `/library?tab=recent`（根 Tab） | `web/src/pages/LibraryPage.tsx` | 页头 + 搜索框 + 收藏/历史分段切换 + 清空按钮；收藏态（来源筛选 + 排序 + 6 列 2:3 带取消按钮海报墙）；历史态（完播筛选 + 4 列 16:9 续播进度卡） | `VodCard`、`ContinueCard`、`EmptyState`、`SearchInput`、`ScrollDock`（调用 `ConfirmModal`） | `theme.css`（`.seg-control`、`.filter-pill`、`.poster-*`、`.continue-card`、`.poster-grid-6`） |
| P6 | **影视源管理** | `/sources`（根 Tab） | `web/src/pages/SourcesPage.tsx` | 页头 + 同步/导入/导出/添加动作栏、订阅源实色管理面板（状态徽章+操作组）、站点搜索与批量测速/启停条、全站点开关列表卡 | `AddSourceModal`、`SearchInput`、`ScrollDock`（调用 `ConfirmModal`） | `theme.css`（`.surface-solid`、`.settings-card`、`.settings-row`、`.apple-switch`、`.frosted-btn`） |
| P7 | **网盘账号工作台** | `/netdisk`（根 Tab） | `web/src/pages/NetdiskPage.tsx` | 页头 + 批量操作栏、3 栏全景状态指标条、4:8 主从工作台（左四大网盘选择卡+折叠预留区，右详情/容量/脱敏凭证/缓存清理或引导页）+ 独立扫码/手动鉴权弹窗 | `NetdiskAuthModal`（调用 `ConfirmModal`、`Toast`） | `theme.css`（`.surface-solid`、`.drive-selector`、`.modal-panel`、`.seg-control`、`.qr-scan-line`） |
| P8 | **设置** | `/settings`（顶栏齿轮按钮） | `web/src/pages/SettingsPage.tsx` | 左 176px 吸顶 6 项锚点胶囊导航 + 右 820px 六分组实色设置卡（外观/播放/弹幕含实时预览舞台/网盘缓存/网络/关于） | 调用 `ConfirmModal`、`Toast` | `theme.css`（`.anchor-item`、`.settings-card`、`.settings-row`、`.seg-control`、`.color-swatch`、`.apple-switch`、`.cinema-slider`、`.danmaku-stage`） |

### 全局常驻与业务浮层
- **顶部悬浮导航 `TopNav`**：全局常驻，4 种形态自动切换（Hero 透明白字 / 详情透明 / 常规毛玻璃 / 播放标题态）。
- **破坏性确认弹窗 `ConfirmModal`**：`z-[80]`，`role="alertdialog"`，默认聚焦「取消」，用于清空收藏/历史、删除订阅源、批量禁用站点、注销网盘、清理缓存、恢复默认设置。
- **添加/编辑订阅弹窗 `AddSourceModal`**：`z-[75]`，复用于首页无源态与影视源管理页。
- **弹幕匹配弹窗 `DanmakuMatchModal`**：`z-[75]`，从播放页底栏或抽屉底部触发。
- **网盘鉴权弹窗**：`z-[75]`，内联于 `NetdiskPage.tsx`，支持扫码轮询与手动密码框输入。
- **全局轻提示 `Toast`**：`z-[95]`，底部居中单行胶囊，2.4 秒自动消失。
- **悬浮滚动胶囊 `ScrollDock`**：`z-40`，复用于首页、搜索、收藏、影视源页（统一传 `subtle`）。

> **说明**：V2 首版按 `docs/v2-tauri-roadmap.md` 明确**不包含电视直播页面**；分类浏览已内嵌于首页「热门推荐」区块的分类/子分类胶囊条中，不单设独立分类路由。

---

## 2. 逐页布局与设计逻辑分析

### P1. 首页 `HomePage`
- **布局模式**：沉浸式全出血内容展示模式（`immersive` + `home-scroll-hidden`）。
- **信息层级动因**：用户启动桌面影院的第一诉求是「直接发现好片或继续上次观看」，因此首屏 `64vh`（`540–680px`）完全交由 Hero 轮播建立影院情绪，第二屏紧接「继续观看」（高频续播），第三屏展开「热门推荐 + 分类筛选」供深度浏览。
- **主要视觉焦点**：Hero 左下角 `36–52px` 白色主标题 + 纯白「立即播放 / 继续播放」实心胶囊；横图时全屏剧照漂移，竖图时右侧独立悬浮 `2:3` 精美海报成为右侧平衡重心。
- **内容模块组织**：
  1. `hero-wrapper`（Hero 轮播 + 底部居中圆点 + 右下角低调切源下拉）
  2. `继续观看`（有历史时展示最多 4 条 16:9 横卡 + 右侧「全部记录 →」）
  3. `热门推荐 / 分类片库`（标题+站点名 + 顶部分类胶囊 + 次级子分类胶囊 + 6 列 2:3 海报墙 + 分页「加载更多」）
  4. 无源首次引导态：替换为居中 520px 实色卡片，收敛至「添加影视源」与「导入推荐模板」两个直达行动。
- **共用模式**：6 列海报墙 `.poster-grid-6`、`.filter-pill`、`AddSourceModal`、`ScrollDock`、`useScrollMemory`。
- **页面专属设计**：隐藏滚动条（`.home-scroll-hidden`）、顶栏透明反白覆写（`.home-hero-top`）、Hero 横竖图智能分流舞台、模块级内存快照 `homeViewSnapshot`（回退首页零闪烁精确还原滚动位置）、卡片悬停双按钮（播放+详情）。

### P2. 聚合搜索页 `SearchPage`
- **布局模式**：标准浏览模式（`max-w-[1440px]` + 单页聚合搜索+结果一体）。
- **信息层级动因**：搜索页同时承担「输入入口」与「多站并发结果筛选」两重角色，将大号强玻璃搜索胶囊置顶居中，立刻聚焦输入；搜索启动后按「进度状态 → 2px 扫光条 → 站点过滤与排序 → 6 列海报墙」自上而下展开，实时承接 Rust 后端流式返回的 `search:progress`。
- **主要视觉焦点**：顶部 `52px` 高居中 `.search-capsule`（强调色放大镜图标）；出结果后焦点平滑下移至带站点标签的 `VodCard` 网格。
- **共用模式**：标准容器边距、`.filter-pill`、`.seg-control`（综合匹配 / 4K 优先 / 最新更新）、`.poster-grid-6`、`VodCard`、`ScrollDock`。
- **页面专属设计**：宽胶囊搜索框 `.search-capsule`、搜索历史直点胶囊与一键清空、并发进度条 `.progress-bar-fill.scanning`、搜索状态持久化于 Zustand `searchState`（离开进详情再返回时结果与筛选词不丢失）。

### P3. 影视详情页 `DetailPage`
- **布局模式**：沉浸式内容展示模式（`immersive` + `max-w-[1280px]` 内容收束）。
- **信息层级动因**：遵循 Apple TV / Infuse 详情页信息漏斗——先确认影片身份与口碑（海报 + 片名 + 评分 + 简介），再做主决策（续播/播放、收藏、外部播放），最后才展开技术性的线路分组与选集列表，避免大块表格压迫首屏。
- **主要视觉焦点**：左侧 `220×330px` 清晰前景海报与右侧 `46px` 片名、`44px` 强调色主播放按钮构成黄金首屏三角。
- **内容模块组织**：全宽 540px 氛围背景层 → 首屏双栏 Hero → 可选网盘登录提醒横幅 → 分割线 + 开放式「播放线路（网盘原画 / 在线线路分组）」 → 分割线 + 开放式「选集（定位续播 + 正倒序 + >40 集分段 + 8 列四态按钮网格）」。
- **共用模式**：`PosterImage`、`.filter-pill`（选集分段）、`.frosted-btn`、`.eq-bars`、`buildEpisodeGroups`。
- **页面专属设计**：全宽低模糊保留细节的背景层（`.detail-backdrop`）、开放式无边框线路与选集区、44px 大号行动按钮 `.detail-action-btn`、网盘/在线自动分组线路卡 `.detail-line-card`、选集四态（当前/已看/未看/不可用）、进入页强制 `scrollTop = 0`。

### P4. 独立播放页 `PlayerPage`
- **布局模式**：全视口锁高保活工作区（`no-scroll`，`100%` 视口高度，左右 Flex 分栏）。
- **信息层级动因**：观影时画布面积最大化是第一优先级，因此将选集、线路、弹幕状态收敛至可一键折叠的右侧 340px 玻璃抽屉，并在播放器正下方以极窄工具条承接高频辅助操作（下一集、原画/转码切换、实时网速、弹幕开关/匹配、外部播放）。
- **主要视觉焦点**：左侧黑色 ArtPlayer 视频舞台（支持全屏与网页全屏）；抽屉展开时当前集以强调色柔底 + `.eq-bars` 波形指示。
- **共用模式**：`buildEpisodeGroups`、`.eq-bars`、`DanmakuMatchModal`、强毛玻璃材质。
- **页面专属设计**：在 `App.tsx` 中条件保活挂载（跳子页自动暂停、返回自动续播）、`TopNav` 切换为 `.player-top` 显示片名与线路胶囊、网盘原画/转码流双向切换与 1.2s 无画面自动回退、`/stats/{token}` 每秒轮询网速胶囊。

### P5. 收藏与历史页 `LibraryPage`
- **布局模式**：标准浏览模式（`max-w-[1440px]`），双视图切换。
- **信息层级动因**：收藏偏「长期片单浏览」（强调封面识别与来源归类，复用 6 列 2:3 竖版海报墙），历史偏「进度续播回溯」（强调看到哪集、剩余多久，复用 4 列 16:9 横版进度卡）；通过页头分段控制器一键切换，共享统一搜索框与清空破坏性操作。
- **主要视觉焦点**：收藏视图为海报墙与悬停操作；历史视图为横版剧照、剩余时间文字与底部 `3px` 进度条。
- **共用模式**：标准页头 + `SearchInput` + `.seg-control` + `.filter-pill` + `.poster-grid-6` + `.continue-card` + `ConfirmModal` + `ScrollDock`。
- **页面专属设计**：URL 查询参数 `?tab=recent` 联动首页「全部记录 →」、收藏卡右上角快捷取消钮、历史卡左上角「已看完 / N 个来源」徽章与右上角快捷移除钮。

### P6. 影视源管理页 `SourcesPage`
- **布局模式**：标准工作台模式（`max-w-[1440px]`，上订阅源面板 + 下全站点列表）。
- **信息层级动因**：先管「配置来源（订阅）」，再管「具体站点（启停/测速/设首页源）」，上下两段用实色卡片清晰分层，保证高频开关和批量测速时的信息可读性。
- **主要视觉焦点**：顶部订阅源状态徽章（同步中/已连接/同步失败/待同步）与下方站点开关 `.apple-switch`、测速延迟（绿/红等宽字体）。
- **共用模式**：标准页头 + `.surface-solid` + `.settings-card`/`.settings-row` + `SearchInput` + `.apple-switch` + `AddSourceModal` + `ConfirmModal` + `ScrollDock`。
- **页面专属设计**：订阅配置 JSON 导出/导入、4 路并发批量测速带实时进度（`done/total`）、「当前首页源」标记与「设为首页源」快捷按钮。

### P7. 网盘账号工作台 `NetdiskPage`
- **布局模式**：标准工作台模式（`max-w-[1440px]`，顶部全景状态条 + 4:8 主从双栏）。
- **信息层级动因**：四大网盘各自包含登录态、空间配额、VIP 标识、脱敏凭证与防爆盘缓存目录，采用 Master-Detail 结构避免在卡片网格中堆砌过多字段与扫码区域；将扫码/手动授权剥离到独立模态弹窗，保持主面板静态克制。
- **主要视觉焦点**：顶部 3 列指标条建立全局健康认知；左侧选中态 `.drive-selector.selected`（强调色渐变底+光晕）与右侧 20px 粗体配额数字及主「扫码登录」按钮。
- **共用模式**：标准页头 + `.surface-solid` + `.modal-panel.surface-glass-strong` + `.seg-control` + `ConfirmModal`。
- **页面专属设计**：6 大平台品牌色方块头像、折叠式「预留扩展（天翼/115）」面板、独立二维码扫描光束动画 `.qr-scan-line` 与 2 秒轮询登录闭环、账号配置批量导入导出。

### P8. 设置页 `SettingsPage`
- **布局模式**：阅读型双栏锚点设置模式（`max-w-[1080px]`：左 `176px` Sticky 锚点导航 + 右 `820px` 六分组实色卡片）。
- **信息层级动因**：设置项横跨外观、播放、弹幕、网盘缓存、网络、关于 6 大维度，限制表单最大宽度至 `820px` 可保证左右标题与控件之间视线跳跃距离舒适，配合左侧滚动联动锚点实现长页快速定位。
- **主要视觉焦点**：外观色盘 `.color-swatch` 与弹幕分组内的 `92px` 深空实时弹幕预览舞台（`.danmaku-stage`）。
- **共用模式**：`.settings-card` / `.settings-row` + `.seg-control` + `.apple-switch` + `.cinema-slider` + `.cinema-input` + `ConfirmModal`。
- **页面专属设计**：`ScrollSpy` 左侧胶囊锚点联动、6 色圆点色盘（双环选中态）、实时 `requestAnimationFrame` 弹幕效果预览舞台、无独立「保存按钮」（开关/滑块/分段即时落盘，文本项行内独立「保存」按钮）。

---

## 3. 页面间共用设计模式（新页面复用模板）

开发新页面时，应首先归类到以下 4 套模板之一，严禁另起炉灶：

1. **模式 A：沉浸式展示页**（`HomePage`、`DetailPage`）
   - 路由进入 `isImmersive` 白名单，`#app-scroll-container` 铺满 `100vh`，顶栏透明叠加。
   - 顶部安排全宽视觉舞台（Hero 或 Backdrop），下方通过渐变遮罩无缝过渡到内容区。
2. **模式 B：标准浏览 / 工作台页**（`SearchPage`、`LibraryPage`、`SourcesPage`、`NetdiskPage`）
   - 外框统一：`max-w-[1440px] mx-auto px-6 sm:px-10 pt-8 pb-24`。
   - 页头统一：左侧 `h1`（`text-[28px] sm:text-[30px] font-bold tracking-tight`）+ `13.5px` 次级描述，右侧水平操作组（`SearchInput` / `.seg-control` / `.frosted-btn`）。
   - 主体采用 `.poster-grid-6`（海报）或 `.surface-solid` / `.settings-card`（管理列表），右下角挂 `<ScrollDock subtle />`，挂载 `useScrollMemory('<pageKey>')`。
3. **模式 C：阅读型锚点配置页**（`SettingsPage`）
   - 外框 `max-w-[1080px]`，左 `176px` Sticky `.anchor-item` + 右 `max-w-[820px]` 分组 `.settings-card`（间距 `var(--group-gap)`）。
4. **模式 D：全视口专业工作区**（`PlayerPage`）
   - `#app-scroll-container` 加 `.no-scroll`，内容区锁死 `height: 100%`，内部局部滚动，使用强毛玻璃面板承载辅助抽屉与控制条。

---

## 4. 页面专属设计保留清单（有意差异，勿强行抹平）

以下差异经过业务验证，属于有意为之的设计特色，规范化时应予以保留：
- **首页隐藏滚动条 & Hero 顶栏反白**：保持全宽影院封面边缘干净无滚动条侵占。
- **首页无 `max-w-[1440px]` 限制**：在大屏下让 Hero 与 6 列海报墙铺满视口（`px-10 lg:px-14`），增强桌面端影院纵深感。
- **详情页内容宽度 `1280px` & 开放式无框选集区**：收束阅读与扫描视线，避免大卡片割裂沉浸氛围。
- **设置页宽度 `1080px / 820px` & 左侧锚点**：保证表单行「左文案—右控件」不过宽失焦。
- **播放页保活挂载 & 340px 折叠抽屉**：保证切页查阅信息不中断当前加载好的视频流。

---

## 5. 跨页面交互规范

- **导航与返回**：4 个根 Tab（`/`、`/library`、`/sources`、`/netdisk`）不显示返回键且切换时会销毁保活播放器；所有子页（`/search`、`/detail/*`、`/player/*`、`/settings`）在顶栏左侧显示返回圆钮并响应 `Alt+←`。
- **滚动记忆**：所有主浏览与管理页使用 `useScrollMemory(key, ready?)`；`DetailPage` 例外，每次切换影片通过 `useLayoutEffect` 强制回顶。
- **破坏性操作与提示**：所有清空、删除、批量禁用、注销、重置操作一律走 `openConfirm({ danger: true })` 二次确认；操作完成/失败统一经 `showToast(...)` 给出 2.4 秒单行反馈。
- **弹窗关闭一致性**：所有模态弹窗与下拉菜单均需同时支持「点击外部/遮罩关闭」与「按 `Esc` 键关闭」。

---

## 6. 附：仓库内 1.x 旧版 Electron 页面清单对照（`src/renderer/`）

> 以下 9 个页面属于仓库内保留的 1.x 旧版前端（纯白极简 + 左侧 208px 折叠边栏 + 56px 顶栏），仅在维护 1.x 时参考：
> 1. `Home.tsx`（首页 + `App.tsx` 内联 `FirstRun`）
> 2. `Search.tsx`（聚合搜索 + 分类浏览目录）
> 3. `Detail.tsx`（影片详情）
> 4. `Player.tsx`（内置播放器 + 全屏浮层）
> 5. `Live.tsx`（电视直播，**V2 首版已移除**）
> 6. `Library.tsx`（收藏与观看历史）
> 7. `Sites.tsx`（影视源站点列表，V2 合并订阅管理更名为 `SourcesPage.tsx`）
> 8. `Netdisk.tsx`（网盘账号网格卡 + `QrLoginModal.tsx`）
> 9. `Settings.tsx`（标签页式设置：订阅源 / 通用 / 播放 / 弹幕 / 关于）
