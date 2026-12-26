# TVBox Desktop UI 一致性审计报告（Design Audit）

> **审计范围**：当前活跃分支 `v2-tauri` 下的全部前端代码（`web/src/`，8 个页面 + 9 个公共组件 + `web/src/styles/theme.css`），并与仓库文档 `AGENTS.md` 及遗留 1.x 前端（`src/renderer/`）做边界比对。
>
> **审计原则**：仅做客观分析与规范化建议，**不修改任何现有业务代码或样式**；明确区分「缺陷/历史不一致」与「有意设计差异」。

---

## 审计总览

> **进度更新（2026-12-26）**：原审计 12 项问题中，**问题 1–6、8、9 已修复**；剩余 **问题 7（SVG 图标库）、10（字号收敛）、11（`.continue-card` 14px vs 16px）、12（`DanmakuMatchModal` 按钮圆角）** 仍保留作后续按需优化项。

| 优先级 | 原数量 | 关注重点 | 当前状态 |
| --- | --- | --- | --- |
| **P0（高）** | 2 项 | 浅色模式下悬停态隐形、语义状态色缺失且浅色对比度不足 | **已全部修复**（`var(--win-btn-hover)` + 双态 `--success`/`--warn`/`--danger` Token） |
| **P1（中）** | 6 项 | 海报卡三套实现、续播卡重复实现、空状态分散、弹窗形态不一、内联 SVG 缺少图标库、`AGENTS.md` 规范滞后于 V2 | **5 项已修复**（`VodCard`、`ContinueCard`、`EmptyState`、`NetdiskAuthModal` / `AddSourceModal`、`AGENTS.md`），仅剩内联 SVG 图标库 |
| **P2（低）** | 4 项 | 卡片圆角混用、字号刻度未走 Token、已定义未引用变量与死类名、模态框内按钮圆角不一致 | 死变量与死类名已清理；其余 3 项待后续按需收敛 |

---

## P0：高优先级问题（直接影响浅色主题可用性与视觉一致性）

### 问题 1：浅色模式下大量使用 `hover:bg-white/10` / `hover:bg-white/15` 导致悬停反馈几乎不可见
- **涉及页面 / 组件**：`TopNav`、`ScrollDock`、`SearchInput`、`SearchPage`、`DetailPage`、`HomePage`（切源下拉）、`DanmakuMatchModal`、`NetdiskPage`（鉴权弹窗关闭钮）
- **代码位置**：
  - `web/src/components/TopNav.tsx:153, 166, 179`
  - `web/src/components/ScrollDock.tsx:36, 49`
  - `web/src/components/SearchInput.tsx:43`
  - `web/src/components/DanmakuMatchModal.tsx:146`
  - `web/src/pages/DetailPage.tsx:593, 605, 617, 723`
  - `web/src/pages/HomePage.tsx:862`
  - `web/src/pages/NetdiskPage.tsx:708`
  - `web/src/pages/SearchPage.tsx:150, 229`
- **当前实现**：在浅色模式为 `#FFFFFF` / `rgba(255,255,255,0.88)` 的表面上，直接使用 Tailwind `hover:bg-white/10` 或 `hover:bg-white/15`。
- **不一致表现**：深色模式下悬停有明显提亮反馈；切换到浅色模式时「白底叠 10% 白」肉眼几乎无变化，破坏可交互提示。
- **是否属于有意差异**：否（暗色优先开发遗留的浅色适配缺陷）。
- **推荐规范化方向**：在 `theme.css` 中新增通用工具类（如 `.icon-btn-hover` 或 `.menu-item-hover`），统一绑定已有的 `var(--chip-hover)` 或 `var(--win-btn-hover)`；仅在固定深色遮罩之上（如 Hero 暗底、海报悬停条）保留 `hover:bg-white/*`。

### 问题 2：语义状态色（成功 / 警告 / 危险）未 Token 化，且浅色模式对比度偏低
- **涉及页面 / 组件**：`SourcesPage`、`NetdiskPage`、`DetailPage`、`SettingsPage`、`SearchPage`、`PlayerPage`、`DanmakuMatchModal`、`VodCard`、`HomePage`、`LibraryPage`
- **代码位置**：
  - 成功态：`SourcesPage.tsx:47-49, 552`（`#34D399`/`#10B981`）、`NetdiskPage.tsx:41-43`（`#34D399`/`#10B981`）、`SettingsPage.tsx:351`（`#34D399`）、`DetailPage.tsx:686`（`#22C55E`）
  - 警告态：`NetdiskPage.tsx:52-54, 384, 457`（`#FBBF24`/`#F59E0B`/`text-amber-400`）、`DetailPage.tsx:469, 633`（`text-amber-400`/`#F59E0B`）、`VodCard.tsx:25`（`text-amber-300`）、`HomePage.tsx:741, 1157`（`text-amber-200`）
  - 危险态：`SourcesPage.tsx:36-38, 427, 552`（`#F87171`/`#EF4444`/`text-red-400`）、`SearchPage.tsx:163`（`text-red-400`）、`DanmakuMatchModal.tsx:272`（`text-red-400`）、`theme.css:434-447`（`#EF4444`/`#DC2626`/`#F87171`）
