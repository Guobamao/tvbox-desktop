# TVBox Desktop 设计系统规范（Design System）

> 本文档基于当前仓库活跃分支 `v2-tauri` 的真实前端源码逆向提炼，覆盖 `web/src/` 全部 8 个页面、9 个公共组件与核心样式体系 `web/src/styles/theme.css`。
>
> **双代前端边界声明**：仓库同时保留 Electron 1.x 旧版前端（`src/renderer/`，「纯白极简 + 左侧边栏」体系）与当前主线 Tauri 2.0 前端（`web/`，「Apple TV / Infuse 影院级玻璃态 + 顶部悬浮导航」体系）。**本设计系统以当前主线 `web/` 为唯一活跃规范**；如无明确要求维护 1.x，严禁混用 `src/renderer/src/styles/tokens.css` 的类名或变量。

---

## 1. 项目整体设计定位

- **产品定位**：面向 Windows 桌面端（Tauri 2 + React 19 + Tailwind CSS v4 + ArtPlayer）的现代影院级影视聚合客户端，支持多源点播、4K 网盘原画直连、多平台弹幕与外部播放器接续。
- **核心设计理念**：**内容为先、材质分层、克制强调、桌面原生感**。
  - 浏览与详情场景以影视海报和剧照为绝对视觉主角，通过弱化 chrome（无边框透明顶栏、渐隐遮罩、低饱和背景）突出画面氛围。
  - 管理与设置场景切换为高清晰度的实色卡片与规律列表，保证信息扫描效率和操作确定性。
  - 全局仅保留单一动态强调色（`--accent`，支持 6 组预设色盘实时切换），在深色影院、浅色清透、跟随系统三态下维持统一识别度。

---

## 2. 视觉风格关键词与可执行风格描述

### 视觉关键词
- **影院沉浸（Cinema-First）**：深炭黑底色（`#0B0D12`）与浅雾灰底色（`#F5F6F8`）搭配顶部微弱环境光晕（`--ambient-glow`），首页与详情页采用全出血背景舞台。
- **Apple TV / Infuse 式三级材质分层**：严格区分「强毛玻璃悬浮层」「轻毛玻璃辅助层」「实色内容承载层」，避免整页无差别模糊导致层次混乱。
- **胶囊化微交互（Pill-Centric Controls）**：导航分段条、搜索胶囊、操作按钮、筛选标签、开关与状态徽章高度采用全圆角（`9999px`）设计，形成圆润流畅的桌面触感。
- **克制的动态反馈**：统一使用类 Apple 缓动曲线 `cubic-bezier(0.22, 1, 0.36, 1)`，克制位移与缩放（如封面 `scale(1.045)`、按钮按压 `scale(0.98)`），并完整尊重 `prefers-reduced-motion`。

### 可执行风格描述
> TVBox Desktop V2 采用 **Apple TV / Infuse 启发的现代桌面影院设计语言**：以深邃蓝灰暗色（`#0B0D12`）与清透冷灰浅色（`#F5F6F8`）为双态画布，顶部悬浮 60px 无边框导航栏集成居中胶囊分段切换与右侧窗口控制。信息密度按页面职能分级——首页与详情页低密度、大留白、高视觉张力，突出 2:3 竖版海报与 16:9 横版续播剧照；搜索、收藏、影视源、网盘与设置页采用中等密度规整网格或分组实色卡片，辅以单行精简元信息与胶囊筛选控件。界面严格遵循三级材质层级（强玻璃用于弹窗/导航/播放器控制条，轻玻璃用于 Toast/悬浮滚动胶囊，实色用于业务卡片与表单），以用户可选的单色强调色（默认冰蓝 `#3B82F6`）标记主操作、激活态与进度条，所有过渡围绕 `150ms–250ms` 的柔顺减速曲线展开。

---

## 3. 全局色彩系统

完整 Token 数值与逐项出处见 `docs/design-tokens.md`，本节按用途定义使用规范（来源：`web/src/styles/theme.css`、`web/src/utils/media.ts`）。

### 3.1 基础表面与背景层级

| 用途 | 深色主题（`[data-theme="dark"]`） | 浅色主题（`[data-theme="light"]`） | CSS Variable |
| --- | --- | --- | --- |
| 页面主背景 | `#0B0D12` | `#F5F6F8` | `--bg-main` |
| 播放器工作区背景 | `#07090D` | `#F5F6F8` | `--bg-player` |
| 实色卡片背景 | `#141821` | `#FFFFFF` | `--bg-card` |
| 半透明卡片背景 | `rgba(20, 24, 33, 0.84)` | `rgba(255, 255, 255, 0.88)` | `--bg-card-glass` |
| 卡片内嵌子区块 | `rgba(11, 13, 18, 0.52)` | `rgba(245, 246, 248, 0.85)` | `--bg-subcard` |
| 强玻璃悬浮层 | `rgba(16, 20, 29, 0.86)` | `rgba(255, 255, 255, 0.88)` | `--glass-strong` |
| 轻玻璃浮层 | `rgba(20, 24, 33, 0.90)` | `rgba(255, 255, 255, 0.94)` | `--glass-light` |
| 弹窗遮罩层 | `rgba(6, 8, 12, 0.62)` | `rgba(15, 23, 42, 0.42)` | `--backdrop-scrim` |
| 顶部环境光晕 | 顶部居中 10% 强调色径向渐变 | 顶部居中 6% 强调色径向渐变 | `--ambient-glow` |

### 3.2 动态强调色（6 组预设色盘）

默认强调色为 **冰蓝 `#3B82F6`**，由 `web/src/store/appStore.ts`（`applyVisualTheme`）动态写入 `--accent`、`--accent-rgb`、`--accent-text`，并自动派生 `--accent-soft`（16%）、`--accent-border`（42%）、`--accent-glow`（34%）。

