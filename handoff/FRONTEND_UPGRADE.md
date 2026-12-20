# Open Agent Desktop 前端改造调研与规划（切片 D）

> 范围：只做调研与规划，不改任何代码。本文「现状」以本轮 Read/Glob/`git status` 核对到的当前文件为准；切片 A/B/C 已落盘，下文区分「已落地」与「仍待办」。
>
> 切片分工与落地状态（A/B/C）：
> - **A（已落地）**：`task-workbench` 面板重构。组件目录 `desktop/src/renderer/components/task-workbench/`；正式页面 `desktop/src/renderer/pages/taskWorkbench/TaskWorkbenchPage.tsx`，经 IPC 接主进程编排。
> - **B（已落地）**：主题壳层 `desktop/src/renderer/assets/styles/chatgpt-theme.css`（142 行，`@layer app`）、`ConversationGreeting` 建议词能力、`Sidebar/SidebarList.tsx` 与 `Sidebar/primitives.tsx` 类名级小改；`assets/styles/index.css` 已加入 `@import './chatgpt-theme.css' layer(app);`。
> - **C（已落地）**：`desktop/src/renderer/assets/styles/chatgpt-messages.css`（75 行，`@layer app`，过程组/思考块/探索折叠头状态图标与脉冲动画）；`blocks/MessageProcessGroup.tsx`、`blocks/ThinkingBlock.tsx`、`blocks/ToolBlockGroup.tsx`、`tools/agent/AgentToolCallCard.tsx` 及对应测试。

## 0. 硬约束（所有规划必须满足）

| 约束 | 依据 | 落地要求 |
|---|---|---|
| Electron + Cherry Studio 衍生 | 根 `AGENTS.md`、`desktop/CLAUDE.md`；`desktop/` 为 CherryHQ/cherry-studio 工作副本 | 复用现有会话、消息流、工具卡、composer 与 `@cherrystudio/ui`，不另起前端框架 |
| 语义 token | `desktop/DESIGN.md` §3、`packages/ui/docs/variable-catalog.md` | 只用 `background/card/popover/foreground/muted-foreground/primary/destructive/success/warning/info/error/side*` 等角色；禁止硬编码 hex/rgb/rgba/oklch 与页面级 `--color-*` |
| light/dark 独立 | `desktop/DESIGN.md` §1、§3 | 通过语义 token 出双主题，不在组件内写 `dark:` 本地配色分支；新组件两种主题都要复核 |
| 禁止页面级 glass/blur | `desktop/DESIGN.md` §5：“do not invent page-local glass, scrim, or blur tokens” | 不用 `backdrop-blur`/玻璃拟态页面壳层；浮层用共享 popover 原语与表面色分层 |
| i18n | `desktop/CLAUDE.md` i18next 规则；`desktop/src/renderer/i18n/locales/` 共 18 个 locale | 用户可见文案优先走 i18next key；当前仅侧栏入口标签 `title.task_workbench` 接入（zh-cn/en-us），工作台面板与页面主体仍是组件内中文常量（v0.1 例外），后续补 key 并同步其余 locale |
| 无外部字体/新依赖 | 根 `AGENTS.md`「不得引入新 npm 依赖」（T04 规格同） | 复用现有字体栈（`assets/styles/font.css`）、Tailwind、现有 Lucide 图标；不引外部字体包或新 UI 库 |
| 渲染进程不持写盘权限 | `handoff/DESIGN.md` 契约；渲染层只展示与收集决定 | 产物链接走受控转换（相对路径/http(s)，拒绝 `javascript:`/`data:`/绝对路径/`..`） |

## 1. 公开资料调研提炼

> 下列 URL 均来自本轮 `general_search` / `web_fetch` 真实检索与抓取；未在公开来源核实的内容已在第 5 节标注。采用判定：**直接采用**（模式可照搬）/ **适配采用**（按 OAD 约束改造后使用）/ **不采用**（与约束或首版范围冲突）。

### 1.1 ChatGPT 桌面端（Chat / Work / Codex 合并壳层）

- URL：https://help.openai.com/en/articles/6825453-chatgpt-release-notes （OpenAI Help Center，已抓取核对）
- 要点：
  - 桌面端用全局切换器区分 Chat（问答）/ Work（端到端任务）/ Codex（开发）；Chat 与 Work 会话合并进 Recents，支持排序、筛选、置顶。
  - 桌面 Work 经用户授权可使用本地文件与桌面应用；内置浏览器收集网页信息；Cloud Work 跨 web/mobile/desktop 同步，本地会话保留在本机。
  - 侧栏可置顶聊天与项目，Recents 可合并列表或按项目分组；移动端侧栏简化为横向栏。
  - 产物侧（Canvas/Code Blocks）在聊天内可内联编辑、预览、分屏审阅。
- 对 OAD 的启示：
  - 首版是「文件任务 + 历史回看」，会话列表应能区分普通聊天与任务型会话，并给出任务状态与产物入口。
  - 任务模型/数据去向提示、本地与云端边界（OAD 本地工作区、外部网关转发）需要在壳层显式说明。
- 判定：**适配采用**——Recents 合并/置顶/分组思路用于侧栏（P1）；三模式并行壳层、跨端同步、内置浏览器不采用（超首版范围，见 §5）。

### 1.2 Claude Code（CLI / IDE / Desktop 审批与过程反馈）

