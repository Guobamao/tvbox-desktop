---
name: tvbox-design-system
description: TVBox 项目专属 UI 设计系统。用于新页面设计、现有页面重构、公共组件开发、UI 样式调整和视觉一致性检查。执行相关任务时必须遵循项目现有设计语言，并参考对应的设计规范文档。只要涉及 TVBox 桌面端的新增页面、页面改版、组件封装、样式变量、浅色/深色主题适配、播放器或弹窗界面修改、海报/选集展示及 UI 走查，都应主动触发本技能。
---

# TVBox Desktop UI 设计系统执行指南

本技能用于确保 TVBox Desktop 的所有 UI 设计与前端实现延续项目既有视觉语言，避免风格割裂、重复造轮子或破坏浅色/深色/跟随系统三态体验。

> **双代代码边界**：本仓库当前主线分支为 `v2-tauri`，活跃 UI 位于 `web/src/`（Apple TV / Infuse 影院级玻璃态体系，`web/src/styles/theme.css` + Tailwind v4）。`src/renderer/` 为保留的 Electron 1.x 旧版纯白极简界面。除非用户明确要求维护 1.x，所有 UI 工作一律在 `web/src/` 进行，严禁将 1.x 的 Token 或类名混入 V2。

---

## 一、开发前必读（按需渐进加载文档）

所有设计规范的唯一事实来源位于 `docs/` 目录，执行任务前按涉及范围读取对应文档：

1. **开发任何新页面或启动任何 UI 任务前**：先读取 `docs/design-system.md`，对齐整体设计定位、三级材质分层、公共组件与影视业务规范。
2. **涉及页面布局、路由结构、导航或跨页交互时**：读取 `docs/ui-patterns.md`，明确应复用哪套页面模板，以及哪些页面差异属于有意保留。
3. **涉及颜色、字体、间距、圆角、阴影、密度或尺寸时**：读取 `docs/design-tokens.md`，直接复用既有 CSS Variable 与调色板。
4. **涉及现有界面改造、重构或一致性排查时**：先读取目标页面与关联公共组件的真实源码，并对照 `docs/design-audit.md` 区分「需规避的历史缺陷」与「有意设计差异」。

---

## 二、核心设计约束（必须遵守）

之所以坚持以下约束，是因为桌面影视客户端同时包含「影院沉浸浏览」与「高密度数据管理」两类场景，任何随意引入的新颜色、新圆角或盲目模糊都会快速破坏层次感与浅色模式可读性：

1. **优先复用现有公共组件与设计 Token**
   - 公共组件：`TopNav`、`VodCard`、`PosterImage`、`SearchInput`、`ScrollDock`、`Toast`、`ConfirmModal`、`AddSourceModal`、`DanmakuMatchModal`（位于 `web/src/components/`）。
   - 工具复用：长选集（`>40` 集）复用 `web/src/utils/media.ts` 的 `buildEpisodeGroups`；跨路由滚动位置复用 `web/src/utils/useScrollMemory.ts`；确认与轻提示复用 `useAppStore().openConfirm` / `showToast`。
   - 样式原语：优先使用 `web/src/styles/theme.css` 既有的 `.surface-glass-strong`、`.surface-glass-light`、`.surface-solid`、`.settings-card`、`.settings-row`、`.frosted-btn`、`.filter-pill`、`.seg-control`、`.cinema-input`、`.apple-switch`、`.cinema-slider`。

2. **严格遵守三级材质分层与视觉风格**
   - **Tier 1 强毛玻璃（`.surface-glass-strong`）**：仅用于模态弹窗、下拉菜单、搜索大胶囊、播放器控制栏/抽屉与滚动后的顶栏。
   - **Tier 2 轻毛玻璃（`.surface-glass-light`）**：仅用于 `Toast`、悬浮返回钮与 `ScrollDock`。
   - **Tier 3 实色卡片（`.surface-solid` / `.settings-card`）**：用于列表、表单、配置项、网盘工作台等正文承载容器。
   - 不得随意引入与项目影院级克制风格冲突的视觉体系（如高饱和渐变卡片、拟物重阴影、多强调色混用、侧边栏导航）。

3. **不得无故改变已有页面的信息架构**
   - 修改现有页面时，必须先通读该页面现有结构与状态流，保留用户已熟悉的入口位置、内容分组顺序与核心交互习惯。
   - 尊重经过验证的**页面专属差异**（详见 `docs/ui-patterns.md` 第 4 节）：如首页全宽无 `max-w` 与隐藏滚动条、详情页 `1280px` 开放式无框选集区、设置页 `1080px / 820px` 双栏锚点、播放页全视口锁高保活。

4. **新增组件必须符合既有组件规范**
   - 所有弹窗统一使用 `.modal-backdrop` + `.modal-panel.surface-glass-strong`，支持点击遮罩与 `Esc` 关闭；破坏性确认一律走 `ConfirmModal`（`role="alertdialog"` 且默认聚焦取消钮），**严禁原生 `window.confirm` / `alert` / `prompt`**。
   - 影视图片必须走 `PosterImage`（防盗链代理 + 容错渐变兜底），竖版海报严守 `2:3`，横版续播卡严守 `16:9`（`object-[center_24%]`）。
   - 布尔开关使用 `.apple-switch` 并声明 `role="switch"` 与 `aria-checked`。
   - 严禁在 UI、Toast 或错误文案中泄露明文网盘凭证（Cookie / BDUSS / STOKEN / token）；手动凭证输入框使用 `type="password"`。

5. **兼顾三态主题、密度与可访问性**
   - 所有颜色通过 `var(--*)` 适配 `dark` / `light` / `system`，**避免在主题自适应底色上使用 `hover:bg-white/10` 或 `hover:bg-white/15`**（浅色模式悬停几乎不可见，应改用 `var(--chip-hover)` 或 `var(--win-btn-hover)`）。
   - 网格间距与设置行高优先响应 `[data-density]`（`--grid-gap`、`--row-py`、`--row-px`、`--group-gap`）。
   - 仅使用现有动效曲线 `--ease-apple` 与时长阶梯（`150ms` / `240ms` / `250ms`），避免引入未受 `prefers-reduced-motion` 约束的持续重动画。

---

## 三、开发完成后的视觉一致性自检清单

每次 UI 改动收尾前，逐项核对：

- [ ] **主题双态检查**：浅色模式与深色模式下文字对比度、边框层次、悬停态、激活态与弹窗遮罩是否清晰可读？
- [ ] **材质与圆角检查**：弹窗/浮层用强玻璃、正文列表用实色卡；外层卡片圆角 `16px`、内嵌子卡/输入框 `12px`、按钮/标签胶囊 `9999px`？
- [ ] **复用与边界检查**：是否复用了现有组件/Token，没有引入原生弹窗或 1.x 样式类名？
- [ ] **交互与快捷键检查**：弹窗与下拉菜单是否支持点击外部与 `Esc` 关闭？需要跨路由记滚动的页面是否接入 `useScrollMemory`？
- [ ] **文档同步检查**：若本次改动新增了经确认的全局组件或设计 Token，是否同步更新了 `docs/design-system.md`、`docs/design-tokens.md` 或 `docs/ui-patterns.md`？
- [ ] **只升级经确认的规范**：不在需求范围外顺手批量重构历史不一致样式；如发现新问题，先记录至 `docs/design-audit.md`。
