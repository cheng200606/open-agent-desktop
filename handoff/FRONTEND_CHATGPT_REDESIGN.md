# 前端改造：ChatGPT 桌面端式任务工作台（T19 / T20 增量）

> 本轮把任务工作台（`desktop/src/renderer/components/task-workbench/*`）改造为更接近 ChatGPT 桌面端 / Codex 桌面应用的三区布局与交互：左侧可折叠任务侧栏、居中对话流（用户气泡 + 可折叠过程账本 + 审批检查点 + 结果/产物）、底部药丸 composer，右侧保留可折叠的审阅/产物面板。
> **保留**：全部既有 testid、IPC 名称、共享契约 `src/shared/ai/taskWorkbench.ts`、main 进程逻辑、只读模式语义、审批绑定路径与哈希的既有行为。
> **不改**：`references/`、`.m0/`、`.m1/`、18 个 locale、任何 `packages/agent-runtime*`。

---

## 0. 硬约束（沿用，未放松）

- 只用语义 token（`--background` / `--sidebar` / `--composer-surface` / `--info-*` / `--success-*` / `--warning-*` / `--error-*` / `--ring` / `--border-*`），颜色混合一律 `color-mix`，**不新增硬编码 hex/rgb/oklch**，light/dark 由 token 解析，不写本地 `dark:` 分支。
- 渲染进程只展示与收集决定；产物链接仍经 `resolveArtifactHref`；界面不出现密钥与原始思维链。
- 动效克制（150–220ms、位移 ≤ 8px）并对 `prefers-reduced-motion` 兜底。
- 不新增 npm 依赖；图标统一使用既有 `lucide-react` 线性图标。

---

## 1. 公开资料调研提炼