- URL：https://code.claude.com/docs/en/changelog （已抓取核对）；镜像：https://docs.anthropic.com/en/release-notes/claude-code
- 要点（changelog 条目）：
  - 审批提示 UX：Tab 提示移到底部、Yes/No 标签带上下文占位；后台 agent 与子代理在被拒绝后可换方案继续；skills 执行中逐步展示工具调用。
  - 等待首个 token 时改进 spinner 反馈；spinner 内 token 计数包含后台 agent；异步 agent 增量输出提升主线程可见性与可控性。
  - 「Interrupted」颜色由红改为灰，降低误告警；权限提示、plan mode 进入不再重复打扰。
  - 后台 agent 支持在后台运行；长任务 MCP 进度通知不再丢弃，后台任务展示最新进度。
- 对 OAD 的启示：
  - 审批卡需要上下文化文案（目标路径/基线哈希/内容摘要），而不是泛化「允许/拒绝」；拒绝后不重复弹同一申请（与 T04/契约一致）。
  - 过程反馈分级：spinner 表达等待，工具调用逐步可见，当前步骤高亮；中断态用中性色而非危险红。
  - 子任务/后台任务的进度与结果需要可归并、可回看。
- 判定：**适配采用**——审批文案、分级过程反馈、中断中性色、后台进度可见性；CLI 原生交互、VSCode 扩展专属改动不采用。

### 1.3 Cursor 3.0（以 agent 为中心的工作区）

- URL：https://cursor.com/changelog/04-02-26 （changelog，已检索）；公告：https://cursor.com/blog/cursor-3 （已抓取核对）
- 要点：
  - Agents Window：本地/worktree/云端/远程 SSH 多环境并行跑多个 agent；侧边栏汇总所有来源（移动端/Web/桌面/Slack/GitHub/Linear）启动的 agent；云端 agent 产出演示与截图供确认。
  - Agent Tabs 并排/网格多聊；`/worktree` 隔离改动；`/best-of-n` 多模型并行后比较；长任务可在本地与云端之间交接，离线继续。
  - 新 diffs 视图：编辑/审阅/暂存/提交/PR；agent 面板溢出时出现「滚动到底部」按钮；历史 transcript 进入 at-mention 搜索。
- 对 OAD 的启示：
  - 任务工作台需要产物审阅区（差异/来源/校验结果）与明确的「打开产物」入口；过程时间线支持折叠与定位。
  - 侧栏汇总任务状态（运行中/待批/失败/完成/已取消），历史可被检索与回看。
- 判定：**部分采用（P2）**——并行 agent 窗口、多环境交接、云端/本地迁移、best-of-n 不在首版；diff 审阅与产物确认、历史检索作为 P1/P2 储备。

### 1.4 Anthropic：Building Effective Agents

- URL：https://www.anthropic.com/engineering/building-effective-agents （已抓取核对）
- 要点：
  - 三原则：设计保持简单；优先透明，显式展示规划步骤；精心设计 agent-computer interface（工具文档化、可测试、防错）。
  - Agent 循环：命令/讨论明确目标后独立执行，每步从环境取「ground truth」（工具结果/执行结果），在检查点或受阻时回到人类；设停止条件控权。
  - 工具格式应贴近模型在自然文本中见过的形式；参数命名/描述像给 junior 写 docstring；用 poka-yoke 让参数更难出错。
- 对 OAD 的启示：
  - 界面把「规划步骤 → 工具结果 → 检查点审批 → 完成/失败」分段可见，透明但不堆砌原始 trace。
  - 审批是检查点而非连续弹窗；工具/动作在 UI 上给出明确边界（只读/写入/外发）。
- 判定：**直接采用**（透明、检查点、分段可见）；复杂框架抽象层不采用（OAD 复用现有 ACP 与 Cherry 组件）。

### 1.5 LangChain 前端 SDK：agent 应用 UI 模式

- URL：https://docs.langchain.com/oss/python/langchain/frontend/overview （已抓取核对）
- 要点：
  - 同一 hook 暴露持久线程状态、工具调用生命周期、中断、检查点历史与自定义状态值；UI 可成为长任务的控制面。
  - 能力表：工具调用按 pending/completed/failed 渲染专用卡片；interrupts 暂停等待批准/编辑/补充信息并从断点恢复；checkpoints 支撑编辑/重试/分支/审计/时间旅行；嵌套执行不压平成一条不可读流。
  - 选型问题：理解在做什么 → 工具调用+推理；安全批准敏感动作 → human-in-the-loop；运行中继续发工作 → 消息队列；离开再回来 → 重join 流；从早先轮次编辑/重试 → 分支与时间旅行。
- 对 OAD 的启示：
  - 任务工作台状态模型对齐：任务状态、事件 seq、审批中断、产物、校验记录作为可渲染的结构化状态，而不是纯聊天文本。
  - 工具卡三态（等待/成功/失败）与审批中断位是现有 `AgentToolCallCard` 族的增强方向。
- 判定：**适配采用**——工具卡片生命周期、中断/审批、结构化状态展示；checkpoint 分支/时间旅行、生成式 UI 属 P2。

### 1.6 Langfuse：agent 可观测性（trace 视图）

- URL：https://langfuse.com/blog/2024-07-ai-agent-observability-with-langfuse （已检索）
- 要点：完整观测记录 LLM 调用、工具调用（选中工具与参数）、控制流（子代理/交接/循环次数）、上下文（提示版本/检索文档）、会话与用户分组、质量反馈。
- 对 OAD 的启示：面向用户的任务视图只放摘要与可定位差异；完整 trace/日志留作调试侧，且只存脱敏摘要（契约要求）。
- 判定：**不采用为产品界面**（观测平台定位不同）；其「记录控制流与工具参数」的思路用于 P2 调试视图与主进程日志脱敏设计。