| 名称 | 主色 `--accent` | RGB `--accent-rgb` | 深色模式文字 `--accent-text` | 浅色模式文字 `--accent-text` |
| --- | --- | --- | --- | --- |
| 冰蓝（默认） | `#3B82F6` | `59, 130, 246` | `#60A5FA` | `#3B82F6` |
| 极光靛 | `#6366F1` | `99, 102, 241` | `#818CF8` | `#6366F1` |
| 青岚 | `#0EA5E9` | `14, 165, 233` | `#38BDF8` | `#0EA5E9` |
| 翠玉 | `#10B981` | `16, 185, 129` | `#34D399` | `#10B981` |
| 琥珀 | `#F59E0B` | `245, 158, 11` | `#FBBF24` | `#F59E0B` |
| 绯红 | `#F43F5E` | `244, 63, 94` | `#FB7185` | `#F43F5E` |

### 3.3 文字、边框与交互底色

| 用途 | 深色主题 | 浅色主题 | CSS Variable |
| --- | --- | --- | --- |
| 主文字 | `#F8FAFC` | `#0F172A` | `--text-primary` |
| 次级文字 | `#94A3B8` | `#64748B` | `--text-secondary` |
| 弱化 / 辅助文字 | `#64748B` | `#94A3B8` | `--text-muted` |
| 禁用态 | 通过 `opacity: 0.36–0.45` 表达 | 通过 `opacity: 0.36–0.45` 表达 | 无独立变量 |
| 常规边框 | `rgba(255, 255, 255, 0.08)` | `rgba(15, 23, 42, 0.08)` | `--border-subtle` |
| 强化 / 悬停边框 | `rgba(255, 255, 255, 0.16)` | `rgba(15, 23, 42, 0.16)` | `--border-strong` |
| 列表分割线 | `rgba(255, 255, 255, 0.06)` | `rgba(15, 23, 42, 0.06)` | `--divider` |

### 3.4 语义状态色（当前未 Token 化，需保持审慎一致）

> **现状提示**：`web/src/styles/theme.css` 尚未定义 `--success` / `--warn` / `--danger` 变量，当前页面中直接使用内联色值或 Tailwind 色阶（详见 `docs/design-audit.md` #1）。新开发需记录现状并在未来统一 Token 化：

| 语义 | 当前实际使用色值 | 常见场景 | 代码来源 |
| --- | --- | --- | --- |
| 成功 / 在线 / 连通 | 徽章底 `rgba(16, 185, 129, 0.14)`、文字 `#34D399`、圆点 `#10B981`；线路可用点 `#22C55E` | 订阅已连接、网盘已登录、站点测速成功、已探测外部播放器、详情线路可用点 | `SourcesPage.tsx`、`NetdiskPage.tsx`、`SettingsPage.tsx`、`DetailPage.tsx` |
| 警告 / 评分 / 过期 | 徽章底 `rgba(245, 158, 11, 0.14)`、文字 `#FBBF24` / `#F59E0B` / `text-amber-400`；评分星标 `text-amber-200/300/400` | 网盘过期、网盘登录提示条、站点暂不支持、影片评分 | `NetdiskPage.tsx`、`DetailPage.tsx`、`HomePage.tsx`、`VodCard.tsx` |
| 危险 / 错误 / 删除 | 实心按钮 `#EF4444`（hover `#DC2626`）；幽灵危险态底 `rgba(239, 68, 68, 0.14)`、文字 `#F87171` / `text-red-400`；卡片删除按钮 `hover:bg-red-500/85` | 确认删除按钮、同步失败、播放错误、停止搜索、卡片移除按钮 | `theme.css`、`SourcesPage.tsx`、`SearchPage.tsx`、`PlayerPage.tsx`、`LibraryPage.tsx` |
| 离线 / 待同步 | 徽章底 `var(--chip-bg)`、文字 `var(--text-secondary)`、圆点 `bg-slate-400` | 网盘未登录、订阅待同步 | `NetdiskPage.tsx`、`SourcesPage.tsx` |

### 3.5 网盘品牌识别色（页面专属语义色）

仅用于 `web/src/pages/NetdiskPage.tsx` 账号徽标（图标底色叠加 `22` 十六进制透明度即约 13%）：
- 夸克：`#3B82F6` · 阿里：`#6366F1` · UC：`#F59E0B` · 百度：`#2563EB` · 天翼：`#0EA5E9` · 115：`#64748B`

---

## 4. 字体与排版规范

### 4.1 字体族（`web/src/styles/theme.css:4-5`）
- **无衬线主字体（`--font-sans`）**：`-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif`
- **等宽字体（`--font-mono` / Tailwind `font-mono`）**：用于 URL 订阅地址、本地路径、测速延迟（`ms`）、实时网速（`MB/s`）、弹幕条数、滑块数值、凭证脱敏摘要与版本号。

### 4.2 字号与层级体系

> 注：`theme.css` 虽定义了 `--text-xs` 到 `--text-2xl`，但各 `.tsx` 页面普遍使用精确 Tailwind 像素字号。下表归纳当前项目实际形成的排版梯度：

