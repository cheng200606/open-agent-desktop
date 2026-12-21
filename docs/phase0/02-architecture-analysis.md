# OpenAgent Phase 0 现有架构分析

日期：2026-12-21  
依据：现场读取 `desktop/src/main`、`desktop/src/shared`、`desktop/src/renderer`、`desktop/packages`、`desktop/docs`，以及 `desktop/CLAUDE.md` 的架构约定。

## 1. 当前分层（事实描述）

OpenAgent 当前直接沿用 Cherry Studio 的 Electron 三层进程结构：

```
Renderer (React 19 + Vite)
  ├── routes/app/*（chat、agents、knowledge、browser、plugins、task-workbench、openagent-plugins…）
  ├── components/（chat、composer、Sidebar、taskWorkbench、plugins、ui…）
  ├── pages/（home、taskWorkbench、plugins、agents、knowledge…）
  └── i18n/locales（18 个 locale）
          │  contextBridge / preload / IPC
Main (Node + Electron)
  ├── core/            lifecycle DI/服务容器、window、paths、logger、security、job、scheduler、utilityProcess
  ├── ipc/             IpcRouter、IpcApiService、handlers/*（含 task_workbench.*、openAgentPlugins.*）
  ├── data/            drizzle SQLite schemas + migrations + DataApi + services（AgentSession/Task/Plugin/Skill…）
  ├── ai/              provider、runtime（aiSdk/ACP/ClaudeCode/codex/…）、taskWorkbench、plugins、skills、
  │                    mcp、tools、toolApproval、messages、streamManager、contextBuild、observability、localModel
  ├── features/        apiGateway、browser、fileProcessing、knowledge、miniApp、plugins
  ├── services/        ComputerUse、automation、terminal、oauth、process、webSearch、deepSeekHarness…
  └── utils/
Shared (src/shared)
  ├── ai/              taskWorkbench.ts（冻结契约）、openAgentPlugins.ts、claudeCode、tools/、transport/
  ├── ipc/             schemas（zod）、errors、types
  ├── data/            api/bootConfig/cache/preference/presets/types
  └── types/ utils/
Packages (desktop/packages/*，50 个)
  ├── agent-runtime / agent-runtime-acp / agent-runtime-hermes-acp / agent-runtime-deepseek-harness-acp / 其余 31 个 ACP 适配包
  ├── aiCore、ai-sdk-provider、provider-registry
  ├── plugin-sdk、plugin-cli
  ├── ui、protocol、remote-protocol、remote-transport、gen-ui-protocol、file-preview、sandbox、web-search、cherry-avatar…
  └── native/、plugins/github、plugins/vcs
```

### 1.1 进程与 IPC 约定

- 渲染进程只展示和收集决定；不直接持有写盘权限。改文件由主进程 `commitGate.ts` 执行。
- 命令式调用走 `IpcApi`（`IpcApiService` + `IpcRouter`），共享 zod schema 位于 `src/shared/ipc/schemas/`。
- 主进程长生命周期服务通过 `core/lifecycle` 容器与装饰器（`@Injectable`、`@DependsOn`、`Phase`、`ServicePhase`）管理；另有命名单例导出。
- Data 层统一 Drizzle SQLite + migration，写入使用 `withWriteTx`；用户设置走 Preference，禁止另建配置存储（见 `desktop/CLAUDE.md`）。

### 1.2 OpenAgent 已落地的自有模块（相对 Cherry 基线的增量）

相对基线 `cf5e95e7`，`desktop/` 在 HEAD 中有 118 个文件变更（+18171 / -36）；当前工作树另有 60 项未提交（51 modified + 9 untracked），相对基线含工作树的 tracked 文件变更共 132 个（+19112 / -46），另有 9 个 untracked 文件。增量集中在：