| 维度 | 可借鉴做法 | 本次取舍 |
|---|---|---|
| 侧边栏与会话管理 | ChatGPT 桌面端把 Chat / Work / Codex 合一，Recents 可排序、筛选、置顶；Codex 桌面应用用窄侧栏结构化呈现任务而非让工具调用滚过去；Claude Code 桌面端侧栏可按状态/项目筛选或分组 <https://help.openai.com/en/articles/6825453-chatgpt-release-notes> <https://codex.danielvaughan.com/2026/04/17/codex-app-workspace-pr-review-task-sidebar-artifact-viewer/> <https://code.claude.com/docs/en/desktop?src=p2> | 侧栏做「搜索 + 按时间分组 + 新建任务 + 可折叠」，分组用**游程分组**保证不重排、不新增 `li`（守住既有单测与 e2e 的行数契约） |
| 消息流与输入区 | ChatGPT 用户消息右对齐气泡、助手消息无气泡；composer 为大圆角药丸，模型/工具控件在输入框下方 <https://help.openai.com/zh-hant-hk/articles/9982051-using-the-chatgpt-windows-app> <http://www.shturl.cc/a8c2771bc4deb749b05ec30af3282f5c> | 用户气泡右对齐并复用 chat 主题的 `--chatgpt-user-bubble`；composer 圆角 + 单一焦点环，运行时/模型信息留在下方 |
| 工具调用过程展示 | Codex / Claude Code 把工具调用折叠为摘要行，可展开看细节；Cursor 3 提供 agent 面板与 diff 视图 <https://cursor.com/blog/cursor-3?ref=aifeed.dev> <https://claude.com/resources/articles/claude-code-desktop-redesign?asid=k7w2b9> | 账本保留「每步一行 + 展开详情」，新增**密度切换**（精简只留图标/序号/标签，详细显示摘要；精简模式下展开仍可看摘要） |
| 状态反馈 | Agent UX 共识：状态必须显式、审批门即人在环；Metacto 建议先预告 → 流式执行 → 内联展示结果 <https://arxiv.org/pdf/2603.10664v1> <https://www.metacto.com/blogs/ai-chat-ux-patterns-production> <https://learn.microsoft.com/pl-pl/microsoft-365/copilot/extensibility/plugin-mcp-apps-ui-guidelines> | 新增**阶段条**（排队/准备/执行/校验/审批/写入/完成），纯函数从 `state.changed` 事件 + 记录 + 失败码推导，**不伪造 plan 事件** |
| 快捷操作 | Claude Code 桌面端 `Ctrl+N` 新会话、`Ctrl+\` 侧栏、`Ctrl+Shift+D` 等 <https://code.claude.com/docs/en/desktop?src=p2> | 只接一条低风险绑定：`Ctrl+\` 折叠/展开任务侧栏（面板内 window keydown，带清理与 IME 守卫）；不接入全局命令系统（需改 `@shared/utils/command` 共享契约） |
| 空状态 | 行业一致做法：一句话问候 + 3–4 个 starter chip，点击**只预填 composer 不自动发送**，composer 保持视觉中心 <https://www.assistant-ui.com/elements/empty-state> <https://meta.koder.dev/specs/patterns/ai-welcome-screen/> <https://patterns.konigi.com/ai-assistants/first-run-state/> | 空态改为「线性图标 + 标题 + 一句说明 + 4 个 starter」，点击预填并把焦点移入输入框，绝不自动发送；保留既有 `tw-template` |
| 响应式布局 | ChatGPT 桌面端窄窗时侧栏收起、右侧面板转为浮层 <https://help.openai.com/en/articles/6825453-chatgpt-release-notes> | 沿用容器查询：`<48rem` 侧栏变顶部抽屉（高度 12rem）、流内边距收窄、`≥64rem` 审阅面板贴右 |
| 字体 / 图标 / 配色 | ChatGPT 外观设置提供 Color mode / Theme / Accent / Advanced（对比度、UI 字号），强调色同时影响气泡与按钮 <http://www.shturl.cc/d9899737f5b8722d799e5fc803ffc60c> <http://www.shturl.cc/48a49cb5379d138f3e819ff916b0c03a> | 全部映射既有语义 token，不引入独立色板；第三方提取的十六进制值仅作对照，**未写入代码** |
| 动效与细节 | assistant-ui 用 `index` 做 120ms + `index×70ms` 错峰入场；流式期间停止控件位置不变；中断保留部分内容并标记 interrupted <https://www.assistant-ui.com/elements/empty-state> <https://www.metacto.com/blogs/ai-chat-ux-patterns-production> | 入场统一 `oad-tw-rise`（200–220ms，位移 8px）；**停止按钮保持唯一且位置不变**（顶栏），composer 内只加不可聚焦的运行中提示 |

---

## 2. 优先级清单（结合当前项目结构）

### P0 —— 本轮已完成

| # | 事项 | 落地位置 |
|---|---|---|
| 1 | 阶段条：结构化「正在做什么 / 下一步」，失败码映射到阶段，取消/中断停在最后已知阶段 | `copy.ts`（`deriveTaskStages`）、`TaskWorkbenchPanel.tsx`（`StageRail`） |
| 2 | 空状态：图标 + 标题 + 说明 + 4 个 starter chip，点击只预填不发送 | `TaskWorkbenchPanel.tsx`（`EmptyState`）、`copy.ts`（`TASK_SUGGESTIONS`） |
| 3 | 侧栏 Recents 化：搜索、时间分组、新建任务、折叠、`Ctrl+\` | `TaskHistoryList.tsx`、`TaskWorkbenchPanel.tsx`、`TaskWorkspace.tsx` |
| 4 | 用户气泡右对齐 + composer 药丸化与焦点环 | `TaskWorkbenchPanel.tsx`、`task-workbench.css` |
| 5 | 过程账本密度切换（精简 / 详细） | `TaskWorkbenchPanel.tsx`（`TimelineLedger`） |
| 6 | 流式自动跟随 + 「滚动到底部」 | `TaskWorkbenchPanel.tsx`、`task-workbench.css` |
| 7 | 工作目录区 chip 化（输入文件以 chip 呈现） | `TaskWorkspace.tsx` |
| 8 | 全部既有 testid / 键盘顺序 / 审批焦点行为保持不变 | 见 §6 验证 |

### P1 —— 本轮已完成（低风险部分）

- 阶段条的失败/取消/中断语义（`skipped` / `failed` / `pending` 三态 + 尝试次数提示）。
- 图标统一为 `lucide-react` 线性图标；状态徽标仍用既有 `StateBadge`。
- 窄窗（`<48rem`）侧栏抽屉高度与浮动按钮位置调整；`prefers-reduced-motion` 兜底。
- 新增 19 个单测覆盖阶段推导、分组、搜索、预填不发送、密度、折叠与快捷键。

### P2 —— 本轮**未**做（附原因）

| 事项 | 未做原因 |
|---|---|
| 全局快捷键接入命令系统（`CommandProvider` + `@shared/utils/command`） | 需要改共享契约文件，且与并发改动冲突；本轮只做面板内 `Ctrl+\` |
| 「计划（plan）」视图 | 当前事件模型没有 plan 事件，只做状态/时间线推导，不伪造数据 |
| Normal / Thinking / Verbose 三档转录视图 | 现有事件只有 `runtime.event` / `tool.event`，缺少可分档的原始流 |
| Cherry 主布局（标签栏、应用侧栏、chat 消息流组件）大改 | `ChatContent.tsx` / `ChatContent.test.tsx` 正被并发修改，回归面过大；本轮只对齐任务工作台 |
| 新增文案走 i18next key 并同步 18 个 locale | 沿用 `copy.ts` 的 v0.1 中文常量例外，避免与并发 i18n 工作冲突 |
| 真实 GUI 截图、light/dark 逐项走查、e2e 回归 | 本轮未启动 Electron（避免与已有窗口并发），见 §6 |

---

## 3. 修改文件清单

| 文件 | 改动 |
|---|---|
| `desktop/src/renderer/components/task-workbench/copy.ts` | 新增阶段模型（`TASK_STAGES` / `taskStageOfState` / `taskStageOfFailure` / `deriveTaskStages`）、`TASK_SUGGESTIONS`、历史分桶（`historyBucket` / `HISTORY_BUCKET_LABELS`）；新增值导入 `isTerminalTaskState` |
| `desktop/src/renderer/components/task-workbench/TaskHistoryList.tsx` | 新增 `searchable` / `groupByTime` / `onNewTask` / `newTaskDisabled` / `headerSlot`；搜索框、游程分组、新建按钮、计数；行选中态改用 `--sidebar-accent`；默认关闭新特性以保持既有独立单测契约 |
| `desktop/src/renderer/components/task-workbench/TaskWorkbenchPanel.tsx` | 新增 `StageRail`、`EmptyState`、密度切换、自动跟随与「滚动到底部」、侧栏折叠 + `Ctrl+\`、`onNewTask` / `newTaskDisabled` props；顶栏重排；composer 药丸化；用户气泡右对齐 |
| `desktop/src/renderer/components/task-workbench/task-workbench.css` | composer 焦点环、用户气泡、阶段条 chip 状态底色、空态与 starter 微动效、浮动回到底部按钮、`.oad-tw-main` 定位基线、窄窗调整、reduced-motion 兜底 |
| `desktop/src/renderer/components/task-workbench/TaskWorkspace.tsx` | 新增 `handleNewTask`（清空当前会话视图回到空态）并透传 `onNewTask` / `newTaskDisabled`；工作目录区改为图标 + 圆角输入 + 输入文件 chip |
| `desktop/src/renderer/components/task-workbench/__tests__/taskWorkbenchChatLayout.test.tsx` | **新增**，19 个用例：阶段推导（成功/运行/取消/失败/无任务/状态映射）、分桶、阶段条 DOM、拒绝态阶段、starter 预填不发送、密度切换、侧栏折叠、`Ctrl+\`、新建任务、回到底部缺席、分组与搜索 |

未改动（保留并发同事的未提交修改）：`src/main/ai/taskWorkbench/*`、`src/renderer/components/task-workbench/useTaskWorkbench.ts`、`__tests__/taskWorkbench.test.tsx`、`__tests__/taskWorkspacePolling.test.tsx`、`src/renderer/pages/home/*`、`tests/e2e/smoke/*`。

---

## 4. 关键交互说明

1. **侧栏（Recents 式）**：标题 + 条数 + 「新建」按钮；搜索框按任务提示词、状态文案、产物名、模型、失败原因做子串过滤（无结果时显示「没有匹配的任务」）；行按**游程分组**归入 今天 / 昨天 / 本周 / 更早，组头是 `<p aria-hidden>`，**不新增 `li`、不重排**；时间戳无法解析时自动退回不分组。
2. **折叠与快捷键**：顶栏左侧按钮（`tw-history-toggle`，`aria-expanded`）折叠/展开侧栏；`Ctrl+\`（或 `Cmd+\`）等效，IME 组合中与带 Shift/Alt 时不触发。
3. **新建任务**：`TaskWorkspace` 清空当前任务视图回到空态；任务执行中（`locked`）时按钮禁用。
4. **空状态**：图标 + 「开始一个新任务」+ 一句说明 + 4 个 starter（模板 + 3 条建议）。点击**只预填输入框并聚焦**，不提交、不改写历史。
5. **阶段条**：仅在有任务时渲染；运行中阶段为 `active`，已完成为 `done`，失败阶段按失败码定位并标 `failed`，取消/中断时最后已知阶段标 `skipped`、其余保持 `pending`；`attempt > 1` 时提示「第 N 次尝试」。
6. **过程账本**：默认展开；「精简/详细」切换每步是否显示摘要（精简下展开详情仍可看到摘要行）；最后一步在非终态时标为当前步。
7. **自动跟随**：流式期间若读者未上滚则自动滚到底部；离开底部超过 32px 时出现「滚动到底部」浮动按钮。
8. **审批检查点**：行为不变——出现即聚焦「批准写入」，Tab 到「拒绝写入」，批准/拒绝各回调一次并带 `expectedRevision`；审阅面板仍位于 `role="dialog"` 内，`≥64rem` 时贴右侧、窄窗时回到卡片内。
9. **停止**：仍只有顶栏一个 `task-stop`；composer 运行中只显示不可聚焦的「执行中，可在上方停止」。

---

## 5. 视觉与交互改进点

- **布局**：侧栏 / 居中对话列（`max-width: 48rem`）/ 右侧审阅面板三区；顶栏收成「折叠按钮 + 标题 + 状态徽标 + 停止」，次要信息（运行时 · 模型 · 任务 ID）降为三级文本。
- **消息**：用户气泡右对齐、圆角 2xl、复用 chat 主题的 `--chatgpt-user-bubble`（深色下与聊天一致）；助手侧保持开放排版。
- **输入区**：药丸形 composer（`rounded-3xl`）+ 单一 `--ring` 焦点环（`focus-within`）；运行时/模型改为胶囊标签；发送按钮为圆形图标按钮。
- **状态**：阶段条用 chip 表达进度，激活态用 `--info-subtle`、失败态用 `--error-subtle`、未到达态降透明度；状态徽标与指标点沿用既有语义色。
- **图标**：统一 `lucide-react` 线性图标（侧栏折叠、审阅面板、产物、再次运行、回到底部、新建、搜索、目录、扫描），保留既有自绘 SVG 状态字形以维持 `task-state-indicator` 契约。
- **动效**：空态与新块统一 `oad-tw-rise`（200–220ms / 8px）；starter chip 悬停上浮 1px 并加深边框；全部在 `prefers-reduced-motion: reduce` 下降级为无动画。
- **可访问性**：新增控件均有 accessible name（`aria-label` / `aria-expanded` / `aria-pressed`）；阶段条为 `ol[aria-label="任务阶段"]`，每项带 `title` 说明；分组标题对读屏隐藏以避免重复朗读。

---

## 6. 需要验证的主要场景

**已执行并通过**

- `pnpm typecheck:web` —— 通过。
- `pnpm exec vitest run --project renderer src/renderer/components/task-workbench` —— 4 个文件 / 58 个用例全部通过（含并发同事新增的 `taskWorkspacePolling.test.tsx`）。
- 另跑 `src/renderer/pages/home/__tests__/ChatContent.test.tsx` —— 28 个用例通过（合计 85）。
- `pnpm exec oxfmt --write`（6 个文件）—— 已格式化。
- `pnpm exec oxlint --deny-warnings`（仅本轮 6 个文件）—— 无新增错误；唯一命中是**既有**目录命名规则 `naming(path-case): task-workbench`（未改动的 `taskWorkbenchInteractions.test.tsx` 同样触发，属目录级既有问题，本轮未重命名目录）。

**未执行（需人工 / 后续）**

- `pnpm test:e2e`（Playwright 冒烟）与 Electron 真实启动走查 —— 本轮**未**启动桌面端，避免与已有窗口并发。
- light / dark 两套主题的逐项视觉走查与前后截图对比（`handoff/evidence/*.png` 可作基线）。
- 仓库级 `pnpm lint` 当前为红：16 个错误全部位于**非本轮**文件（`src/main/ai/taskWorkbench/taskWorkbenchService.ts`、`wslHermesTransport.ts`、`src/shared/ai/taskWorkbench.ts`、`src/renderer/pages/home/ChatContent.tsx`、`src/renderer/pages/taskWorkbench/TaskWorkbenchPage.tsx`、`src/renderer/pages/plugins/__tests__/OpenAgentPluginsPage.test.tsx`）及上述目录命名规则，与本次改造无关。

**建议逐条走查的场景**

1. 首次进入（无任务）：居中空态 + 4 个 starter；点击任一 starter 只预填并聚焦，`onSubmit` 不触发。
2. 发送任务：阶段条从 排队/准备 推进到 执行；账本随事件增长并自动跟随到底部。
3. 审批出现：阶段条「审批」激活；`≥64rem` 时审阅面板贴右、窄窗时回到卡片内；焦点在「批准写入」，Tab 到「拒绝写入」。
4. 批准：进入「写入」→「完成」，产物卡出现「打开报告」。
5. 拒绝：阶段条「审批」标红；同一 `approvalId` 重放不再弹窗；`task-error` 显示 `approval_rejected`。
6. 执行中点「停止」：阶段条停在最后已知阶段并标为跳过；`task-result` 为中性「已取消」，页面无 `role="alert"`。
7. 失败码映射抽检：`validation_failed`→校验、`write_failed`/`disk_full`→写入、`gateway_offline`/`start_timeout`→准备、`timeout`/`process_exited`→执行。
8. 侧栏：搜索（按提示词/状态/产物/失败原因）、分组顺序与输入一致、「新建」回到空态、折叠与 `Ctrl+\`。
9. 账本密度：精简后每步只剩图标 + 序号 + 标签；展开详情仍含「摘要」行；17 步行数不变。
10. 长会话滚动：上滚后出现「滚动到底部」，点击回到底部；未上滚时按钮不出现。
11. 窄窗（`<48rem`）：侧栏变顶部抽屉、流内边距收窄、审阅面板不再绝对定位。
12. 只读（feature flag 关闭）：`任务内容`/`task-send`/目录输入/扫描禁用，侧栏搜索仍可用，历史可回看。
13. 键盘：textarea → Tab → 发送按钮；Enter 发送 / Shift+Enter 换行 / IME 组合中 Enter 不发送。

---

## 7. 来源

- OpenAI ChatGPT Release Notes：<https://help.openai.com/en/articles/6825453-chatgpt-release-notes>
- ChatGPT Windows 应用：<https://help.openai.com/zh-hant-hk/articles/9982051-using-the-chatgpt-windows-app>
- ChatGPT 外观设置：<http://www.shturl.cc/a8c2771bc4deb749b05ec30af3282f5c>、<http://www.shturl.cc/d9899737f5b8722d799e5fc803ffc60c>、<http://www.shturl.cc/48a49cb5379d138f3e819ff916b0c03a>
- Codex 桌面工作区（任务侧栏 / 产物查看 / PR 审阅）：<https://codex.danielvaughan.com/2026/04/17/codex-app-workspace-pr-review-task-sidebar-artifact-viewer/>、<https://openai.com/zh-Hans-CN/index/codex-for-almost-everything/>
- Claude Code 桌面端：<https://code.claude.com/docs/en/desktop?src=p2>、<https://claude.com/resources/articles/claude-code-desktop-redesign?asid=k7w2b9>
- Cursor 3：<https://cursor.com/blog/cursor-3?ref=aifeed.dev>、<https://cursor.com/changelog/04-02-26>
- Agent UX 论文与厂商指南：<https://arxiv.org/pdf/2603.10664v1>、<https://learn.microsoft.com/pl-pl/microsoft-365/copilot/extensibility/plugin-mcp-apps-ui-guidelines>、<https://www.metacto.com/blogs/ai-chat-ux-patterns-production>
- 空状态模式：<https://www.assistant-ui.com/elements/empty-state>、<https://meta.koder.dev/specs/patterns/ai-welcome-screen/>、<https://patterns.konigi.com/ai-assistants/first-run-state/>
- 上一轮基线：`handoff/FRONTEND_UPGRADE.md`（切片 D 调研与差距）、`handoff/status/T19-T20.md`（T19/T20 范围与未完成项）