| 层级 | 字号 | 字重 | 行高 / 字距 | 典型场景 | 代码出处 |
| --- | --- | --- | --- | --- | --- |
| Hero 影片主标题 | `36px / 46px / 52px`（响应式） | `700`（`font-bold`） | `leading-[1.08]`、`tracking-tight` | 首页沉浸式 Hero 轮播标题 | `HomePage.tsx:754` |
| 详情页片名主标题 | `34px / 42px / 46px`（响应式） | `700`（`font-bold`） | `leading-[1.1]`、`tracking-tight` | 详情页首屏片名 | `DetailPage.tsx:461` |
| 标准页面主标题（H1） | `28px / 30px` | `700`（`font-bold`） | `tracking-tight` | 收藏与历史、影视源、网盘、设置页头部 | `LibraryPage.tsx`、`SourcesPage.tsx`、`NetdiskPage.tsx`、`SettingsPage.tsx` |
| 空态引导标题 | `24px` | `600`（`font-semibold`） | `tracking-tight` | 首页无源引导卡 | `HomePage.tsx:603` |
| 区块标题（H2） | `18px`–`21px` | `600`（`font-semibold`） | `tracking-tight` | 首页「继续观看/热门推荐」（`21px`）、详情「播放线路/选集」（`18px`）、网盘详情标题（`19px`） | `HomePage.tsx`、`DetailPage.tsx`、`NetdiskPage.tsx` |
| 弹窗标题（H3） | `16.5px`–`17px` | `600`（`font-semibold`） | 默认 | `ConfirmModal`、`AddSourceModal`、`DanmakuMatchModal`、网盘鉴权弹窗 | 各 Modal 组件 |
| 卡片标题 / 列表主标题 | `13.5px`–`14.5px` | `500`–`600` | `leading-snug` | 海报卡片片名（`13.5px font-medium`）、续播卡片片名（`14.5px font-semibold`）、设置项标题（`14px font-medium`） | `VodCard.tsx`、`HomePage.tsx`、`SettingsPage.tsx` |
| 正文 / 按钮 / 胶囊 | `13px`–`14.5px` | `400`–`500` | `leading-[1.6]`–`leading-[1.75]` | 简介正文（`14px–14.5px`）、搜索输入框（`15px`）、操作按钮（`12.5px–14.5px`） | 全站 |
| 设置分组标题 | `12.5px` | `600`（`font-semibold`） | `tracking-wider uppercase` | 设置页六分组卡片上方小标 | `SettingsPage.tsx` |
| 辅助说明 / 副标题 | `12px`–`12.5px` | `400`–`500` | `leading-relaxed` | 设置项描述、卡片年份/类型、线路集数、相对时间 | 全站 |
| 微型角标 / 徽章 / 计数 | `10.5px`–`11.5px` | `500`–`600` | 单行紧致 | 海报右上角备注（`10.5px`）、评分角标（`10.5px`）、状态胶囊（`11px`）、实时网速（`11px`） | `VodCard.tsx`、`SourcesPage.tsx`、`PlayerPage.tsx` |

### 4.3 文本截断规则
- **单行截断（`truncate`）**：所有卡片片名、海报角标备注（配合 `max-w-[68%–82%]`）、顶栏播放器标题、订阅 URL、选集按钮标题、站点名称均强制单行省略，防止撑破网格或换行抖动。
- **多行截断（`line-clamp-*`）**：
  - 首页 Hero 标题与简介：`line-clamp-2`
  - 详情页简介默认折叠：`line-clamp-3`（超过 110 字显示「展开全部 / 收起简介」）
  - 海报图片加载失败时的兜底片名：`line-clamp-2`

---

## 5. 空间与布局系统

### 5.1 桌面窗口基准（`src-tauri/tauri.conf.json`）
- **默认尺寸**：`1280 × 800`
- **最小尺寸**：`960 × 620`
- **窗口形态**：无系统标题栏（`decorations: false`），由 60px 固定 `TopNav` 承担拖拽区与最小化/最大化/关闭控制。

### 5.2 主容器与页面安全边距

| 页面类型 | 滚动容器模式 | 内容最大宽度 | 水平安全边距 | 顶部 / 底部留白 | 适用页面 |
| --- | --- | --- | --- | --- | --- |
| 沉浸式全出血（首页） | `.app-scroll-main.immersive.home-scroll-hidden`（`height: 100vh`，隐藏滚动条） | Hero 与内容区均无 `max-w` 封顶（随窗口全宽延展） | `px-10 lg:px-14`（`40px / 56px`） | Hero 贴顶，底部 `pb-20`（`80px`） | `HomePage` |
| 沉浸式全出血（详情） | `.app-scroll-main.immersive`（`height: 100vh`） | `max-w-[1280px]` 居中 | `px-8 lg:px-12`（`32px / 48px`） | `pt-28`（`112px`，避让顶栏与背景），`pb-28`（`112px`） | `DetailPage` |
| 标准浏览 / 工作台 | `.app-scroll-main`（`margin-top: 60px; height: calc(100vh - 60px)`） | `max-w-[1440px]` 居中 | `px-6 sm:px-10`（`24px / 40px`） | `pt-8 pb-24`（`32px / 96px`） | `SearchPage`、`LibraryPage`、`SourcesPage`、`NetdiskPage` |
| 阅读型双栏设置 | `.app-scroll-main` | `max-w-[1080px]`（左锚点 `176px` + 右内容 `max-w-[820px]`，`gap-10`） | `px-6`（`24px`） | `pt-8 pb-24`（`32px / 96px`） | `SettingsPage` |
| 全视口播放工作区 | `.app-scroll-main.no-scroll`（不滚动，保活挂载） | 占满视口 `100%` | 外边距 `16px`，左右栏间距 `16px`，右抽屉宽 `340px` | 锁高 `100%` | `PlayerPage` |

### 5.3 响应式栅格布局

| 场景 | 栅格定义 | 断点变化 | 代码来源 |
| --- | --- | --- | --- |
| 影视海报墙（`.poster-grid-6`） | 6 列等宽，间距 `var(--grid-gap)` | `<=1200px` 变 4 列；`<=768px` 变 2 列（`gap: 14px`） | `theme.css:658-665` |
| 横版续播卡片行 | `grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5` | 1 / 2 / 4 列，固定 16:9 比例 | `HomePage.tsx`、`LibraryPage.tsx` |
| 详情页选集网格（`.detail-ep-grid`） | 8 列，`gap: 10px` | `<=1180px` 6 列；`<=820px` 4 列；`<=560px` 2 列 | `theme.css:1312-1320` |
| 播放器抽屉选集网格 | `grid-cols-3 gap-2` | 固定 3 列（340px 抽屉内） | `PlayerPage.tsx:796` |
| 网盘主从工作台 | `grid-cols-1 lg:grid-cols-12 gap-5` | 左 4 列账号选择 + 右 8 列工作区详情 | `NetdiskPage.tsx:413` |
| 网盘全景状态条 | `grid-cols-1 md:grid-cols-3` | 3 等分状态指标条 | `NetdiskPage.tsx:370` |
| 弹幕匹配弹窗主体 | `grid-cols-1 sm:grid-cols-12 gap-4 h-[260px]` | 左 5 列剧目 + 右 7 列集数（3 列网格） | `DanmakuMatchModal.tsx:177` |

