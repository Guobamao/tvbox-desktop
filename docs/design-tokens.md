# TVBox Desktop 设计 Token 清单（Design Tokens）

> 本文档完整提取当前活跃 V2 前端（`web/src/`）中实际定义并使用的全部设计 Token，包含 **69 个 CSS Custom Properties**、**6 组动态强调色盘**、**6 组网盘品牌色**，并标注当前「已定义但未引用」的变量与遗留 1.x Token 的对照边界。

---

## 1. 全局基础 Token（`:root` 主题无关）

代码来源：`web/src/styles/theme.css:3-45`

### 1.1 字体与动效

| Token 名称 | 数值 | 使用场景 | 代码来源 | 引用状态 |
| --- | --- | --- | --- | --- |
| `--font-sans` | `-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif` | 全局无衬线字体 | `theme.css:4` | 已使用（`html, body, #root`） |
| `--font-mono` | `ui-monospace, SFMono-Regular, "Cascadia Code", Consolas, "Liberation Mono", Menlo, monospace` | 等宽字体（路径/URL/数值） | `theme.css:5` | ⚠️ 未直接引用（页面普遍用 Tailwind `font-mono`） |
| `--ease-apple` | `cubic-bezier(0.22, 1, 0.36, 1)` | 全站统一缓动曲线 | `theme.css:6` | 广泛使用 |
| `--dur-hover` | `150ms` | 按钮/卡片/输入框悬停过渡 | `theme.css:9` | 已使用 |
| `--dur-page` | `240ms` | 页面淡入动画 `.page-enter` | `theme.css:10` | 已使用 |
| `--dur-overlay` | `250ms` | 弹窗遮罩、面板弹入、播放抽屉折叠 | `theme.css:11` | 已使用 |

### 1.2 圆角梯度（Radius Scale）

| Token 名称 | 数值 | 使用场景 | 代码来源 | 引用状态 |
| --- | --- | --- | --- | --- |
| `--radius-sm` | `8px` | 小尺寸控件圆角 | `theme.css:14` | ⚠️ 未引用（实际多用 `rounded-md/lg` 或 `7px–9px`） |
| `--radius-md` | `12px` | 输入框 `.cinema-input`、下拉框 `.cinema-select` | `theme.css:15` | 已使用 |
| `--radius-lg` | `16px` | 海报框 `.poster-frame`、播放抽屉 `.player-drawer`、网盘选择卡 `.drive-selector` | `theme.css:16` | 已使用 |
| `--radius-xl` | `20px` | 模态弹窗主体 `.modal-panel` | `theme.css:17` | 已使用 |
| `--radius-pill` | `9999px` | 搜索胶囊 `.search-capsule`、全圆角胶囊控件 | `theme.css:18` | 已使用 |

### 1.3 间距与字号刻度（Space & Typography Scale）

| Token 名称 | 数值 | 预设用途 | 代码来源 | 引用状态 |
| --- | --- | --- | --- | --- |
| `--space-xs` | `6px` | 超小间距 | `theme.css:21` | ⚠️ 已定义未引用（TSX 使用 Tailwind `gap-*`/`p-*`） |
| `--space-sm` | `10px` | 小间距 | `theme.css:22` | ⚠️ 已定义未引用 |
| `--space-md` | `16px` | 标准间距 | `theme.css:23` | ⚠️ 已定义未引用 |
| `--space-lg` | `24px` | 区块间距 | `theme.css:24` | ⚠️ 已定义未引用 |
| `--space-xl` | `36px` | 大区块间距 | `theme.css:25` | ⚠️ 已定义未引用 |
| `--text-xs` | `11.5px` | 辅助微字 | `theme.css:28` | ⚠️ 已定义未引用 |
| `--text-sm` | `13px` | 输入框字号（`.cinema-input`） | `theme.css:29` | 已使用 |
| `--text-base` | `14px` | 正文字号 | `theme.css:30` | ⚠️ 已定义未引用 |
| `--text-lg` | `18px` | 区块标题 | `theme.css:31` | ⚠️ 已定义未引用 |
| `--text-xl` | `22px` | 次级页标题 | `theme.css:32` | ⚠️ 已定义未引用 |
| `--text-2xl` | `28px` | 页面主标题 | `theme.css:33` | ⚠️ 已定义未引用 |

---

## 2. 界面密度 Token（`[data-density]`）

代码来源：`web/src/styles/theme.css:40-57`；由 `appStore.ts:applyVisualTheme` 写入 `<html data-density="...">`。