- `src/main/ai/taskWorkbench/`：任务编排、事件存储、校验器、提交门、工作区隔离、WSL Hermes 传输/沙箱、只读 MCP、任务插件桥、项目记忆。约 5373 行非测试代码。
- `src/main/ai/plugins/`：OpenAgent 本地插件运行时（manifest/runtime/handles），约 1238 行。
- `src/main/ai/runtime/acp/taskAcpBridge.ts`：任务工作台专用 ACP 桥。
- `src/shared/ai/taskWorkbench.ts`、`openAgentPlugins.ts`、`taskWorkbenchReplay.ts`、`src/shared/ipc/schemas/taskWorkbench.ts`：共享契约与 schema。
- `src/renderer/components/taskWorkbench/`、`pages/taskWorkbench`、`pages/plugins/OpenAgentPluginsPage.tsx`、`components/plugins/`：UI。
- `src/main/ipc/handlers/taskWorkbench.ts`、`openAgentPlugins.ts`：IPC。
- `tests/e2e/smoke/taskWorkbench*.test.ts`、`plugins.test.ts`、`readonlyMcp.test.ts`：E2E。
- `scripts/readonlyMcp/`：只读 MCP stdio server 样例。
- 前端主题与聊天样式增量：`chatgpt-theme.css`、`chatgpt-messages.css`、`MessageProcessGroup`、`ToolBlockGroup`、`ThinkingBlock`、`AgentToolCallCard`、`ConversationGreeting`、侧栏入口等。

## 2. 现有执行与数据路径

### 2.1 任务工作台链路（当前唯一完成的 Agent 闭环）

```
Renderer TaskWorkspace / TaskWorkbenchPanel
  → IPC task_workbench.*（handlers/taskWorkbench.ts）
  → TaskWorkbenchRuntime（单例；ensureReady 检测 Hermes/WSL/隔离）
  → TaskWorkbenchOrchestrator（taskWorkbenchService.ts）
      1. 幂等创建任务（requestId → taskId）
      2. preflight（配置、网关、隔离能力、路径）
      3. stageWorkspace：授权输入复制到隔离暂存区
      4. TaskAcpBridge → WslHermesTaskTransport（bwrap 内 python3 -m acp_adapter.entry）
         或 ReplayTaskTransport（确定性回放）
      5. 独立 reportValidator 校验；最多一次纠正
      6. createApprovalRequest：路径 + baseHash + candidateHash + diff + 来源哈希
      7. 用户批准/拒绝 → commitGate：重查输入/目标/候选哈希；临时文件 + 原子替换 + 回读
      8. 重启 reconcileCommitOnRestart：按磁盘核对，旧批准失效、重新审批
  → TaskEventStore：events.jsonl 追加 + task.json 原子快照 + approval-context.json
  → Renderer 按事件序号订阅/轮询
```

状态机（`src/shared/ai/taskWorkbench.ts`）：

```
queued → preparing → running → validating → awaitingApproval → committing → succeeded
                 ↘         ↘         ↘             ↘             ↘
                cancelling → cancelled         failed / rejected / interrupted
```

- 终态：`succeeded / failed / rejected / cancelled / interrupted`，不可回退。
- `validating` 可回 `running` 一次（`MAX_VALIDATION_ATTEMPTS = 2`）；`validating → succeeded` 仅用于“无待办不写文件”。
- 错误码精细区分（`gateway_offline`、`context_window_insufficient`、`isolation_unverified`、`approval_stale`、`target_changed`、`write_failed`、`process_exited` 等 20+ 个），前端按码显示恢复动作。

### 2.2 插件链路

两条并行机制：

1. **Cherry 上游插件机制**：`packages/plugin-sdk` + `PluginManagerService` + `pluginInstallation/pluginComponent/pluginStorage` 表 + `features/plugins`（package/discovery/projection/skills）。支持安装、升级、skills 投影、MCP 投影、市场相关逻辑。
2. **OpenAgent 自研本地插件**：`src/main/ai/plugins`（manifest、Worker/CLI 双轨、iframe UI、主题、工作流）、`taskPluginBridge.ts`（每任务只读 MCP 桥，仅 `taskCallable + readOnly`），根目录 `plugins/samples/` 8 个样例，管理页 `/app/openagent-plugins`。

两者尚未统一接口、安装位置、权限模型和生命周期事件；属于 Phase 1/C 的主要债务。

### 2.3 运行时与模型链路