### 5.4 三档界面密度体系（`data-density`）

通过 `web/src/styles/theme.css:39-57` 控制设置页行高、分组间距与海报网格间距：

| 密度模式 | `--row-py` | `--row-px` | `--group-gap` | `--grid-gap` |
| --- | --- | --- | --- | --- |
| `compact`（紧凑） | `10px` | `16px` | `18px` | `14px` |
| `standard`（标准，默认） | `15px` | `20px` | `26px` | `20px` |
| `spacious`（舒展） | `20px` | `24px` | `34px` | `24px` |

### 5.5 层级与 Z-index 规范

| 层级 | `z-index` 值 | 使用组件 / 元素 |
| --- | --- | --- |
| 全局环境背景 | `0` | `.ambient-bg`、`.detail-backdrop` |
| 应用主壳与页面内容 | `1` / `z-10` | `.app-shell`、各页面 `<main>`、Hero 前景文字 |
| Hero 内部图层栈 | `2` / `3` / `4` / `5` / `20` | 活跃轮播帧(`2`) → 暗角(`3`) → 渐变遮罩(`4`) → 竖版海报卡(`5`) → 轮播点/切源入口(`20`) |
| 播放器加载/错误覆盖层 | `z-20` | `PlayerPage` 解析态与错误态遮罩 |
| 下拉菜单 / 悬浮滚动胶囊 | `z-40` | `ScrollDock`、首页切源菜单、详情页外部播放器菜单 |
| 顶部导航栏 | `50` | `.top-nav` |
| 业务弹窗（模态框） | `z-[75]` | `AddSourceModal`、`DanmakuMatchModal`、网盘鉴权弹窗 |
| 全局破坏性确认弹窗 | `z-[80]` | `ConfirmModal`（确保盖过业务弹窗） |
| 全局轻提示 Toast | `z-[95]` | `Toast`（最高层，不阻断点击 `pointer-events-none`） |

---

## 6. 三级材质分层、圆角、边框与阴影

### 6.1 三级材质分层（`web/src/styles/theme.css:228-252`）

| 材质层级 | CSS 类名 | 视觉属性 | 适用范围 |
| --- | --- | --- | --- |
| **Tier 1：强毛玻璃** | `.surface-glass-strong` / `.glass-strong` | `var(--glass-strong)` + `blur(20px) saturate(170%)` + `1px solid var(--border-strong)` + `var(--shadow-modal)` | 模态弹窗、下拉菜单、搜索胶囊、播放器控制栏与抽屉、顶栏滚动态 |
| **Tier 2：轻毛玻璃** | `.surface-glass-light` / `.glass-surface` | `var(--glass-light)` + `blur(10px) saturate(140%)` + `1px solid var(--border-subtle)` + `var(--shadow-ambient)` | 全局 `Toast`、悬浮返回按钮、悬浮 `ScrollDock` |
| **Tier 3：实色卡片** | `.surface-solid` / `.settings-card` | `var(--bg-card)` + `1px solid var(--border-subtle)` + `var(--shadow-ambient)` | 订阅源列表、站点列表、网盘工作台与状态条、设置卡片、首页无源引导卡 |

### 6.2 圆角体系
- **全胶囊（`--radius-pill` / `9999px`）**：主/次按钮、筛选标签、分段控制器、搜索胶囊、开关、状态徽章、Toast、锚点导航。
- **模态框大圆角（`--radius-xl` / `20px`）**：`.modal-panel` 弹窗主体（首页空态引导卡使用 `24px`）。
- **主容器 / 卡片圆角（`--radius-lg` / `16px`）**：`.surface-solid`、`.settings-card`、`.drive-selector`、`.player-drawer`、`.detail-poster`、`.poster-frame`、Hero 竖版前景海报、二维码白底框。
- **中等卡片 / 控件圆角（`--radius-md` / `12px`）**：`.cinema-input`、`.cinema-select`、`.detail-line-card`、`.danmaku-stage`、内嵌子卡（当前并存 `14px` 与 `12px`，详见审计报告）。
- **紧凑控件圆角（`9px–11px` / `6px`）**：`.detail-ep-btn`（`11px`）、`.player-ep-btn`（`9px`）、品牌 Logo 图标块（`9px`）、窗口按钮（`7px`）、海报角标与协议标签（`rounded-md` = `6px`）。

### 6.3 边框与阴影
- **边框宽度**：全站统一 `1px solid`（`--border-subtle` 常态，`--border-strong` 悬停/强调，`--accent` 或 `--accent-border` 激活态）；不可用选集使用 `1px dashed`。
- **阴影三阶**：
  - `--shadow-ambient`：卡片常态环境阴影（深色大扩散、浅色双层轻影）。
  - `--shadow-card-hover`：卡片悬停抬升阴影。
  - `--shadow-modal`：弹窗与强玻璃浮层深投影。
  - 强调色光晕：`0 4px 16px var(--accent-glow)`（用于主按钮、激活态筛选胶囊、开启态开关、品牌 Logo）。

---

## 7. 图标规范