| Token 名称 | `compact`（紧凑） | `standard`（标准，默认） | `spacious`（舒展） | 使用场景 |
| --- | --- | --- | --- | --- |
| `--row-py` | `10px` | `15px` | `20px` | `.settings-row` 上下内边距（设置页、影视源站点列表） |
| `--row-px` | `16px` | `20px` | `24px` | `.settings-row` 左右内边距及分割线缩进 |
| `--group-gap` | `18px` | `26px` | `34px` | 设置页 6 个分组区块垂直间距 |
| `--grid-gap` | `14px` | `20px` | `24px` | `.poster-grid-6` 6 列海报墙网格间距 |

---

## 3. 动态强调色 Token（Accent）

代码来源：`web/src/styles/theme.css:35-40`、`web/src/utils/media.ts:8-15`、`web/src/store/appStore.ts:104-119`

### 3.1 运行期派生变量

| Token 名称 | 默认值（冰蓝） | 计算规则 / 来源 | 使用场景 |
| --- | --- | --- | --- |
| `--accent` | `#3B82F6` | 由 `applyVisualTheme` 动态覆盖 | 主按钮背景、进度条、激活态边框/背景、品牌 Logo、ArtPlayer 主题色、开关开启态 |
| `--accent-rgb` | `59, 130, 246` | 由 `applyVisualTheme` 动态覆盖 | 派生透明度变量与顶部环境光晕 |
| `--accent-text` | 深色 `#60A5FA` / 浅色 `#3B82F6` | 深色用 `sw.textDark`，浅色用 `sw.hex` | 强调文字、激活态标签文字、链接操作文字 |
| `--accent-soft` | `rgba(var(--accent-rgb), 0.16)` | CSS 自动派生 | 激活态柔底（选集当前集、线路激活、锚点激活、顶栏图标激活、聚焦光环） |
| `--accent-border` | `rgba(var(--accent-rgb), 0.42)` | CSS 自动派生 | 激活态边框（线路卡、网盘选中卡、锚点导航、弹幕剧目选中） |
| `--accent-glow` | `rgba(var(--accent-rgb), 0.34)` | CSS 自动派生 | 主按钮/Logo/开关/激活胶囊的外发光阴影 |

### 3.2 内置 6 色强调色盘（`ACCENT_PALETTE`）

| 预设名 | `hex`（`--accent`） | `rgb`（`--accent-rgb`） | `textDark`（深色 `--accent-text`） |
| --- | --- | --- | --- |
| 冰蓝（默认） | `#3B82F6` | `59, 130, 246` | `#60A5FA` |
| 极光靛 | `#6366F1` | `99, 102, 241` | `#818CF8` |
| 青岚 | `#0EA5E9` | `14, 165, 233` | `#38BDF8` |
| 翠玉 | `#10B981` | `16, 185, 129` | `#34D399` |
| 琥珀 | `#F59E0B` | `245, 158, 11` | `#FBBF24` |
| 绯红 | `#F43F5E` | `244, 63, 94` | `#FB7185` |

---

## 4. 双态主题色彩与材质 Token（Dark / Light）

代码来源：`web/src/styles/theme.css:59-145`（深色 `59-101`，浅色 `103-145`）

### 4.1 画布、表面与材质底色

| Token 名称 | 深色 `[data-theme="dark"]` | 浅色 `[data-theme="light"]` | 使用场景 |
| --- | --- | --- | --- |
| `--bg-main` | `#0B0D12` | `#F5F6F8` | 应用全局底色 |
| `--bg-player` | `#07090D` | `#F5F6F8` | 独立播放页工作区底色 |
| `--bg-card` | `#141821` | `#FFFFFF` | 实色卡片、海报占位底、设置卡片、下拉 `<option>` |
| `--bg-card-glass` | `rgba(20, 24, 33, 0.84)` | `rgba(255, 255, 255, 0.88)` | 详情页次按钮、极简悬浮 `ScrollDock` |
| `--bg-subcard` | `rgba(11, 13, 18, 0.52)` | `rgba(245, 246, 248, 0.85)` | 卡片内部嵌套子区块（订阅行、网盘配额/凭证块、播放抽屉底栏） |
| `--glass-strong` | `rgba(16, 20, 29, 0.86)` | `rgba(255, 255, 255, 0.88)` | Tier 1 强毛玻璃（弹窗、搜索胶囊、播放器控制栏/抽屉、下拉菜单） |
| `--glass-light` | `rgba(20, 24, 33, 0.90)` | `rgba(255, 255, 255, 0.94)` | Tier 2 轻毛玻璃（`Toast`、返回圆钮、默认 `ScrollDock`） |
| `--backdrop-scrim` | `rgba(6, 8, 12, 0.62)` | `rgba(15, 23, 42, 0.42)` | 模态弹窗全屏遮罩 |
| `--ambient-glow` | `radial-gradient(ellipse 75% 38% at 50% -10%, rgba(var(--accent-rgb), 0.10), transparent 72%)` | `radial-gradient(ellipse 75% 38% at 50% -10%, rgba(var(--accent-rgb), 0.06), transparent 72%)` | 顶部固定 `.ambient-bg` 氛围光晕 |