- **当前实现**：未在 `theme.css` 定义双态语义色 Token，全部硬编码面向深色背景的浅亮色（如 `#34D399`、`#FBBF24`、`#F87171`），且成功绿在 `#10B981` 与 `#22C55E` 间混用。
- **不一致表现**：浅色模式下 `#34D399` / `#FBBF24` / `#F87171` 文字落在 `#FFFFFF` 实色卡片上对比度明显不足，阅读费力；同类成功/警告胶囊写法分散在各页。
- **是否属于有意差异**：否。
- **推荐规范化方向**：在 `web/src/styles/theme.css` 的 `[data-theme="dark"]` 与 `[data-theme="light"]` 中补齐 `--success` / `--success-text` / `--success-soft`、`--warn` / `--warn-text` / `--warn-soft`、`--danger` / `--danger-text` / `--danger-soft`（浅色文字采用深饱和度色值如 `#059669`、`#D97706`、`#DC2626`），并抽离统一的 `StatusBadge` 公共组件。

---

## P1：中优先级问题（组件复用与跨页体验一致性）

### 问题 3：竖版海报卡片存在 3 套并行实现，圆角、角标位置与键盘可访问性不统一
- **涉及页面 / 组件**：`VodCard`（`SearchPage`）、`HomePage`（`HomePosterCard`）、`LibraryPage`（收藏网格）
- **代码位置**：
  - `web/src/components/VodCard.tsx:10-50`（`.poster-frame`，`border-radius: 16px`）
  - `web/src/pages/HomePage.tsx:1129-1201`（`.home-poster-frame`，`border-radius: 14px`）
  - `web/src/pages/LibraryPage.tsx:271-334`（复用 `.home-poster-frame`，`border-radius: 14px`）
- **不一致表现**：
  1. 封面圆角不一致：`VodCard` 为 `16px`，首页与收藏页为 `14px`。
  2. 角标定位冲突：评分在 `VodCard` 位于左下（`bottom-2 left-2`，`text-amber-300`），在首页位于左上（`top-2.5 left-2.5`，`text-amber-200`）；备注在搜索/首页位于右上，在收藏页挪至左上（因右上被取消收藏 `×` 占用）。
  3. 交互与可访问性不同：`HomePosterCard` 与收藏卡支持 `role="button" tabIndex={0}`、`Enter/Space` 键盘打开与悬停操作条；公共组件 `VodCard` 缺少键盘访问支持与悬停行动条。
- **是否属于有意差异**：部分（收藏页需右上角删除按钮、首页提供直播入口属合理业务差异；但圆角、评分角标位置、键盘无障碍缺失属不一致）。
- **推荐规范化方向**：统一演进 `VodCard` 支持可选插槽/Props（如 `onPlay`、`onRemove`、`footer`），统一封面圆角（建议统一到 `var(--radius-lg)` 或 `14px` 之一）、角标视觉与键盘焦点支持。

### 问题 4：16:9 横版续播卡片及完播判定逻辑在首页与历史页重复实现
- **涉及页面**：`HomePage`、`LibraryPage`
- **代码位置**：
  - `web/src/pages/HomePage.tsx:96-143, 1032-1127`（`analyzeWatchState`、`formatRemainingMinutes`、`ContinueWatchingCard`）
  - `web/src/pages/LibraryPage.tsx:48-68, 373-501`（`analyzeHistory`、`formatRemaining`、内联 `<article className="continue-card">`）
- **不一致表现**：两处卡片视觉高度一致，但 JSX、完播算法（`>= 0.95 || <= 60s`）与剩余时间格式化完全重复；且「已看完」徽章在首页位于 `top-3 right-3`，在历史页位于 `top-2.5 left-2.5`（因右上角有移除按钮）。此外首页支持检测下一集并自动切为「播放下一集」，历史页点击已看完仅重新播放当前集。
- **是否属于有意差异**：右上移除按钮为历史页专属，但代码重复与间距微小偏移（`top-3` vs `top-2.5`）属历史演进遗留。
- **推荐规范化方向**：将 `analyzeWatchState` / `formatRemainingMinutes` 抽至 `web/src/utils/media.ts`，将 `ContinueWatchingCard` 提升为 `web/src/components/ContinueCard.tsx`（通过可选 `onRemove` Prop 兼容两页）。