### 1.7 Agent UX 模式：渐进披露（第三方综述）

- URL：https://kagan.ai/catalog/vol-13/ （第三方目录，已检索；非官方一手来源，结论需结合其他来源复核）
- 要点：hide-everything 缺乏信任，show-everything 认知过载；主流解法是**渐进披露**——摘要常驻（最终结果为主内容），推理/工具调用按需展开，完整 trace 留给高级用户；Claude 扩展思考块默认折叠、ChatGPT 推理点击可见。
- 对 OAD 的启示：工具过程默认折叠为一行摘要（工具名+结果/状态），展开看参数与输出；任务时间线给汇总，细节二次点击。
- 判定：**适配采用**（渐进披露层级）；第三方论断仅作旁证，不单独作为设计承诺依据。

### 1.8 Computer Use Agent UX 设计空间（学术分类）

- URL：https://arxiv.org/html/2602.07283v1 （arXiv 预印本，已检索）
- 要点：面向 computer-use agent 的 UX 分类：用户提示、活动可解释性、用户控制、任务结束标识、任务预览。
- 对 OAD 的启示：OAD 首版不做桌面控制，但「任务结束标识」「活动可解释性」「停止控制」与验收 A04/A06 直接对应。
- 判定：**适配采用**（结束标识/可解释性/停止控制）；桌面自动化与浏览器控制属 M4 路线，不在本次。

### 1.9 补充：Claude.ai 桌面/cowork 变更

- URL：https://claude.com/docs/cowork/changelog （已检索）
- 要点：会话删除前警告将丢失哪些文件；设置中可编辑 Claude Code 本地配置；SSH 主机版本要求记录。
- 对 OAD 的启示：历史/会话删除需说明关联产物影响；设置入口与任务运行时配置可见。
- 判定：**适配采用**（删除前影响提示）；SSH/企业托管设置不采用。

### 1.10 调研结论汇总

| 模式 | 来源 | 判定 | OAD 落点 |
|---|---|---|---|
| 摘要常驻 + 按需展开 + 完整 trace 三级披露 | 1.7 / 1.4 / 1.5 | 适配采用 | C：工具卡/过程时间线折叠层级 |
| 上下文化审批卡（路径/哈希/摘要，拒绝不重弹） | 1.2 / 1.5 / 契约 | 直接采用 | A：审批区；C：工具审批结果 |
| 工具调用三态卡片（等待/成功/失败） | 1.5 / 1.2 | 适配采用 | C：`AgentToolCallCard` 族 |
| 中断中性色、失败/取消/中断分色 | 1.2 / 契约 | 直接采用 | A/C：状态文案与语义色 |
| 侧栏会话汇总：置顶/分组/状态/检索 | 1.1 / 1.3 | 适配采用 | B：侧栏（P1 增强） |
| 产物差异审阅 + 打开产物 + 历史回看 | 1.3 / 1.1 | 适配采用 | A：产物区；P1 历史检索 |
| 长任务进度可见、后台进度不丢 | 1.2 | 适配采用 | A：进度区/时间线 |
| 多 agent 并行、本地/云端交接、best-of-n | 1.3 | 不采用（首版） | P2/M4 路线 |
| 完整 trace 调试台、分支/时间旅行 | 1.6 / 1.5 | 不采用（首版） | P2 路线 |
| 桌面控制/浏览器自动化 | 1.8 / 1.1 | 不采用（首版） | M4 路线 |

## 2. 现状差距分析

> 路径均为相对 `desktop/`，已用 Glob/Read 核对存在；现状描述基于本轮读到的代码。

### 2.1 侧边栏与会话管理

- 证据：
  - `src/renderer/components/chat/resourceList/TopicResourceList.tsx`、`SessionResourceList.tsx`、`base/ResourceList.tsx`、`base/ResourceListGroups.tsx`、`base/ConversationRowStatus.tsx`、`base/useResourceListPinnedState.ts`
  - `src/renderer/pages/home/Tabs/components/topics/Topics.tsx`、`TopicListBody.tsx`
  - `src/renderer/components/app/Sidebar.tsx`（应用快捷栏，本轮未改）；B 落地的类名级小改：`src/renderer/components/Sidebar/SidebarList.tsx`（导航项 `min-h-9 rounded-lg`）、`src/renderer/components/Sidebar/primitives.tsx`（头像 fallback 由蓝紫渐变改为 `bg-secondary text-secondary-foreground`）
- 现状：会话按资源分组、支持置顶、悬停预览；行状态覆盖 `approval/pending/error/done`（`ConversationRowStatus.tsx`）；应用侧栏为快捷项注册表，新增任务工作台入口标签走 i18n key。
- 差距：
  1. 普通聊天与任务型会话未在列表上区分，任务阶段/产物入口缺失（任务工作台目前是独立页面 `pages/taskWorkbench/`，未嵌进会话侧栏）。
  2. 行状态只有四态，缺少 `cancelled/interrupted/rejected/validating/awaitingApproval` 等任务语义（与 `task-workbench` 状态集不对齐）。
  3. 无工作区/任务类型过滤；历史检索依赖现有全局搜索，任务产物不可直接定位。
  4. 新建任务入口未在聊天会话侧栏显式出现；B 只调整了导航项与头像 fallback 的视觉，未改会话列表数据模型。

### 2.2 消息流与输入区

- 证据：
  - `src/renderer/components/chat/messages/MessageList.tsx`、`messages/list/MessageVirtualList.tsx`
  - `src/renderer/components/composer/ComposerSurface.tsx`、`ComposerCore.tsx`、`variants/ChatComposer.tsx`、`ConversationComposerStage.tsx`