- **当前实现方式**：V2 (`web/src/`) 未抽取集中式 `<Icon />` 组件（与 1.x 的 `src/renderer/src/components/icons.tsx` 不同），而是通过 **34 处内联 `<svg>`** 实现。
- **通用绘制特征**：
  - 视口：`viewBox="0 0 24 24"`（窗口控制三键使用 `12×12`）。
  - 样式：绝大多数为单色线性描边（`fill="none" stroke="currentColor"`，`strokeLinecap="round"`、`strokeLinejoin="round"`），播放三角与已收藏五角星使用 `fill="currentColor"` 实心造型。
  - 常见尺寸：导航与工具按钮 `15–16px`、窗口控制 `11–12px`、输入框与小图标 `12–14px`、空状态中心图标 `22–28px`。
  - 线宽分布：实际代码在 `1.3`–`2.6` 之间波动（详见 `docs/design-audit.md` #7，建议新图标统一 `strokeWidth="1.9"` 或 `"2"`，12px 微型图标用 `2.2`）。

---

## 8. 公共组件规范

> 项目 V2 **没有左侧边栏、没有底部导航**；全局导航统一收口于顶部悬浮栏 `TopNav`（侧边栏仅存在于 1.x 遗留 `src/renderer/`）。

### 8.1 顶部导航栏 `TopNav`
- **路径**：`web/src/components/TopNav.tsx`（样式：`web/src/styles/theme.css:308-395`）
- **用途**：无边框窗口拖拽区、4 主入口切换、子页返回、搜索/设置/置顶快捷入口及系统窗口三键；播放模式下切换为片名+线路头。
- **结构与尺寸**：固定定位 `height: 60px; z-index: 50; px-5`；左区（返回圆形轻玻璃按钮 `32×32` + 品牌 `32×32` 强调色圆角方块与 `TVBox` 字标，或播放态片名+线路胶囊）、中区（4 项居中胶囊分段栏：首页/收藏/影视源/网盘，播放态隐藏）、右区（搜索/设置/置顶 `32×32` 圆形按钮 + 16px 竖分割线 + `34×28` 窗口三键）。
- **四态视觉**：
  1. 首页含 Hero 未滚动（`.home-hero-top:not(.scrolled)`）：全透明底，强制浅白前景变量，胶囊轨道为深半透 `rgba(15,23,42,0.34)`。
  2. 详情页未滚动：透明叠加于背景氛围图。
  3. 常规页顶态（`.solid-top`）或滚动超 20px（`.scrolled`）：毛玻璃底 `blur(20px) saturate(160%)` + 滚动后显示 1px 底边框。
  4. 播放态（`.player-top`）：半透毛玻璃、隐藏中间导航、左区显示当前片名与线路胶囊。
- **交互**：左键拖拽标题栏空白触发 `api.window.startDragging()`；全局快捷键 `Ctrl+K` 跳转搜索、`Alt+←` 在非根路径返回上一页。

### 8.2 影视海报卡片 `VodCard`（及首页变体 `HomePosterCard`）
- **路径**：`web/src/components/VodCard.tsx`；变体位于 `web/src/pages/HomePage.tsx:1129-1201`、`web/src/pages/LibraryPage.tsx:271-334`
- **用途**：在搜索结果、首页推荐、分类浏览、我的收藏中展示 2:3 竖版影视条目。
- **结构与尺寸**：
  - 上方 2:3 封面框（`aspect-ratio: 2 / 3`，`VodCard` 圆角 `16px`，`HomePosterCard`/收藏卡圆角 `14px`），内含 `PosterImage`、右上角备注微标签（`bg-black/55–58 backdrop-blur-md text-[10.5px]`）及评分角标。
  - 下方片名（`13.5px font-medium truncate`）+ 副行（搜索页显示站点标签 + 年份；首页显示「年份 · 类型」；收藏页显示「站点 + 相对时间」）。
- **交互差异**：
  - `VodCard`（搜索页）：整卡点击进详情，悬停仅封面图缩放 `scale(1.045)` + 阴影加深。
  - `HomePosterCard`（首页）：悬停/聚焦时封面底部滑入渐变操作条（白色实心「播放」+ 毛玻璃「详情」双胶囊按钮），支持键盘 `Enter`/`Space`。
  - 收藏卡片（收藏页）：右上角常驻 `28×28` 圆形取消收藏按钮（悬停变红），底部滑入单个「查看详情」按钮。

### 8.3 横向续播卡片 `ContinueWatchingCard`
- **路径**：页面内联实现于 `web/src/pages/HomePage.tsx:1032-1127` 与 `web/src/pages/LibraryPage.tsx:373-501`（样式：`theme.css:571-604`）
- **用途**：展示「继续观看 / 最近观看」历史条目，强调续播进度与一键续看。
- **结构与尺寸**：`aspect-video`（16:9）、圆角 `14px`、封面焦点 `object-[center_24%]`、底部强暗色渐变遮罩（`from-black/88 via-black/32 to-black/10`）、顶部状态胶囊（`已看完` / `上集已看完` / `N 个来源`）、居中悬停白底播放胶囊（`继续播放` / `播放下一集` / `重新观看`）、左下两行白字（`14.5px` 片名 + `12px` 集数/剩余分钟/时间）、底部贴边 `3px` 进度条（观看中 `--accent`，已看完 `rgba(255,255,255,0.45)`）。
- **状态变化**：悬停整体上浮 `translateY(-4px)`、背景图 `scale(1.035)`、居中播放胶囊淡入上移。

### 8.4 图片容器与容错占位 `PosterImage`
- **路径**：`web/src/components/PosterImage.tsx`
- **用途**：自动经由本地代理 `api.proxyImageUrl()` 解决防盗链图床加载，支持图片尺寸回传（供 Hero 判断横竖图）及失败兜底。
- **容错视觉**：URL 为空或加载失败时，根据片名哈希稳定选取 5 组深色电影感斜向渐变（深蓝/深紫/深绿/深琥珀/酒红）作为背景，居中展示最多 2 行白字片名（背景层可通过 `hideFallbackText` 隐藏文字）。