### 问题 5：缺失统一 `EmptyState` 组件，各页面空状态结构与视觉落差大
- **涉及页面**：`HomePage`、`SearchPage`、`LibraryPage`、`SourcesPage`、`DetailPage`
- **代码位置**：
  - `HomePage.tsx:585-626`（520px 居中实色大卡片 + 64px 强调色图标块）
  - `SearchPage.tsx:297-319`（无卡片包裹 + 48px 灰底图标块）
  - `LibraryPage.tsx:336-370`（收藏空态：有 48px 图标块 + 双行动按钮）
  - `LibraryPage.tsx:504-513`（历史空态：**无图标块、无行动按钮**）
  - `SourcesPage.tsx:461-475`（无图标块 + 单行动按钮）
  - `DetailPage.tsx:405-420`（纯文字 + 单返回按钮）
- **是否属于有意差异**：首页无源首次引导卡作为产品 Onboarding 属于有意强化设计；但同在 `LibraryPage` 下的「收藏空态」与「历史空态」结构不一致属于遗漏。
- **推荐规范化方向**：在 `web/src/components/` 新增轻量 `EmptyState` 组件，统一图标容器（`48×48 rounded-2xl`）、标题（`15px`）、副说明（`13px`）与行动按钮区；首页首次引导继续保留其大卡特色。

### 问题 6：4 个模态弹窗在关闭按钮、焦点管理与抽取归属上不一致
- **涉及页面 / 组件**：`ConfirmModal`、`AddSourceModal`、`DanmakuMatchModal`、`NetdiskPage`（鉴权弹窗）
- **代码位置**：
  - `web/src/components/ConfirmModal.tsx:10-65`（无右上 `×`，自动聚焦取消钮，`max-w-[400px]`）
  - `web/src/components/AddSourceModal.tsx:44-119`（无右上 `×`，无初始聚焦，`max-w-[460px]`）
  - `web/src/components/DanmakuMatchModal.tsx:133-300`（有右上 `×`，`max-w-[700px]`）
  - `web/src/pages/NetdiskPage.tsx:693-830`（内联在页面中未抽离，有右上 `×`，`max-w-[440px]`）
- **不一致表现**：同为 `role="dialog"`，有的有右上关闭按钮有的没有；`AddSourceModal` 打开后不自动聚焦 URL 输入框；网盘鉴权弹窗达 140 行且直接内联在页面中。
- **是否属于有意差异**：`ConfirmModal` 作为 `alertdialog` 不放右上 `×` 强制明确选择属于合理差异；其余 3 个常规 `dialog` 应保持统一规范。
- **推荐规范化方向**：沉淀共享 `Modal` 壳层或统一 `dialog` 约定（统一右上 `×` 关闭钮、初始聚焦、遮罩+`Esc` 关闭），择机将网盘鉴权弹窗抽离至 `web/src/components/`。

### 问题 7：全站 34 处内联 `<svg>` 缺少集中图标组件，描边粗细不统一
- **涉及页面 / 组件**：全部 V2 组件与页面（共 34 处 `<svg>`）
- **代码位置**：`TopNav.tsx`、`SearchInput.tsx`、`ScrollDock.tsx`、`DanmakuMatchModal.tsx`、`HomePage.tsx`、`SearchPage.tsx`、`DetailPage.tsx`、`PlayerPage.tsx`、`LibraryPage.tsx`、`NetdiskPage.tsx`
- **当前实现**：相同图标（搜索放大镜、关闭 `×`、播放三角、向下箭头）在多个文件中重复手写 `<svg>`；`strokeWidth` 散落为 `1.3` / `1.35` / `1.75` / `1.8` / `1.9` / `2` / `2.1` / `2.2` / `2.3` / `2.4` / `2.6` 共 11 种粗细，且多数未加 `aria-hidden="true"`。
- **是否属于有意差异**：否（快速迭代期的手工复制遗留）。
- **推荐规范化方向**：参考 1.x 的 `icons.tsx` 经验，在 `web/src/components/` 建立轻量 `Icons.tsx`，将重复图标（Search、Close、Play、Star、Chevron、ExternalLink、ArrowLeft/Up/Down）集中管理并统一线宽（常规 `1.9–2.0`，微型 `<=12px` 用 `2.2`）。