- 现状：虚拟滚动消息流、分组/菜单/导出齐全；composer 已有 token 插入、粘贴拖拽、建议词、工具面板与排队跟进。任务工作台已有独立正式页面（`pages/taskWorkbench/TaskWorkbenchPage.tsx`，自带 composer 卡）。
- 差距：
  1. 消息流是对话式结构，任务阶段（排队/准备/执行/校验/待批/提交/完成）需要以结构化卡片嵌入聊天流，而非只出现在独立工作台页面。
  2. 工作台尚未嵌进 Home/Agent 聊天会话页；聊天内任务输入、排队与停止态未与现有 composer 打通。
  3. 任务运行中输入区的禁用/排队/停止态在通用 composer 层未定义（工作台 composer 卡内部已有禁用/停止态）。

### 2.3 工具调用过程展示

- 证据：
  - `src/renderer/components/chat/messages/tools/agent/AgentToolCallCard.tsx`（C 已改）、`AgentExecutionTimeline.tsx`、`AgentTool.tsx`
  - `messages/blocks/ToolBlockGroup.tsx`、`MessageProcessGroup.tsx`、`ThinkingBlock.tsx`（C 已改）；分组摘要 `blocks/toolGroupDigest.ts`；过程状态图标与脉冲 `assets/styles/chatgpt-messages.css`
  - `messages/tools/frame/ToolStatusBadge.tsx`、`tools/shared/GenericTools.tsx`（`toolPhaseToStatus`）
- 现状：工具卡按身份/阶段/输入/审批渲染；过程组头与四态状态图标（pending 空心圆 / running 脉冲 / done 对勾 / failed 叉）已落地；时间线用 deferred preview 限制输出体积；分组与折叠有基础。
- 差距：
  1. 过程折叠层级与摘要口径仍不统一：长工具序列缺「当前步骤」高亮与整组汇总的一致呈现。
  2. 工具审批结果（批准/拒绝/过期）与任务级状态分离，用户需跨卡片判断。
  3. 只读/写入/外发类动作在卡片上的边界标识不一致；部分工具详情依赖 `DeferredToolDetails` 延迟展开。

### 2.4 状态反馈

- 证据：
  - `messages/blocks/ErrorBlock.tsx`、`RetryStatusBlock.tsx`、`MessageCompactionStatus.tsx`
  - `resourceList/base/ConversationRowStatus.tsx`
  - `components/task-workbench/copy.ts`（22 项 `TaskFailureCode` 可读原因与恢复建议）
- 现状：消息内错误块/重试块/行徽标；工作台已按错误码给原因+恢复提示；终态（成功/失败/取消/中断/已拒绝）在工作台面板区分并配语义色。
- 差距：
  1. 消息流与侧栏对 `failed/cancelled/interrupted/rejected/validation_failed/timeout/process_exited` 的语义色调未完全对齐（Claude Code 经验：中断应中性，不应红）。
  2. 普通聊天路径里中断/失败区分不明显；迟到事件覆盖终态的防护目前仅在工作台 hook 层。
  3. 错误恢复操作（重试/查证/重新审批）在消息菜单与错误块之间未形成一致入口。

### 2.5 快捷操作

- 证据：
  - `composer/ComposerPromptSuggestion.tsx`（Tab 接受建议）、`composer/tools/`（工具按钮注册表）
  - `variants/AgentComposer.tsx`、`messages/frame/MessageMenuBar.tsx`、`frame/messageMenuBarActions.tsx`
- 现状：输入建议词、工具按钮、消息菜单（复制/导出/编辑/重生成等）齐备。
- 差距：
  1. 任务级快捷操作（停止、重试、打开产物、再次审批、查看校验差异）未进入消息菜单与键盘快捷体系。
  2. 建议词与任务场景无关，无「选择工作目录 / 汇总待办」类任务引导。
  3. 图标按钮的可访问名称与 tooltip 需在任务卡片复核（DESIGN.md §6）。

### 2.6 空状态

- 证据：
  - `shell/ConversationGreeting.tsx`（B 落地：大标题 `text-2xl font-semibold tracking-tight`，可选 `suggestions`  pills 与 `onSuggestionSelect`，`role="group"`，hover 上浮 0.5rem 且 `motion-reduce:translate-y-0`）、`shell/ConversationCenterState.tsx`、`shell/ConversationStageCenter.tsx`
  - 测试：`shell/__tests__/ConversationGreeting.test.tsx`；调用点：`src/renderer/pages/home/ChatContent.tsx`（第 14、446 行）、`src/renderer/pages/agents/AgentChat.tsx`（第 1124 行）
- 现状：问候组件 = 头像 + 标题两行；已具备建议词按钮能力并有单测；loading 有骨架（`messages/layout/MessageListLoading.tsx`，相对 `chat/`）；empty 分支返回空容器。
- 差距：
  1. 两个正式会话调用点（Home / AgentChat）尚未传入 `suggestions`/`onSuggestionSelect`，任务导向引导（工作目录选择、示例任务、模型与数据去向提示）未在首屏呈现。
  2. 空状态与停靠 composer 的视觉连接弱；无最近/置顶任务的就近入口。
  3. 建议词数据来源（固定示例 / 历史任务 / 上下文推荐）尚未定义。

### 2.7 响应式布局

- 证据：
  - `shell/ChatNarrowWidthHandles.tsx`、`shell/useChatNarrowWidthResize.ts`、`shell/paneWidthPolicy.ts`、`shell/useElevatedComposerInset.ts`、`layout/NarrowLayout.tsx`