### 8.5 按钮体系（CSS 原语）
- **通用毛玻璃按钮 `.frosted-btn`**（`theme.css:397-447`）：
  - 默认态：底 `var(--chip-bg)`、边框 `var(--border-subtle)`、文字 `var(--text-primary)`、悬停加深、按压 `scale(0.98)`、禁用 `opacity: 0.42`、`focus-visible` 2px 强调色外描边。常用胶囊圆角 `rounded-full` + `px-3.5–6 py-1.5–2.5`。
  - 主按钮 `.frosted-btn.primary`：`var(--accent)` 实底白字 + `var(--accent-glow)` 光晕，悬停 `brightness(1.08)`。
  - 危险幽灵 `.frosted-btn.danger`：悬停转红底（`rgba(239,68,68,0.14)`）红字（`#F87171`）。
  - 危险实心 `.frosted-btn.danger-solid`：`#EF4444` 实底白字（用于确认弹窗破坏性主按钮）。
- **详情页大号操作按钮 `.detail-action-btn`**（`theme.css:1239-1280`）：固定高度 `44px`、全圆角、`14px`，分 `.primary`（`px-7 font-semibold`）与 `.secondary`（轻玻璃底，收藏激活时 `.favorited` 转为强调色柔底）。
- **播放器控制按钮 `.player-ctl-btn`**（`theme.css:868-891`）：高度 `32px`、`px-[11px]`、全圆角、`12px`，激活态 `.active` 为 `--accent-soft` + `--accent-border` + `--accent-text`。

### 8.6 输入框与搜索框
- **标准表单输入框 `.cinema-input` / `.cinema-select`**（`theme.css:772-793`）：底 `var(--input-bg)`、边框 `var(--border-subtle)`、圆角 `12px`、内边距 `7px 12px`、`13px`；聚焦态 `--accent` 边框 + `3px var(--accent-soft)` 外环。
- **页内筛选搜索框 `SearchInput`**（`web/src/components/SearchInput.tsx`，`.inline-search-box`）：高度 `38px`、全圆角胶囊、内置 14px 搜索图标与有值时出现的 `20×20` 清空圆钮，用于收藏页与影视源页。
- **聚合搜索大胶囊 `.search-capsule`**（`web/src/pages/SearchPage.tsx` + `theme.css:741-755`）：`max-width: 720px; height: 52px; border-radius: 9999px`，强毛玻璃材质，内嵌强调色搜索图标、`15px` 输入框、清空键、竖分割线与「搜索/停止」操作文字。

### 8.7 分段控制器（Tab）与筛选标签（Chip）
- **分段控制器 `.seg-control` + `.seg-btn`**（`theme.css:757-770`）：全圆角轨道（`padding: 3px`、`--seg-track`），选中项为悬浮胶囊（`--seg-active` + 阴影）。用于搜索排序、收藏/历史切换、收藏排序、网盘登录方式切换、设置外观/密度切换。
- **筛选标签 `.filter-pill`**（`theme.css:722-739`）：全圆角胶囊，常用 `px-3.5 py-1` 或 `py-1.5`，`12–12.5px`，激活态 `.active` 为实心强调色底白字 + 光晕。用于首页分类/子分类、搜索站点过滤、搜索历史、详情选集分组、收藏来源筛选、历史完播筛选、添加源内置模板。

### 8.8 开关与滑块
- **开关 `.apple-switch`**（`theme.css:1005-1035`）：`44×24px` 全圆角轨道，内含 `20×20px` 纯白圆钮，必须带 `role="switch"` 与 `aria-checked`；开启态填充 `--accent` + 光晕、圆钮右移 `20px`。用于站点启用与设置页全部布尔项。
- **滑块 `.cinema-slider`**（`theme.css:1037-1055`）：`4px` 轨道 + `16×16px` 白心蓝边圆滑块。用于弹幕参数、网盘缓存上限、网络并发/超时设置。

### 8.9 模态弹窗（4 个实现）
统一采用全屏遮罩 `.modal-backdrop`（点击遮罩与按 `Esc` 关闭）+ 居中 `.modal-panel.surface-glass-strong`（`border-radius: 20px; p-6`）：
1. **`ConfirmModal`**（`web/src/components/ConfirmModal.tsx`，`z-[80]`，`max-w-[400px]`）：全局单例确认框，严格使用 `role="alertdialog"`、`aria-modal="true"`、`aria-labelledby`，打开后 30ms 自动聚焦「取消」按钮防误触。
2. **`AddSourceModal`**（`web/src/components/AddSourceModal.tsx`，`z-[75]`，`max-w-[460px]`）：添加/编辑订阅源，支持回车提交与新增态一键导入内置模板。
3. **`DanmakuMatchModal`**（`web/src/components/DanmakuMatchModal.tsx`，`z-[75]`，`max-w-[700px]`）：双栏弹幕检索（左剧目 + 右集数，自动滚动定位当前已匹配项）+ 远程 URL 直链加载 + 清空弹幕。
4. **网盘鉴权弹窗**（内联于 `web/src/pages/NetdiskPage.tsx:693-830`，`z-[75]`，`max-w-[440px]`）：集成「扫码登录」（220×220 白底二维码框 + 扫描光线动画 + 2s 轮询）与「手动配置」（密码掩码输入框）双 Tab。

### 8.10 抽屉、下拉菜单、悬浮滚动胶囊与轻提示
- **播放器右侧抽屉 `.player-drawer`**（`PlayerPage.tsx` + `theme.css:815-840`）：`width: 340px` 强毛玻璃独立圆角面板，支持折叠（`.collapsed` 宽度过渡至 `0`），内含片名头、线路与正倒序区、`>40` 集分组、3 列选集网格与底部弹幕匹配状态栏。
- **下拉菜单**：首页右下角切源菜单（`w-64 max-h-72 glass-strong rounded-2xl`）与详情页外部播放器菜单（`w-56 glass-strong rounded-2xl`），均支持点击外部与 `Esc` 关闭。
- **悬浮滚动胶囊 `ScrollDock`**（`web/src/components/ScrollDock.tsx`）：固定于 `right: 24px; bottom: 24px; z-index: 40`，滚距 `>260px` 显现，提供「回到顶部 / 直达底部」双圆钮；传 `subtle` 时半透明 45% 静置、悬停恢复 100%。
- **全局轻提示 `Toast`**（`web/src/components/Toast.tsx`）：底部居中悬浮单行轻玻璃胶囊（`z-[95]`、`2.4s` 自动消失、`role="status" aria-live="polite"`）。