### 4.2 文字与分割边框

| Token 名称 | 深色 `[data-theme="dark"]` | 浅色 `[data-theme="light"]` | 使用场景 |
| --- | --- | --- | --- |
| `--text-primary` | `#F8FAFC` | `#0F172A` | 主标题、正文、按钮主文字 |
| `--text-secondary` | `#94A3B8` | `#64748B` | 副标题、描述、未激活导航/按钮文字 |
| `--text-muted` | `#64748B` | `#94A3B8` | 弱化辅助信息（时间、计数、图标默认色） |
| `--border-subtle` | `rgba(255, 255, 255, 0.08)` | `rgba(15, 23, 42, 0.08)` | 常规卡片/按钮/输入框边框 |
| `--border-strong` | `rgba(255, 255, 255, 0.16)` | `rgba(15, 23, 42, 0.16)` | 悬停边框、强毛玻璃浮层边框 |
| `--divider` | `rgba(255, 255, 255, 0.06)` | `rgba(15, 23, 42, 0.06)` | 列表行内分割线、详情区块顶部分割线 |

### 4.3 导航与交互控件专用 Token

| Token 名称 | 深色 `[data-theme="dark"]` | 浅色 `[data-theme="light"]` | 使用场景 |
| --- | --- | --- | --- |
| `--nav-pill-bg` | `rgba(255, 255, 255, 0.06)` | `rgba(15, 23, 42, 0.045)` | 顶栏居中 4-Tab 导航轨道底色 |
| `--nav-active-bg` | `rgba(255, 255, 255, 0.15)` | `#FFFFFF` | 顶栏当前激活 Tab 底色 |
| `--titlebar-bg` | `rgba(11, 13, 18, 0.55)` | `rgba(245, 246, 248, 0.65)` | 常规页顶栏与播放态顶栏底色 |
| `--titlebar-scrolled` | `rgba(11, 13, 18, 0.88)` | `rgba(245, 246, 248, 0.92)` | 页面滚动超过 20px 后的顶栏底色 |
| `--win-btn-hover` | `rgba(255, 255, 255, 0.10)` | `rgba(15, 23, 42, 0.07)` | 窗口最小化/最大化按钮悬停底 |
| `--chip-bg` | `rgba(255, 255, 255, 0.055)` | `rgba(15, 23, 42, 0.045)` | `.frosted-btn`、`.filter-pill`、`.player-ctl-btn`、站点徽标常态底 |
| `--chip-hover` | `rgba(255, 255, 255, 0.11)` | `rgba(15, 23, 42, 0.09)` | 上述控件悬停底 |
| `--input-bg` | `rgba(11, 13, 18, 0.62)` | `rgba(15, 23, 42, 0.035)` | `.cinema-input`、`.cinema-select`、`.inline-search-box` 底色 |
| `--seg-track` | `rgba(255, 255, 255, 0.06)` | `rgba(15, 23, 42, 0.055)` | `.seg-control` 轨道底色 |
| `--seg-active` | `rgba(255, 255, 255, 0.15)` | `#FFFFFF` | `.seg-btn.active` 选中胶囊底色 |
| `--switch-off` | `rgba(255, 255, 255, 0.14)` | `rgba(15, 23, 42, 0.16)` | `.apple-switch` 关闭态轨道 |
| `--progress-track` | `rgba(255, 255, 255, 0.09)` | `rgba(15, 23, 42, 0.09)` | 滑块轨道、搜索进度底轨、网盘容量进度底轨 |
| `--ep-bg` | `rgba(255, 255, 255, 0.04)` | `rgba(15, 23, 42, 0.035)` | 选集按钮、线路卡片常态底色 |
| `--ep-hover` | `rgba(255, 255, 255, 0.09)` | `rgba(15, 23, 42, 0.08)` | 选集按钮、线路卡片悬停底色 |
| `--scrollbar-thumb` | `rgba(255, 255, 255, 0.14)` | `rgba(15, 23, 42, 0.14)` | 6px 细滚动条滑块常态 |
| `--scrollbar-thumb-hover` | `rgba(255, 255, 255, 0.30)` | `rgba(15, 23, 42, 0.30)` | 滚动条滑块悬停态 |

### 4.4 阴影与渐变 Token