- 现状：已有窄宽识别、面板宽度策略、composer 内缩与窄屏布局组件。
- 差距：
  1. 工作台历史栏已有 760px 断点（上栏 ↔ 侧栏）；但会话+产物双栏断点未覆盖任务场景，审批对话框窄窗宽度与焦点回退未纳入现有宽度策略。
  2. 工作台面板在窄窗下的堆叠/抽屉策略尚未与 `shell/ChatNarrowWidthHandles.tsx`、`paneWidthPolicy.ts` 对齐。

### 2.8 字体 / 图标 / 配色

- 证据：
  - `assets/styles/font.css`、`assets/styles/index.css`、`desktop/DESIGN.md` §3/§4、`packages/ui/docs/variable-catalog.md`
  - 图标：`components/app/Sidebar.tsx` 用 `lucide-react`；`messages/tools/agent/agentToolIcons.tsx`
- 现状：共享字体栈；语义角色色；Lucide 单色图标经 `currentColor` 继承控件前景。工作台卡片与 CSS 均只用语义 token/color-mix，未声明原始配色。
- 差距：
  1. 工作台卡片需在真实 light/dark 下逐项复核：无本地 hex/rgb、无 `dark:` 分支、图标 rest/hover/selected/disabled 角色一致。
  2. 状态图标（运行/成功/警告/错误/中性）与现有 `ToolStatusBadge`/行状态徽标取色口径需统一。

### 2.9 动效细节

- 证据：
  - `assets/styles/animation.css`（关键帧集合）、`assets/styles/index.css`（多处 `@media (prefers-reduced-motion: reduce)` 兜底）
  - `chat/motion/composerDockMotion.ts`、`messages/blocks/useMinimumDisplayDuration.ts`
- 现状：关键帧动画、composer 停靠过渡、最小展示时长 hook；DESIGN.md §6 要求动效解释状态/空间过渡并尊重 reduced-motion。主题/消息/工作台三处新 CSS 均带 `prefers-reduced-motion: reduce` 兜底。
- 差距：
  1. 长列表/审批出现/产物浮现等过渡需核对最小时长与降级；工作台入场动画（`oad-tw-rise` 200ms）在真实界面的节奏待 GUI 复核；不得引入页面级玻璃/模糊壳层（§0）。

### 2.10 任务工作台（改造前现状 + 切片 A 已落地）

- 改造前基线（T04 回放桩）：入口（运行时/模型/数据去向提示/requestId 去重）、进度区、审批区、错误区、产物区、历史列表、键盘可达；回放桩驱动，无真实 IPC 依赖。
- 证据（A 落地，均已核对存在）：
  - 组件：`components/task-workbench/TaskWorkbenchPanel.tsx`（重写）、`TaskHistoryList.tsx`、`copy.ts`、`index.ts`、`useTaskWorkbench.ts`、`TaskWorkbenchPreview.tsx`、`task-workbench.css`（89 行，`@layer app`）
  - 正式页面：`pages/taskWorkbench/TaskWorkbenchPage.tsx`；路由 `routes/app/task-workbench.tsx`
  - 测试：`__tests__/taskWorkbench.test.tsx`（原 21 条未改且全过）、新增 `__tests__/taskWorkbenchInteractions.test.tsx`（13 条）
- 已落地的布局与交互：
  1. **历史会话侧栏**：默认在主列上方、`max-height: 16rem` 滚动；`min-width: 760px` 切双栏，历史栏宽 17rem（`task-workbench.css` `.oad-tw-history-pane` / `@media (min-width: 760px)`）。
  2. **居中主列**：`.oad-tw-stream` 与 `.oad-tw-composer-shell` `max-width: 48rem`（≈max-w-3xl）、水平居中；顶栏标题/状态 pill/停止按钮同样 `max-w-3xl` 内对齐。
  3. **底部吸底 composer 卡**：textarea 自动增高（上限 192px）；Enter 提交 / Shift+Enter 换行；IME composition 守卫（`composingRef` + `isComposing` + `keyCode 229`）；圆形发送按钮与圆形停止按钮。
  4. **「执行过程」可折叠账本**：头部摘要 `N 步 · 状态 · 耗时`；单步 `aria-expanded` 展开 `dl` 详情（时间/事件/编号/类别）；`pending/running/done/failed` 四态 Glyph；列表 `ol/li` 保留 `data-seq/data-category/data-tone/data-step-status`。
  5. **审批卡**：目标路径、基线哈希（或「新建」）、候选哈希等宽字体；统一 diff 按 `data-diff-kind`（add/remove/hunk/meta/context）着色；来源文件 chips（名称 + 短 sha256）；sticky 底部批准/拒绝操作区；审批出现时焦点进入批准按钮。
  6. **状态 pill 与终态**：运行中状态脉冲指示，终态对应图标；错误区含标题、详情、恢复建议、可重试标记；终态文案区分 `rejected/cancelled/interrupted/failed`（warning/neutral/warning/danger）。
  7. **产物卡**：名称、字节数、短 sha256、受控「打开报告」链接；不支持的路径给出不可点说明。
  8. **历史行选中态**：`TaskHistoryList` 新增可选 `selectedId`，行 `data-selected`、按钮 `aria-current`；页面侧通过 `task_workbench.get` 回填选中任务视图。
- 仍待办：
  1. 面板主体与页面文案仍是组件内中文常量，未走 i18n（仅侧栏入口标签接入 key）。
  2. 工作台目前是独立页面，尚未嵌进 Home/Agent 聊天消息流；聊天内任务状态与产物入口待 P1。
  3. 真实工作区路径下的产物定位/打开、重启恢复、乱序事件补齐需 T07/T10 联调验收；本轮未启动 Electron、未跑真实网关与 GUI 走查。