### 8.11 空状态、加载状态与错误状态
- **加载态**：海报墙使用与目标帧等比例的 `animate-pulse` 骨架卡片（首页/搜索 12 张，详情页头图骨架）；播放解析使用全屏黑透遮罩 + 旋转圆环（`border-t-blue-500 animate-spin`）；搜索过程顶部呈现 `2px` 带光束扫动（`.scanning`）的进度条。
- **空状态**：首页无订阅源使用居中 `max-w-[520px] rounded-[24px]` 实色引导卡；搜索/收藏/历史/影视源使用居中垂直堆栈（`48×48` 图标块 + `15px` 标题 + `13px` 说明 + 1–2 个行动按钮）。
- **错误态**：页面级失败（详情加载失败、播放解析失败）给出明确失败原因与「返回上一页 / 重试当前集 / 切换转码流」恢复按钮；行内失败（订阅同步报错、弹幕匹配报错）以 `11.5–12px text-red-400` 紧贴呈现。

---

## 9. 影视业务专属设计规范

### 9.1 海报与剧照比例体系
- **竖版海报（2:3）**：`aspect-ratio: 2 / 3`，用于全站海报墙（`.poster-frame` / `.home-poster-frame`）、详情页主海报（`220×330px`）以及 Hero 竖版回退舞台的悬浮前景海报。
- **横版剧照 / 续播卡（16:9）**：`aspect-video`，用于首页「继续观看」与历史页「最近观看」，统一设置 `object-position: center 24%` 以优先保留人物面部构图。
- **Hero 智能横竖图适配**（`HomePage.tsx:557-565`）：图片加载后检测自然宽高比与分辨率——当 `naturalWidth >= 600 && ratio > 1.15` 时走「横版高清全出血 + 14 秒微距漂移」；否则自动降级为「氛围模糊底图 + 右侧悬浮 2:3 独立海报卡（带多层影院投影与暗角）」，彻底杜绝竖图硬拉变形。

### 9.2 详情页信息架构（`DetailPage.tsx`）
1. **氛围层**：顶部 `540px` 高全宽微模糊背景（`blur(6px) saturate(114%)`）+ 纵向与横向双渐变融合遮罩，平滑衔接页面底色。
2. **首屏双栏**：左侧 `220px` 清晰 2:3 竖版海报 + 右侧排版流（顺序严格固定：`34–46px` 片名 → `20px` 醒目评分+年份/地区/类型/更新备注/站点来源 → 最多 3 行可展开简介 → 单行省略的「导演 · 主演」→ 44px 主播放/收藏/外部播放三按钮）。
3. **网盘前置提示**：检测到未登录/过期网盘线路时，在操作区下方展示琥珀色横幅并提供「前往网盘登录 →」直达链接。
4. **开放式线路与选集区**：不使用大框卡片包裹，仅以 `1px var(--divider)` 分隔，保持 Apple TV 式通透节奏。

### 9.3 播放源分组与选集多态设计
- **线路自动分组**（`DetailPage.tsx:24-48`）：基于 `ep.provider` 或线路名正则自动拆分为 **「网盘原画」** 与 **「在线线路」** 两组（仅存在多组时展示组标题）；每张线路卡 `.detail-line-card` 带 7px 状态圆点（可用绿/激活强调色/空灰）与可用集数计数。
- **长选集分组与排序**（`web/src/utils/media.ts:buildEpisodeGroups`）：超过 40 集自动按 40 集切分（如 `1–40`、`41–80`），详情页与播放抽屉共享同一分组工具，并同步支持「正序 / 倒序」切换；有历史记录时详情页额外提供「定位续播」直达当前集并平滑滚动入视口。
- **选集四态视觉**（`.detail-ep-btn`）：
  - **当前播放 / 续播（`.current`）**：强调色柔底 + 1px 强调色边框 + 左侧 3 柱跳动音频波形 `.eq-bars` + 底部 `2.5px` 强调色底条。
  - **已看（`.watched`）**：透明底、次级文字色、细分割线边框 + 右侧勾选图标。
  - **未看（默认）**：`--ep-bg` 浅底 + 主文字色，悬停上浮 `1.5px`。
  - **不可用（`.unavailable` / `disabled`）**：`opacity: 0.36` + 虚线边框 + 禁止指针。

### 9.4 进度、完播判定与下一集连播
- **统一完播阈值**：`position / duration >= 0.95` 或 `remainingSec <= 60` 秒判定当前集已看完（`HomePage.tsx`、`DetailPage.tsx`、`LibraryPage.tsx` 三处一致）。
- **智能续播文案与动作**：
  - 观看中：显示「剩余 X 分钟」，主按钮为「继续播放」，进度条为 `--accent`。
  - 上集已看完且存在下一集：首页自动指向下一集，提示「上集已看完 / 下一集 · 第N集」，按钮变为「播放下一集」。
  - 整部已看完（如电影或末集）：显示「已看完」，进度条转柔和半透白，点击自动重置进度至 `00:00` 重新观看。
- **播放中自动连播**：每 8 秒自动写入进度；`video:ended` 时若开启 `autoPlayNext` 且有下集，自动切换并弹出「自动连播下一集」Toast。

