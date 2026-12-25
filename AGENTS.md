# TVBox Desktop 开发守则（Rust + Tauri 2）

适用于人工开发与 AI 协作。当前主线为 **Rust + Tauri 2（`src-tauri/`）+ React 19 / Tailwind CSS v4（`web/`）**。修改代码前先读相关上下文，遵循「最小完整改动」原则，不加未要求的抽象或兜底开关。

> 仓库内保留的 `src/`（Electron 1.x 旧版代码）仅作迁移参考，除非明确要求维护 1.x，否则勿修改或将其样式/逻辑混入 `web/` 与 `src-tauri/`。

## 1. 架构与安全红线

- **进程边界**：外网请求、凭证读写、网盘转存、本地 `axum` HTTP 代理（含图片/HLS/网盘 Range 转发与 M3U8 广告过滤）与磁盘 I/O 全部留在 `src-tauri/src/`；前端 `web/` 只通过 `web/src/api/tauri.ts` 调用 `#[tauri::command]` 与 Tauri Event。
- **IPC 与类型同步**：新增/修改/删除 Tauri Command 或数据结构时，必须同步更新 `src-tauri/src/lib.rs`、`src-tauri/src/types.rs`、`web/src/api/tauri.ts`、`web/src/types/index.ts`（涉及窗口/系统权限时同步 `src-tauri/capabilities/default.json`），并清理死命令与无用类型。
- **凭证保护**：严禁在日志、Toast、错误信息、测试输出或提交记录中泄露明文 `Cookie`、`BDUSS`、`STOKEN`、`token` 等网盘凭证；前端仅展示脱敏摘要，手动输入使用 `type="password"`。
- **便携数据目录**：运行期数据落在程序同级 `data/`（保持与 1.x JSON 格式兼容，原子写注意 Windows `EPERM` 重试）；严禁提交 `data/`、`dist/`、`src-tauri/target/`、`out/`、`release/` 及临时调试入口。
- **零重型原生编译依赖**：Rust 端优先纯 Rust crate（如 `reqwest` + `rustls`、`axum`、`scraper`），避免引入额外系统级 C/C++ 工具链依赖。

## 2. UI、设计系统与交互约定（`web/`）

- **遵循项目设计系统**：所有 UI 开发、改版与走查必须遵循项目设计系统规范（见 `docs/design-system.md`、`docs/ui-patterns.md`、`docs/design-tokens.md` 及 `.agents/skills/tvbox-design-system/SKILL.md`）。
- **优先复用公共组件与 Token**：优先复用 `web/src/components/`（`TopNav`、`VodCard`、`PosterImage`、`SearchInput`、`ScrollDock`、`Toast`、`ConfirmModal`、`AddSourceModal`、`DanmakuMatchModal`）与 `web/src/styles/theme.css` 变量及三级材质类（`.surface-glass-strong` / `.surface-glass-light` / `.surface-solid`）；**禁止使用原生 `window.confirm` / `alert` / `prompt`**。
- **保持视觉体系与三态兼容**：新页面不得随意创造新的视觉体系或破坏材质层级，必须同时兼容浅色、深色与跟随系统三态以及三档界面密度（`compact` / `standard` / `spacious`）；避免在自适应浅色底面上写死 `hover:bg-white/10`。
- **弹窗与快捷键**：弹窗统一支持点击遮罩与 `Esc` 关闭，破坏性操作一律调用 `useAppStore().openConfirm(...)`（`ConfirmModal`，默认聚焦「取消」并带 `role="alertdialog"`、`aria-labelledby`）。
- **滚动与状态记忆**：跨路由需保留滚动位置的页面复用 `web/src/utils/useScrollMemory.ts`（`useLayoutEffect` 同步保存/恢复，避免异步加载高度坍塌污染）；搜索页结果与筛选词保留在 Zustand `searchState`。
- **播放与选集**：长选集（> 40 集）复用 `web/src/utils/media.ts` 中的 `buildEpisodeGroups` 分组（同步正/倒序）；播放器采用 `App.tsx` 保活挂载，海报必须经由 `PosterImage` 通过本地代理加载。
- **文档与规范同步**：设计系统文档应与实际前端代码保持一致；只有经过分析确认的设计规范才可升级为全局规范，历史遗留不一致记录在 `docs/design-audit.md`，未经确认不得擅自批量重构。

## 3. 测试与校验（务实原则）

- **前端（`web/`）改动**：完成后必须运行：
  ```bash
  npm run v2:typecheck && npm run v2:build
  ```
- **Rust 后端（`src-tauri/`）改动**：完成后必须运行：
  ```bash
  cargo test --manifest-path src-tauri/Cargo.toml
  ```
  新增或修改核心后端逻辑（代理、M3U8 去广告、解析、存储、网盘）时补充对应 Rust 单元测试。
- **纯文案 / 注释 / 文档微调**：可跳过构建与测试，做必要的路径与格式核对；删除 Command、导出或 CSS 前后务必跑对应的 `typecheck` / `cargo check`。

## 4. 文档与发版同步

- **行为变化同步文档**：改动影响用户可见功能、交互流程、安装/卸载行为或常用脚本时，同步更新 `README.md` 与 `CHANGELOG.md`（文案保持与现网一致）。
- **发版清单**：
  1. 同步更新 `src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml`、`package.json` 版本号及 `CHANGELOG.md` 条目。
  2. 涉及 NSIS 安装/卸载逻辑时，确保覆盖升级与默认卸载均保留安装目录 `data/`。
  3. 发布前重新执行完整前端构建与 Tauri 打包核对产物，不复用旧版安装包。

## 5. Git 提交规范

- **按功能点拆分提交**：避免把无关功能、清理和发版文档混在一个提交中。
- **提交信息**：使用中文 Conventional Commits，如 `feat(v2): ...`、`fix(player): ...`、`refactor(ui): ...`、`docs(design): ...`、`chore(release): ...`。
- **保持工作区整洁**：使用 LF 行尾；删除无用文件、死导出、死 CSS 时顺手清理对应引用，不留备份/临时脚本。