## 3. P0 / P1 / P2 优先级表

> 归属：**A/B/C 已落地**（本轮切片）；**后续** = M2b 联调或 M3/M4 路线。验收点对应 `handoff/ACCEPTANCE.md` 的 A00–A10。

| 编号 | 项 | 理由 | 涉及文件（相对 desktop/） | 风险 | 验收点 | 归属 |
|---|---|---|---|---|---|---|
| P0-1 | 工作台面板重构：入口/进度/审批/错误/产物/历史/键盘 | 任务可见、可批、可停、可回看的核心承载 | 已落地：`src/renderer/components/task-workbench/TaskWorkbenchPanel.tsx`（重写）、`TaskHistoryList.tsx`、`copy.ts`、`index.ts`、`useTaskWorkbench.ts`、`task-workbench.css`；`pages/taskWorkbench/TaskWorkbenchPage.tsx`；测试 `__tests__/taskWorkbench.test.tsx`（21 条未改）、`__tests__/taskWorkbenchInteractions.test.tsx`（13 条） | 事件契约改动会扩散；工作台主体文案未 i18n；真实工作区路径与重启恢复待联调 | A04/A06：进度、审批预览、来源、键盘焦点、拒绝不重弹、产物链接、历史回看；停止后无后续工具调用；终态不被迟到事件覆盖（单测已覆盖，GUI/IPC 待 T07/T10） | **A 已落地**，联调收尾 |
| P0-2 | 主题壳层：语义 token 壳、空状态问候、侧栏状态对齐 | 统一 light/dark 与表面分层；首屏引导与任务状态可见 | 已落地：`src/renderer/assets/styles/chatgpt-theme.css`（142 行，`@layer app`，作用域 `[data-ui~='app.shell']`/`[data-chat-app-shell-root]`/`[data-composer-core]`/`#app-sidebar`）；`shell/ConversationGreeting.tsx`（suggestions/onSuggestionSelect）；`Sidebar/SidebarList.tsx`、`Sidebar/primitives.tsx` 类名级小改；`assets/styles/index.css` 已 import。未改：`components/app/Sidebar.tsx`（既有结构/样式原样保留）；`ConversationCenterState.tsx`、`resourceList/`、`topics/` 本轮未动 | 新 CSS 层与 Tailwind/`@cherrystudio/ui` 优先级冲突；问候建议数据尚未传入 | 双主题下无本地配色分支；无页面级 blur；问候区具备建议词能力；侧栏导航项/头像 fallback 对齐；焦点与 hover 可达 | **B 已落地**；建议词数据接线属 P1 |
| P0-3 | 消息流与工具过程组件：三态工具卡、分组折叠、过程时间线 | 工具调用透明但不堆砌；审批结果与任务状态可对照 | 已落地：`messages/tools/agent/AgentToolCallCard.tsx`、`blocks/ToolBlockGroup.tsx`、`MessageProcessGroup.tsx`、`ThinkingBlock.tsx`；`assets/styles/chatgpt-messages.css`（75 行，`@layer app`，`.process-status-icon` 四态 + running 脉冲）；测试 `blocks/__tests__/{MessageProcessGroup,ThinkingBlock,ToolBlockGroup}.test.tsx`。未改：`messages/frame/MessageMenuBar.tsx`；未新建独立 `ToolDisclosureTransitions` 源组件（同名测试为既有，测消息部件过渡） | 改动共享组件影响 Home/Agent/History 多面；折叠状态影响虚拟滚动测量；AgentToolCallCard 未配独立测试文件 | 工具卡 pending/success/failed 三态清晰；摘要常驻、细节展开；当前步骤可见；审批结果可对照；现有 `messages/**` 与 `pages/home/__tests__/ChatContent.test.tsx` 通过 | **C 已落地**；菜单级任务动作属 P1 |
| P0-4 | 审批交互一致化：上下文化文案、拒绝不重弹、凭证展示 | 审批是检查点；泛化提示降低信任；凭证失效需可见 | 部分落地：A 侧审批卡已在 `task-workbench/TaskWorkbenchPanel.tsx`（路径/哈希/diff 着色/来源 chips/sticky 操作区/焦点进入）。本轮未改：`composer/variants/PermissionRequestComposer.tsx`、`messages/tools/shared/ToolApprovalOutcome.tsx` | 工具授权与文件批准两层语义混用；过期审批被重复提交 | A04/A08：审批展示目标路径/基线哈希/内容摘要；拒绝后同一 `approvalId` 不再弹；输入/候选/目标变更后旧批准失效；双击批准不重复提交（工作台侧单测已覆盖，普通聊天路径待后续） | **A 已落地 / C 侧未动**，普通聊天审批对齐属后续 |
| P0-5 | 无障碍、状态色与文案基线收口 | 键盘可达、语义色、i18n 是放行前置；避免技术债 | 已落地：工作台发送/停止/批准/拒绝键盘可达、审批焦点进入、四态图标与中性中断色（`task-workbench/`、`resourceList/base/ConversationRowStatus.tsx`）。未落地：i18n 仅侧栏入口标签 `title.task_workbench`（zh-cn/en-us），工作台主体文案仍为中文常量；其余 16 locale 未同步 | aria 改动影响现有测试；补全 i18n key 需同步 18 个 locale | 发送/停止/批准/拒绝键盘可达；焦点在审批出现时进入；错误/取消/中断分色可辨；新文案有 key 或明确标注中文常量例外 | **部分完成**；i18n 全量同步属后续 |
| P1-1 | 侧栏任务视图增强：分组/置顶/任务过滤/历史检索 | 多任务后需要定位；参考 ChatGPT Recents 与 Cursor 侧边栏汇总。B 只改了导航项视觉，未动会话列表数据模型 | `resourceList/TopicResourceList.tsx`、`base/ResourceListGroups.tsx`、`base/useResourceListPinnedState.ts`；`pages/home/Tabs/components/topics/Topics.tsx` | 列表分组与现有资源实体模型冲突；检索范围扩到产物需主进程查询支持 | 任务会话可识别；运行中/待批/失败/完成可筛；历史任务可点开回看；置顶持久化 | 后续（M2b 联调） |
| P1-2 | 任务级快捷操作进入消息菜单与键盘 | 停止/重试/打开产物/查看差异需要就近入口；C 未改 `messages/frame/MessageMenuBar.tsx` | `messages/frame/MessageMenuBar.tsx`、`frame/messageMenuBarActions.tsx`；`task-workbench/` | 菜单能力注入需走 provider action 注册表，避免共享组件判页面模式 | 菜单按能力出现；任务动作可键盘触发；无会话内直接写盘入口 | 后续（M2b） |
| P1-3 | 窄窗/双栏布局与工作台面板堆叠策略 | 任务面板在窄窗需可用；工作台历史栏已有 760px 断点，但会话+产物双栏未覆盖任务场景 | `shell/ChatNarrowWidthHandles.tsx`、`useChatNarrowWidthResize.ts`、`paneWidthPolicy.ts`、`layout/NarrowLayout.tsx`；`task-workbench/task-workbench.css` | 断点与现有窄屏逻辑重复；抽屉焦点回退 | 窄窗下面板堆叠/抽屉可用；审批对话框宽度与焦点回退正确；宽窗会话+产物双栏 | 后续（M2b） |
| P1-4 | 动效与过程反馈收敛 | 最小时长、reduced-motion、当前步骤高亮需要统一口径 | `assets/styles/animation.css`、`chat/motion/composerDockMotion.ts`、`messages/blocks/useMinimumDisplayDuration.ts` | 无限动画在降级模式下残留 | reduced-motion 下无闪烁/持续动画；过程切换有最小时长；无页面级 blur | 后续（随 C 收口） |
| P1-5 | 历史回看与断点恢复 UI | A07：重启后核对磁盘与最后事件，用户选择继续 | `task-workbench/TaskHistoryList.tsx`；`messages/blocks/CompactionAnchorBlock.tsx`；主进程事件落盘（T05/T08） | 渲染层只能展示主进程给出的恢复状态；不可重复提交 | 历史可重看；未决提交提示人工核对；已提交回读确认；重复恢复不重复写入 | 后续（M2b，依赖 T05/T07/T08） |
| P1-6 | 上下文/token 与运行时信息展示对齐 | 模型、用量、数据去向需要在任务入口可见 | `composer/chatTokenView.ts`；`chat/agent/AgentContextUsageSummary.tsx`；`task-workbench/copy.ts` | 统计口径来自主进程/适配器，渲染层不自行估算 | 任务入口显示运行时+模型+去向提示；上下文不足错误可定位；不展示密钥/原始思维链 | 后续（M2b） |
| P2-1 | 多 agent 并行面板 / 平铺布局 | Cursor Agents Window 模式；首版不承诺 | 规划：`chat/flow/TopicMessageFlowCanvas.tsx` 周边；任务工作台扩展 | 调度、隔离、并发审批超首版架构；需 M4 编排支撑 | 仅路线储备：并行任务状态汇总、产物确认、失败隔离不覆盖主任务 | 后续（M4） |
| P2-2 | 本地/云端交接与后台任务视图 | 长任务离线继续；参考 Cursor 本地↔云端交接 | 规划：会话/任务状态模型扩展 | OAD 当前为本地桌面+外部网关，无云端执行器；隔离与配额未定 | 路线储备：后台进度可见、中断可续、交接边界明示 | 后续（M3/M4） |
| P2-3 | 完整 trace 调试视图 | 面向排障的全链路查看；参考 LangSmith/Langfuse | 规划：主进程脱敏日志 + 渲染侧调试面板 | 泄露原始提示/参数风险；仅调试开关开启 | 摘要之外的细节需脱敏；可按工具/步骤定位；默认关闭 | 后续（M3） |
| P2-4 | 分支 / 时间旅行（检查点编辑重试） | LangChain checkpoint 模式；需持久化快照支撑 | 规划：事件/快照模型；消息分支组件 | 快照存储与去重成本高；契约当前只到事件 seq | 路线储备：从早先轮次重试/查看；不破坏终态 | 后续（M3） |
| P2-5 | 语音输入 / 桌面控制 / 浏览器自动化 | M4 范围；首版文件任务不依赖 | 规划：composer 输入层；computer-use 组件 | 权限与隔离风险高；需先完成工作区隔离验证 | 仅路线储备；外发与桌面操作单次显式授权 | 后续（M4） |
| P2-6 | 生成式 UI / 结构化产物组件 | 报告/表格/卡片等富产物渲染 | 规划：`messages/markdown/`、`messages/tools/genUi/` | 开放渲染面需要沙箱与白名单 | 路线储备：受控组件优先，不放开任意 HTML | 后续（M3 之后） |