### 9.5 播放器与弹幕工作区（`PlayerPage.tsx`）
- **保活架构**：独立挂载在 `App.tsx` 中，切换至详情/搜索等子页时隐藏并自动暂停，返回原播放路由无缝恢复播放；切回根 Tab（首页/收藏/影视源/网盘）才卸载。
- **ArtPlayer + 底部强玻璃工具条**：视频画布由 ArtPlayer 接管（支持画中画、倍速、比例、全屏/网页全屏），下方紧贴独立 `.player-control-bar` 提供：左侧（下一集、网盘「原画直连 / 官方转码流」一键切换或线路标签、本地代理实时网速）+ 右侧（弹幕开关及条数、弹幕手动匹配、外部播放器拉起、展开选集抽屉）。
- **双向容错**：原画流无画面（如 WebView2 不支持 HEVC/杜比视界，1.2 秒检测 `videoWidth === 0`）或 HLS/解码报错时，自动回退转码流并 Toast 告知。
- **内容类型差异说明**：当前代码**未对电影、连续剧、综艺做独立卡片模板拆分**，而是通过数据驱动自适应——单集电影隐藏选集正倒序按钮且主播放按钮简化为「立即播放」；多集剧集/综艺自动展开 8 列（详情）/ 3 列（播放抽屉）选集网格并在 `>40` 集启用分段胶囊。

### 9.6 响应式与遥控器焦点现状
- **横竖屏/窗口缩放**：面向桌面横屏（最小 `960×620`），已为窄窗口适配 6→4→2 列海报墙、8→6→4→2 列选集及单列网盘工作台。
- **遥控器焦点（D-pad）**：**项目当前为纯桌面键鼠客户端，未实现 TV 遥控器方向键焦点导航**；已具备的键盘交互为全局 `Ctrl+K`（搜索）、`Alt+←`（返回）、`Esc`（关闭弹窗/下拉菜单）、`Enter/Space`（部分卡片与表单提交）及局部 `focus-visible` 聚焦环。

---

## 10. 动效与交互规范

- **统一缓动**：`--ease-apple: cubic-bezier(0.22, 1, 0.36, 1)`。
- **三档时长**：`--dur-hover: 150ms`（悬停/边框/底色）、`--dur-page: 240ms`（页面淡入 `.page-enter`）、`--dur-overlay: 250ms`（弹窗遮罩、面板弹入、播放抽屉折叠）。
- **特征动效**：
  - 弹窗面板：`translateY(8px) scale(0.98)` → 原位，仅使用 GPU 合成属性 `opacity` 与 `transform`。
  - Hero 轮播：7 秒自动轮播（鼠标悬停或切源菜单打开时暂停），帧间 `720ms` 淡入淡出 + `14s` 缓慢漂移 `.hero-bg-drift`。
  - 业务反馈动画：播放波形 `.eq-bars`、搜索进度扫光 `.progress-bar-fill.scanning`、二维码扫描光束 `.qr-scan-line`、设置页 Canvas/DOM `requestAnimationFrame` 实时弹幕预览舞台。
- **滚动记忆**：所有主浏览页（首页、搜索、收藏、影视源、网盘、设置）统一使用 `web/src/utils/useScrollMemory.ts`（`useLayoutEffect` 同步保存/恢复，并防止异步加载未完成前被高度夹紧污染）；详情页进入时强制归零至顶部。
- **减弱动态尊重**：`theme.css:1388-1396` 统一声明 `@media (prefers-reduced-motion: reduce)`，强制禁用多余动画与平滑滚动。

---

## 11. 页面布局模式概览

详见 `docs/ui-patterns.md`，项目已沉淀 4 套标准页面模式：
1. **沉浸式内容展示模式**：`HomePage`、`DetailPage`（透明顶栏叠加全出血背景舞台 + 下方开放式内容区）。
2. **标准工作台与列表浏览模式**：`SearchPage`、`LibraryPage`、`SourcesPage`、`NetdiskPage`（`max-w-[1440px]` + 统一页头 + 筛选工具条 + 实色卡片/海报墙 + `ScrollDock`）。
3. **阅读型锚点设置模式**：`SettingsPage`（`max-w-[1080px]` + 左侧 Sticky 胶囊锚点导航 + 右侧分组实色卡片）。
4. **全视口保活播放工作区模式**：`PlayerPage`（锁高 100vh + 左侧画布与强玻璃工具条 + 右侧可折叠 340px 抽屉）。

---

## 12. 禁止事项与设计反模式

1. **禁止使用原生浏览器弹窗**：严禁调用 `window.confirm` / `alert` / `prompt`，破坏性确认一律调用 `useAppStore().openConfirm(...)`（`ConfirmModal`），轻反馈一律调用 `showToast(...)`。
2. **禁止写死单主题底色与浅色隐形悬停**：严禁在主题自适应容器上写死纯白/纯黑底色，**避免使用 `hover:bg-white/10` 或 `hover:bg-white/15`**（浅色模式下几乎不可见，应使用 `var(--chip-hover)` 或 `var(--win-btn-hover)`）。
3. **禁止跨代混用样式与组件**：在 `web/` 开发时，严禁引入或仿写 `src/renderer/src/styles/tokens.css` 的 1.x 类名（如 `.btn`、`.panel`、`.sidebar`）。
4. **禁止滥用强毛玻璃**：列表行、常规表单卡片、信息展示卡必须使用 `.surface-solid` / `.settings-card`，强毛玻璃（`.surface-glass-strong`）仅限浮层、导航、弹窗与播放器控制区。
5. **禁止破坏海报比例或缺失图床容错**：所有影视图片必须经由 `PosterImage` 加载，竖版严格 `2:3`、横版续播卡严格 `16:9`，禁止裸写 `<img>` 直连外站。
6. **禁止在界面泄露明文网盘凭证**：网盘 Cookie / BDUSS / STOKEN / token 在 UI 展示时仅允许脱敏摘要（`credentialHint`），手动输入必须使用 `type="password"`。
7. **禁止重复造轮子**：新页面如需确认框、轻提示、搜索输入框、悬浮滚顶、长选集分组，必须直接复用现有组件与 `buildEpisodeGroups` / `useScrollMemory`。