- 通用聊天/Agent 会话：`src/main/ai/runtime/` 下 `LocalRuntimeDriver`、`aiSdk/Agent.ts`（AI SDK loop + hooks + observers）、`claudeCode`、`codex`、`cursor`、`piDurable` 等；`registry.ts` 只注册 `AgentSessionRuntimeDriver`。
- ACP：`acp/acpPresets.ts`、`AcpConnection.ts`、`AcpProcess.ts`、`acpPermissionPolicy.ts`、`acpDriver.ts`；35 个 `agent-runtime-*-acp` 适配包（Hermes、DSH 等）。
- 模型 Provider：`ai/provider/*`、`packages/aiCore`、`packages/provider-registry`；已有模型目录、能力、计费、reasoning 配置与路由组件。
- 任务工作台只走 Hermes（`TaskWorkbenchPage` 固定 `runtime="hermes"`；DSH 适配器保留为参考）。

### 2.4 能力基础设施（已有但分散）

| 关注点 | 现有实现 | 缺口 |
|---|---|---|
| DI/生命周期 | `core/lifecycle`（ServiceContainer、DependencyResolver、Phase、Emitter、event） | 与 OpenAgent 新模块（taskWorkbench/plugins）耦合较松；缺跨进程能力目录 |
| 事件 | `mcp/extensions/events`（InMemoryEventBus）、`internalEventRegistry`（MCP SEP-3415 事件）、`IpcRouter` | 无统一领域事件总线（task/tool/plugin/memory 事件），无事件持久化/重放/链路追踪 |
| 持久化 | Drizzle SQLite + migrations + `TaskEventStore` 文件存储 | 任务/事件一套用文件，其他数据用 SQLite，尚未统一为可查询的任务/执行模型 |
| 工具审批 | `ToolApprovalRegistry`、`toolApproval/*`（builtin/browser/sandbox/readonlyEvent/commandPolicy） | 工具审批与任务文件审批是两套语义，缺统一风险等级/权限模型 |
| Computer Use | `ComputerUseService` + `@cherrystudio/computer-use@0.4.1` + `ComputerUseApproval` | 未接入任务工作台；未做多 Agent/任务级授权隔离 |
| Browser | `features/browser`（BrowserSessionService、GuestSession、CDP、snapshot/actions） | 未与任务审批/长任务/恢复统一 |
| Memory | `mcp/servers/memory.ts`（文件知识图谱）、`agentMemory.ts`（agent 日志+锁）、`workspaceMemory.ts`（项目加密模板） | 无统一 MemoryStore/分层检索/自动沉淀/冲突处理 |
| Skills | `SkillService`、`agentGlobalSkill`/`agentSkill` 表、`mcp/servers/skills.ts` | 与 Hermes SKILL.md 体系未打通；无统一 Skills Engine/权限 |
| 知识库 | `features/knowledge`（pipeline/tasks/query/vectorstore） | 已有，可与 Memory 检索区分但尚未形成统一 Context 引擎 |
| 可观测性 | `ai/observability/*`、`loggerService` | 无统一 traceId / 事件序号贯通任务/工具/插件 |
| 评测 | 无 | 无 Agent Evaluator / 固定任务集回归基线 |

## 3. 与目标架构的差距映射（对应规划第三章）

目标六层 vs 当前：

| 目标层 | 当前状态 | 判断 |
|---|---|---|
| Presentation（Desktop / Chat / Agent Workspace / Task Dashboard / Memory Center / Skills Center / Settings） | 有 Cherry 桌面壳、聊天、任务工作台、插件页、设置；Memory Center / Skills Center 无独立页面（只有 `WorkspaceMemoryDialog`） | 部分具备，需统一导航与视觉 |
| Application（Conversation / Task / Agent Coordinator / Workflow / Context Manager） | 有会话、任务工作台编排、Job/Scheduler 基础；无通用 Task Manager（适用于任意任务类型）、无 Coordinator/Workflow 引擎 | **缺口最大** |
| Agent Runtime（Agent Loop / Planner / Executor / Reflector / Tool Dispatcher / Subagent Manager / Evaluator） | 有 AI SDK loop、工具执行、任务专用编排；无通用 Planner/Reflector/Subagent/Evaluator，缺可替换 `IAgentRuntime` | 需要新架构层，但可复用 `aiSdk/Agent.ts` 与 ACP 驱动作为执行后端 |
| Capability（MCP Manager / Skills Engine / Plugin Manager / Browser / Computer Use / Terminal / File Ops） | Cherry 已有全部基础模块；插件双轨、Skills 双体系、Computer Use 未接任务、缺统一 Tool API 与能力注册中心 | 主要做统一与收编，不是从零 |
| Intelligence（LLM Gateway / Model Router / Memory Engine / Knowledge Retrieval / Multimodal / Context Optimization） | Provider/模型管理、知识库、多模态、contextBuild 均有；缺 Memory Engine（分层/召回/冲突）与 Model Router 策略层（有模型配置但无任务级路由） | 部分具备，需补 Memory/Router |
| Infrastructure（Event Bus / DI / Persistence / Permission / Logging / Config / Security） | DI、Persistence、Logging、Config、Security 基础存在；Event Bus 分散、Permission 模型分散（工具审批 vs 任务审批 vs ComputerUseApproval）、缺统一 trace | 需要统一抽象层 |