## 4. 需要验证的主要场景清单（checklist）

> 勾选口径：工作台（A）相关条目已有单测覆盖（21 条基线 + 13 条交互）；下列条目仍需在手工走查 / 真实 GUI 与 IPC 联调中复核，联调归 T07/T10。

### 4.1 空状态与入口

- [ ] 空会话显示问候、模型/运行时与数据去向提示（经本机网关转发外部）。
- [ ] 新建任务入口可见；首次进入可选择工作目录（合成目录联调时）。
- [ ] 关闭功能开关后回到原聊天，历史只读保留（A00）。

### 4.2 提交与执行

- [ ] 连续点击发送只产生一次任务（requestId 去重）；发送后输入禁用并清空。
- [ ] 进度区按 `queued/preparing/running/validating/awaitingApproval/committing` 推进，时间线含 runtime/tool/validation 摘要。
- [ ] 工具调用按等待/成功/失败三态展示；当前步骤可识别；细节可展开/折叠。
- [ ] 运行中「停止」可用；终态后禁用；停止后不再调工具或提交（A06）。

### 4.3 审批与校验

- [ ] 待批区展示目标路径、基线哈希或「新建」、候选内容、统一差异、来源列表。
- [ ] 批准/拒绝均可键盘操作；审批出现时焦点进入批准按钮，Tab 可到拒绝。
- [ ] 拒绝后审批卡片消失，同一 `approvalId` 不再弹出；不自动重复询问。
- [ ] 输入、候选或已有目标变更后旧批准失效；双击批准不重复提交（A08）。
- [ ] 校验失败定位到行/预期/实际；最多一次自动修正重试，第二次失败不提交（A05）。