| Token 名称 | 深色 `[data-theme="dark"]` | 浅色 `[data-theme="light"]` | 使用场景 |
| --- | --- | --- | --- |
| `--shadow-ambient` | `0 18px 42px -14px rgba(0, 0, 0, 0.68)` | `0 14px 34px -12px rgba(15, 23, 42, 0.09), 0 4px 12px -4px rgba(15, 23, 42, 0.04)` | 实色卡片、海报框、轻玻璃浮层常态阴影 |
| `--shadow-card-hover` | `0 22px 46px -12px rgba(0, 0, 0, 0.82)` | `0 22px 42px -12px rgba(15, 23, 42, 0.16), 0 6px 16px -4px rgba(15, 23, 42, 0.08)` | 海报卡与续播卡悬停阴影 |
| `--shadow-modal` | `0 32px 72px -16px rgba(0, 0, 0, 0.85)` | `0 28px 60px -16px rgba(15, 23, 42, 0.22), 0 8px 20px -8px rgba(15, 23, 42, 0.08)` | 模态弹窗与强玻璃浮层阴影 |
| `--hero-fade-top` | `rgba(11, 13, 18, 0.42)` | `rgba(245, 246, 248, 0.36)` | ⚠️ 已定义未引用（`.hero-fade` 现为写死多段渐变） |
| `--hero-fade-mid` | `rgba(11, 13, 18, 0.62)` | `rgba(245, 246, 248, 0.68)` | ⚠️ 已定义未引用 |
| `--hero-fade-bot` | `#0B0D12` | `#F5F6F8` | ⚠️ 已定义未引用 |

### 4.5 首页 Hero 顶栏临时覆写变量

代码来源：`web/src/styles/theme.css:324-332`（`.top-nav.home-hero-top:not(.scrolled)`）
- `--text-primary: #F8FAFC`
- `--text-secondary: rgba(241, 245, 249, 0.78)`
- `--nav-pill-bg: rgba(15, 23, 42, 0.34)`
- `--nav-active-bg: rgba(255, 255, 255, 0.22)`
- `--border-subtle: rgba(255, 255, 255, 0.14)`
- `--win-btn-hover: rgba(255, 255, 255, 0.14)`

---

## 5. 业务常量色与未 Token 化高频色值

### 5.1 网盘品牌色（`web/src/pages/NetdiskPage.tsx:9-16`）

| 平台 | HEX | 背景处理 |
| --- | --- | --- |
| `quark`（夸克） | `#3B82F6` | `${color}22` |
| `alipan`（阿里） | `#6366F1` | `${color}22` |
| `uc`（UC） | `#F59E0B` | `${color}22` |
| `baidu`（百度） | `#2563EB` | `${color}22` |
| `tianyi`（天翼，预留） | `#0EA5E9` | `${color}22` |
| `pan115`（115，预留） | `#64748B` | `${color}22` |

### 5.2 海报加载失败兜底渐变（`web/src/components/PosterImage.tsx:15-21`）
按片名哈希循环选取 5 组 `135deg` 暗色渐变，终点统一收敛至 `#0B0D12`：
- 深蓝：`#0F172A → #1E3A8A → #0B0D12`
- 深紫：`#1E1B4B → #4C1D95 → #0B0D12`
- 深绿：`#064E3B → #0F766E → #0B0D12`
- 琥珀：`#451A03 → #B45309 → #0B0D12`
- 酒红：`#3B0764 → #9D174D → #0B0D12`

### 5.3 缺失的语义状态 Token（待未来升级）
当前全站多处直接散写以下状态色，详见 `docs/design-audit.md` #1：
- 成功：`rgba(16, 185, 129, 0.14)` + `#34D399` + `#10B981` / `#22C55E`
- 警告：`rgba(245, 158, 11, 0.10–0.14)` + `#FBBF24` / `#F59E0B` / `text-amber-200/300/400`
- 危险：`#EF4444` / `#DC2626`、`rgba(239, 68, 68, 0.14)` + `#F87171` / `text-red-400`

---

## 6. 附：1.x 旧版前端 Token 边界（仅供参考，勿在 V2 使用）

仓库保留的 Electron 1.x 旧版前端位于 `src/renderer/src/styles/tokens.css`，采用纯白极简体系（`--bg: #ffffff` / `#111318`，`--accent: #2563eb`，`--sidebar-w: 208px`，`--topbar-h: 56px`，自带 `--success`/`--warn`/`--danger` 及其 `-soft` 变体，密度档位为 `compact` / 默认 / `comfortable`）。该文件仅供维护 1.x 时参考，**严禁引入 `web/`**。