### 问题 8：项目根 `AGENTS.md` 原文停留在 Electron 1.x（已同步更新）
- **涉及文件**：`AGENTS.md`
- **历史问题**：原 `AGENTS.md` 描述的是 Electron 1.x 架构与 `src/renderer/` 组件（`Switch`、`EmptyState`、`Poster`、`src/renderer/src/styles/tokens.css`），与当前 `v2-tauri`（Rust + Tauri 2 + `web/`）脱节。
- **当前状态**：已同步更新 `AGENTS.md` 至 Rust + Tauri 2 架构、校验命令（`npm run v2:typecheck && npm run v2:build`、`cargo test`）及 V2 设计系统治理规范。

---

## P2：低优先级问题（Token 治理与细节打磨）

### 问题 9：15 个 CSS Variable 已定义但从未被引用，且 `TopNav` 存在未定义类名
- **代码位置**：
  - `web/src/styles/theme.css`：共定义 69 个变量，其中 15 个零引用：`--font-mono`、`--radius-sm`、`--space-xs`、`--space-sm`、`--space-md`、`--space-lg`、`--space-xl`、`--text-xs`、`--text-base`、`--text-lg`、`--text-xl`、`--text-2xl`、`--hero-fade-top`、`--hero-fade-mid`、`--hero-fade-bot`。
  - `web/src/components/TopNav.tsx:153, 166, 179`：引用了 `.player-icon-btn`，但 `theme.css` 中无此规则定义。
- **推荐规范化方向**：在 Tailwind v4 `@theme` 中将上述字号/圆角/字体变量与工具类打通，或清理确认废弃的 `--hero-fade-*` 与死类名 `.player-icon-btn`。

### 问题 10：字号使用过于碎片化（25 种任意像素值）
- **代码位置**：全站 `.tsx` 文件（静态统计出现 `10.5px`、`11px`、`11.5px`、`12px`、`12.5px`、`13px`、`13.5px`、`14px`、`14.5px`、`15px`、`16px`、`16.5px`、`17px`、`18px`、`19px`、`20px`、`21px`、`24px`、`28px`、`30px`、`34px`、`36px`、`42px`、`46px`、`52px` 共 25 档，含大量 `0.5px` 小数步进）。
- **推荐规范化方向**：新开发尽量向整数核心梯队收敛：`11px`（角标/徽章）、`12px`（辅助说明）、`13px`（控件/紧凑正文）、`14px`（正文/设置标题）、`16px`/`18px`/`20px`（弹窗与区块标题）、`28px`（页面主标题）、`42–52px`（Hero/详情大标题）。

### 问题 11：卡片与次级容器圆角在 `12px` / `14px` / `16px` 间混用
- **代码位置**：
  - `theme.css:573, 614`（`.continue-card`、`.home-poster-frame` 为 `14px`）vs `theme.css:673`（`.poster-frame` 为 `var(--radius-lg)` = `16px`）
  - `NetdiskPage.tsx:557, 581, 597`（内嵌子卡 `rounded-[14px]`）vs `SourcesPage.tsx:397`（内嵌订阅行 `rounded-xl` = `12px`）
- **推荐规范化方向**：明确两级容器圆角：外层卡片统一 `16px`（`var(--radius-lg)`），内嵌子卡/输入控件统一 `12px`（`var(--radius-md)`）。

### 问题 12：模态框内次级按钮圆角风格不统一
- **代码位置**：`web/src/components/DanmakuMatchModal.tsx:171, 265` 使用 `rounded-[10px]`，而同一弹窗底部按钮（`279-294`）及其他所有弹窗（`ConfirmModal`、`AddSourceModal`、网盘弹窗）的按钮均使用全圆角 `rounded-full`。
- **推荐规范化方向**：输入框同行紧邻按钮与底部按钮可保留微区分，或统一采用 `rounded-full`（与设置页同行保存按钮 `SettingsPage.tsx:388` 保持一致）。

---

## 附：已确认属于「有意设计差异」的清单（勿盲目统一）

| 差异点 | 涉及页面 | 设计理由 |
| --- | --- | --- |
| 首页无 `max-w` 封顶且隐藏滚动条 | `HomePage` | 全宽影院 Hero + 海报流营造沉浸纵深感 |
| 详情页容器宽 `1280px` + 开放式无框选集 | `DetailPage` | 收束阅读与选集扫描宽度，避免巨型卡片破坏氛围 |
| 设置页容器宽 `1080px`（内容 `820px`）+ 左锚点 | `SettingsPage` | 控制表单行跨度，方便长列表分段跳转 |
| 播放页全视口锁高保活 + 隐藏顶栏中间导航 | `PlayerPage` + `TopNav` | 最大化视频舞台并确保跨子页跳转不断流 |