### 4.4 失败、取消与中断

- [ ] 失败（danger）/ 取消（neutral）/ 中断（warning）/ 已拒绝文案与色调区分，中断不误报为危险错误。
- [ ] 网关离线、上下文不足、进程退出、超时、磁盘满、审批过期等错误码有可读原因与可执行恢复提示。
- [ ] 迟到完成事件不覆盖终态；已提交不虚报撤销（A06/A07）。

### 4.5 产物与历史

- [ ] 成功后显示产物名称、短 sha256 与受控「打开报告」链接；危险协议/路径不渲染为可点链接。
- [ ] 历史任务可回看：状态、产物、失败原因；历史与当前状态一致（A01）。
- [ ] 重启后未决提交先比对磁盘：匹配补记成功，不匹配交人工处理；无重复写入（A07）。

### 4.6 布局、主题与可访问性

- [ ] light/dark 切换下组件无本地配色分支；图标与状态色在两种主题下可辨。
- [ ] 窄窗下面板可用；宽窗会话与产物双栏；面板宽度跟随现有策略。
- [ ] 纯键盘可走通发送 → 等待 → 审批 → 查看产物；图标按钮有可访问名称/tooltip。
- [ ] `prefers-reduced-motion` 下无持续闪烁/循环动画；无页面级玻璃/模糊壳层。

### 4.7 回归与边界

- [ ] 普通聊天消息流、菜单、markdown、导出行为不回归（`messages/**`、`ChatContent` 测试通过）。
- [ ] 只读请求失败最多自动重试两次；写入结果未知时先查证，不误报成功。
- [ ] 日志与界面不出现密钥、原始思维链或完整输入。

## 5. 后续 P1/P2 路线与未核实项

### 5.1 路线建议（对应 `handoff/BACKLOG.md` M3/M4）

- **M3 v0.2**：第二运行时可选、项目记忆可编辑删除、长任务压缩、断点恢复；前端配合 P1-5/P1-6 与 P2-3/P2-4。
- **M4 v0.3**：受控浏览器本地表单、Windows UI Automation、只读子任务；前端配合 P2-1/P2-5。子任务失败可定位、不覆盖主任务成果；任何外发单次显式授权。
- **产品化前置**：发布前核查 Cherry AGPL-3.0 衍生、品牌、第三方声明与源码交付要求（根 `AGENTS.md`、README）；若拟闭源发行，先重估授权与底座。

### 5.2 未核实 / 受限项

- ChatGPT 桌面端 macOS/Windows 具体控件细节来自 OpenAI 帮助中心 release notes 文本；桌面客户端内部 DOM/样式未抓取，不据其推断实现细节。
- Claude Code changelog 条目以 `code.claude.com/docs/en/changelog` 与 Anthropic 文档镜像为准；CLI/IDE/Desktop 各端条目混合，未逐条区分归属端。
- Cursor 3.0 并行/交接细节来自官方 changelog 与公告博客；云端 agent 产物演示、截图确认等机制未在 OAD 环境复现。
- `kagan.ai/catalog/vol-13/` 为第三方综述目录，渐进披露结论仅作旁证；一手依据为 Anthropic 1.4 与 LangChain 1.5。
- arXiv 2602.07283 为预印本，分类框架未经同行评审；只用于 UX 维度提示。
- 本轮未启动 Electron、未跑真实网关与 GUI 走查；前端「现状」判断基于静态 Read/Glob/`git status` 与单测计数，真实渲染表现、IPC 往返与工作区隔离以 T07/T10 联调与验收表为准。
- 已落地的 `assets/styles/chatgpt-theme.css`（142 行）、`assets/styles/chatgpt-messages.css`（75 行）、`components/task-workbench/task-workbench.css`（89 行）均存在并已核对作用域与 token 用法；样式在真实 light/dark 主题下的视觉效果未经 GUI 复核。
- 后端配套（`src/main/ai/taskWorkbench/`、`src/main/ai/runtime/acp/taskAcpBridge.ts`、`src/shared/ai/taskWorkbench.ts` 等）已在工作区，但属主进程/契约范围，本文不评估其正确性。