## 4. 关键架构风险（代码级）

1. **双插件体系冲突**：`features/plugins/PluginManagerService` 与 `ai/plugins/pluginRuntime.ts` 均可安装/启停/执行插件，manifest、存储、权限与 UI 不同。若不合并，会出现同一功能两条加载路径、生命周期事件不统一、用户困惑。
2. **任务工作台状态机不可直接扩展为通用 Task Manager**：它的 `TaskState` 是文件任务专用（`validating/awaitingApproval/committing`），`TaskRecord` 只带 `artifact/approval/error`，不带 plan、steps、subtasks、checkpoints、usage。若新规划要求通用任务状态机（PENDING/PLANNING/RUNNING/WAITING_FOR_TOOL/…），需要抽象出通用 Task 模型并让工作台作为其特化，而不是把旧状态机硬扩。
3. **`TaskRuntimeId = 'hermes' | 'dsh'`** 与 `isolation_unverified` 等错误码绑定 Hermes 路径；引入通用 Agent Runtime 时需要新的 runtime 抽象，不能继续把 Hermes 作为唯一运行时类型。
4. **`desktop/` 与根仓库双重跟踪**：根仓库跟踪 `desktop/` 全部源码（普通 blob），同时 `desktop/` 自身是独立 Git 仓库。新增或修改文件时可能出现“根仓库已跟踪、desktop 未跟踪”或相反，PR/回退/CI 容易误判。需要在 Phase 1 明确唯一权威仓库与提交流程（不立即迁移，但必须先定规则）。
5. **AGPL 基线**：`desktop/` 继承 Cherry AGPL-3.0，根仓库无 LICENSE。任何对外发布或改许可证前必须解决；开源发布可继续 AGPL，闭源不可直接基于该代码。
6. **独立运行瓶颈**：`wslHermesSandbox.ts` 要求 WSL 内 `/opt/openagent/hermes-src` 等固定路径，属于部署时外置安装；与“运行时不依赖外部仓库”冲突。需要把 Agent Runtime 内置/随包分发，或通过 ACP 走到本地内置执行器而非外部源码目录。
7. **测试与真实环境断层**：聚焦单测大量使用回放/替身，真实闭环依赖本机 WSL/网关；没有 CI 根仓库 workflow（只有 `desktop/.github/workflows` 上游工作流），且 `pnpm lint`/全量测试耗时高。Phase 0 未建立根级自动回归门禁。

## 5. 架构结论

- 当前架构是“Cherry Studio 桌面底座 + OpenAgent 任务工作台垂直切片 + 自研插件层 + 任务专用 Hermes 执行路径”。
- 它不是“三个项目的简单拼接”，但已经出现**两套插件、两套执行路径、两套审批语义、两套任务数据模型**的早期债务。
- 目标架构的合理演进路线是：**保留 Cherry 底座，在其上建立独立于具体 UI/运行时的 `OpenAgent Core`（事件总线、能力注册中心、统一 Task/Agent Runtime 接口、Memory/Skills 抽象），再把现有 taskWorkbench、ComputerUse、Browser、MCP、Skills、Provider 逐步适配到统一接口**。不要把 `taskWorkbenchService.ts` 继续堆成巨型文件；它目前 1007 行（修改后），应在 Phase 2 拆分为 Planner/Executor/Validator/ApprovalGate/Recovery 等组件。
