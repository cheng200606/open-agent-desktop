# OpenAgent Phase 0 项目现状审计报告

日期：2026-12-21  
审计范围：本地工作区 `D:\ProfessionalSoftware\Project\Open Agent Desktop`（根仓库 `main` + 嵌套 `desktop/` 独立 Git 仓库 `feature/task-workbench`）  
审计方式：现场读取代码与文档、Git 元数据核对、聚焦测试/静态检查实跑、外部参考仓库结构与许可证核对。  
说明：所有“已通过/已实现”仅指本次实际读到或实际跑到的范围；历史文档中未在本轮复跑的结论单列为“历史记录”。

---

## 1. 项目身份与代码状态

### 1.1 仓库标识

| 项 | 现场值 |
|---|---|
| 根仓库远端 | `https://github.com/cheng200606/open-agent-desktop.git` |
| 根仓库分支 / HEAD | `main` / `0022bf4932087c0948e110e9824484e4f4bceb80` |
| 根仓库提交数 | 7 |
| 根仓库工作树 | clean |
| `desktop/` 性质 | CherryHQ/cherry-studio 的独立 Git 工作副本，嵌套独立仓库 |
| `desktop/` 分支 / HEAD | `feature/task-workbench` / `821e9ccb23e6b6ee1add9d1db602bcc046e8b9f9` |
| `desktop/` 基线 | `cf5e95e778ad85e64a24fc514be0e234f12cf267`（`merge-base --is-ancestor` 退出 0） |
| `desktop/` 相对基线提交 | 3 个自有提交，118 个文件变更（+18171 / -36）；含未提交工作树后 132 个文件、+19112 / -46 |
| `desktop/` 工作树 | 60 项未提交（51 modified + 9 untracked） |
| `desktop/` 内部 `packages` | 50 个工作区包，其中 35 个 `agent-runtime*` 包 |

**根仓库与 desktop 的跟踪关系（Phase 0 需记录的事实）**：

- 根仓库以普通文件（blob）跟踪 `desktop/` 下 16548 个文件，而不是 submodule；`desktop/` 同时是独立 Git 仓库（16539 个已跟踪文件）。
- 当前 `desktop/` 的 9 个未跟踪文件在根仓库索引中已经存在（`git ls-files ` 均命中，例如 `desktop/src/main/ai/taskWorkbench/taskPluginBridge.ts`、`workspaceMemory.ts`、`tests/e2e/smoke/taskWorkbench.commitCrash.real.test.ts`）。
- 由此产生两层不一致：`desktop` 独立仓库视角是未跟踪，根仓库视角已跟踪。后续提交、评审、回退必须同时核对两层 diff，不能只在一层判断“是否已提交”。

### 1.2 references 子模块

| 路径 | gitlink/当前 HEAD | 分支 | LICENSE | 备注 |
|---|---|---|---|---|
| `references/cherry-studio` | `3fdcd6dc457ea925d3a4722c8f8839baef1e1c8b` | main | AGPL-3.0 | 偏离 README 记录的首验值 `cf5e95e7`；`desktop/` 仍以 `cf5e95e7` 为基线 |
| `references/hermes-agent` | `e2b8af9c4b7e994c28311c5417098ab91c233942` | main | MIT | 偏离 README 首验值 `89d051ce` |
| `references/deepseek-harness` | `9e7a09556…` | master | MIT | 与 README 首验值一致 |

- `git submodule status` 三项均显示前缀 `-`（未按 submodule 初始化登记）。根仓库 gitlink 当前记录与各目录实际 HEAD 一致（Cherry `3fdcd6dc`、Hermes `e2b8af9c`、DSH `9e7a0955`），但 Cherry 与 Hermes 已偏离 README 首验值（Cherry `cf5e95e7`、Hermes `89d051ce`）；`handoff/INDEPENDENCE.md` 旧文记录的 Cherry `ccf4f888`、Hermes `7911d196` 也已变化。必须在迁移前重新核对实际版本。
- 审计不得修改 `references/`，仅作只读对照。

---

## 2. 现有文档体系

现场存在两套文档体系，且职责重叠：

| 文档 | 作用 | 现场观察 |
|---|---|---|
| `README.md` | 项目入口、M0/M1/M2 实测与当前状态 | 已更新到 2026-12-21 内部 v0.1，链接到 handoff 与 `m1/` |
| `AGENTS.md` | 仓库执行约束、目录边界、硬约束与禁止事项 | 内容较新，包含插件桥、Hermes 唯一路径、WorkBuddy 网关模型授权 |
| `handoff/START.md` | 新会话交接入口 | 要求先读 `PROGRESS-v0.2.md`、`DECISIONS.md`、`ACCEPTANCE.md`、`INDEPENDENCE.md` |
| `handoff/DECISIONS.md` | 2026-12-21 产品共识与 T12–T28 排期 | 声明效力高于旧规划；锁定 Hermes 唯一主运行时、DSH 仅参考 |
| `handoff/DESIGN.md` | v0.1 产品承诺与技术取舍 | 早期 M2 设计口径，与 DECISIONS 有小幅时间差 |
| `handoff/ACCEPTANCE.md` | A00–A10 实测状态与 P1 任务状态 | 结论为“仅限内部隔离测试”；明确未完成项 |
| `handoff/PROGRESS-v0.2.md` | 九阶段进度与证据（对应外部规划 Phase 0–8） | 已记录 0–8 阶段现场依据与缺口 |
| `handoff/INDEPENDENCE.md` | 独立化审计（Phase 0 / 7） | 默认扫描退出 0、严格扫描退出 2；真实任务仍依赖外置 WSL Hermes |
| `handoff/BACKLOG.md` | T00–T28 历史排期与状态更新 | 历史分工完整，最新状态以 ACCEPTANCE/PROGRESS 为准 |
| `handoff/RELEASE-v0.1.md` | 内部 v0.1 交付说明 | 明确“不对外发布” |
| `handoff/FRONTEND_*.md` | 前端改造调研与规划 | 记录 ChatGPT 风格改造与约束 |
| `handoff/status/T00–T22` | 单任务状态、命令、证据 | 最早 T00 到最新 T22；部分任务有 T14b/T17b 等增量记录 |
| `handoff/evidence/` | 60 个截图/JSON 证据文件 | A06、A07、T21 性能等存在可解析 JSON |
| `m1/REPORT.md`、`m1/README.md`、`handoff/baseline.json` | M1 实测基线 | 27 条历史结果，状态分布 pass 5 / no-write 4 / fail 8 / failure 8 / timeout 2；不能直接当作成功率 |
| `scripts/*.ps1` | 独立化/证据复核 | 脚本带 `#requires -Version 7.0`，当前环境只有 Windows PowerShell 5.1，无法直接运行 |

**结论**：不存在 `PROJECT_STATUS.md`、`ROADMAP.md`、`CHANGELOG.md`、`ARCHITECTURE.md`、`TEST_REPORT.md`。按用户指令“已有对应文档优先维护原文件，避免重复建立文档体系”，本轮不创建平行的五个根目录文档，而是在现有 `handoff/` 与新建 `docs/phase0/` 中落盘 Phase 0 交付物，并新增 `docs/ROADMAP.md` 作为长期总路线图；后续各轮状态继续更新 `handoff/PROGRESS-v0.2.md`、`handoff/ACCEPTANCE.md`、`handoff/BACKLOG.md`。是否另建五个英文名根文档需要用户确认，因为会与现有 handoff 体系并行。

---

## 3. 现有产品能力（代码实读，不依赖文档口径）

### 3.1 任务工作台闭环

代码位置：`desktop/src/main/ai/taskWorkbench/*`（约 5373 行非测试代码）、`desktop/src/renderer/components/taskWorkbench/*` 与 `pages/taskWorkbench`（约 4114 行）、`desktop/src/shared/ai/taskWorkbench.ts` 及 IPC schema（约 963 行共享契约）。

已读到的能力：

- 统一任务状态机：`queued → preparing → running → validating → awaitingApproval → committing → succeeded/failed/rejected/cancelled/interrupted`，并有显式 `TASK_TRANSITIONS` 与 `canTransitionTask`；终态不可回退；最多一次自动纠正（`MAX_VALIDATION_ATTEMPTS = 2`）。
- 幂等任务创建、事件持久化（`events.jsonl` + `task.json` 快照，临时文件 + rename）、乱序/缺号/重复/终态处理（`TaskEventStore`）。
- 工作区隔离与暂存（`workspaceIsolation.ts`）、提交门（`commitGate.ts`：越界路径、符号链接/junction、目标并发变化、旧批准重放、双击、磁盘满、临时文件残留）。
- 独立 Markdown 校验器 `reportValidator.ts`（28 项单测）；审批绑定目标路径、输入哈希、候选摘要；重启后旧审批失效并重新核对。
- 真实执行器路径：`wslHermesTransport.ts` + `wslHermesSandbox.ts`（WSL + bwrap；要求 `/opt/openagent/hermes-src`、Python、MCP SDK 等）；回放替身 `ReplayTaskTransport` 用于确定性验证。
- 真实停止/强杀与恢复：提交门恢复、真实重启重批、中断输入核对；证据 JSON 存在。
- 项目级加密记忆与成功任务模板：`workspaceMemory.ts` + `WorkspaceMemoryDialog.tsx`（默认关闭、按项目 SHA-256 分区、safeStorage、版本回滚、敏感词过滤）。

### 3.2 本地插件系统

代码位置：`desktop/src/main/ai/plugins/*`（约 1238 行）、`desktop/src/renderer/pages/plugins/OpenAgentPluginsPage.tsx`、`desktop/src/main/ai/taskWorkbench/taskPluginBridge.ts`、根目录 `plugins/samples/`。

已读到：

- JS Worker 与 CLI JSON-RPC 双轨加载、崩溃隔离、默认关闭开发者模式、启停/日志/卸载。
- UI 插件沙箱 iframe + 受限 bridge；主题叠加层（5 个主题样例）；动态侧边栏入口；`task.completed` 工作流触发。
- 每任务只读 MCP 桥：只暴露 `taskCallable: true && readOnly: true` 的已启用工具，实时核对撤销，无合格工具不启动；真实 JS 插件已通过 WSL/Hermes + WorkBuddy 网关模型调用验收（历史状态页记录）。
- 注意：这是 OpenAgent 自己的插件层，与 Cherry 上游 `PluginManagerService`/`plugin-sdk` 是两套并行机制，尚未统一。

### 3.3 Cherry Studio 基线已经存在的基础设施（不宜重复造轮子）

本次直接读到的现有模块：

| 能力 | 已有位置 | 现场判断 |
|---|---|---|
| 桌面壳/窗口/生命周期/DI | `src/main/core/lifecycle`（LifecycleManager、ServiceContainer、DependencyResolver、event）、`src/main/ipc/IpcApiService.ts`、`IpcRouter.ts` | 成熟基础设施，可作为统一接口和依赖注入底座 |
| 模型接入与 Provider | `src/main/ai/provider/*`、`packages/aiCore`、`packages/provider-registry` | 多 provider 注册表、模型目录、推理配置、路由基础已存在 |
| ACP 运行时注册 | `src/main/ai/runtime/registry.ts`、`registerDrivers.ts`、`acp/acpPresets.ts`（35 个 agent-runtime 包） | 运行时可插拔；DSH/Hermes 适配器均保留，任务工作台仅走 Hermes |
| 会话与消息 | `src/main/data/services/AgentSessionService.ts`、`AgentSessionMessageService.ts`、`agentSession/*` | 会话、分支、上下文、检查点、fork 基础设施存在 |
| MCP | `src/main/ai/mcp/*`（runtime、servers、oauth、tasks、events） | 完整 MCP 客户端/服务器/桥接基础设施存在 |
| 内置工具与审批 | `src/main/ai/tools/*`、`toolApproval/*`（ToolApprovalRegistry、策略、命令策略） | 工具审批注册表和策略已存在 |
| **计算机操作** | `src/main/services/ComputerUseService.ts`、`ComputerUseApproval.ts`、`ComputerAutomationSession.ts`、`src/main/ai/tools/computerUse.ts`、npm 包 `@cherrystudio/computer-use@0.4.1` | 已实现应用列表、打开会话、观测（AX 树+截图）、点击/输入/滚动/拖拽等工具与审批、停止语义；**Phase 5 的 Computer Use 应优先评估复用而非从零实现** |
| **长期记忆** | `src/main/ai/mcp/servers/memory.ts`（知识图谱文件）、`agentMemory.ts`（按 agent 的日志式记忆 + 文件锁）、`src/shared/ai/agentMemory.ts` | 已有两种记忆形态；但缺少统一分层（工作/情景/语义/程序/项目）、检索融合、冲突处理、自动沉淀管道 |
| **Skills** | `src/main/ai/skills/SkillService.ts`、`SkillInstaller.ts`、`src/main/ai/mcp/servers/skills.ts`、DB 表 `agentGlobalSkill`、`agentSkill` | 已有技能安装、搜索、版本/来源、启停、插件绑定；与 Hermes Skills 格式（SKILL.md）需对齐 |
| 知识库 | `src/main/features/knowledge/*`（ingest→index→query，per-base `index.sqlite`，KB 工具） | 已有完整知识库管线 |
| 浏览器自动化 | `src/main/features/browser/*`、`agentBrowserRegistry`、CDP guest 会话、snapshot/动作 API | 已有浏览器会话引擎；需与 Computer Use/任务审批衔接 |
| 事件总线 | `src/main/ai/mcp/extensions/events`（InMemoryEventBus）、`internalEventRegistry.ts`、`ipc/IpcRouter` | 有 MCP 事件总线与内部事件注册；尚无统一 task/tool/memory/plugin 领域事件总线 |
| 插件框架（上游） | `src/main/features/plugins/PluginManagerService.ts`、`packages/plugin-sdk`、`packages/plugin-cli` | 与 OpenAgent 自研插件层功能重叠，需要架构决策 |
| 迁移与数据层 | `src/main/data/db` + drizzle schemas + migrations；`withWriteTx` 约定 | 基础设施齐全，新增实体应走同一套迁移 |
| 日志/可观测性 | `src/main/ai/observability/*`、`loggerService` | 有日志与 trace 基础；统一任务/工具链路追踪尚需补齐 |

### 3.4 尚未存在或明显薄弱的能力

- **统一 Agent Runtime 抽象**：存在多套执行路径（Cherry `aiSdk/Agent.ts`、`LocalRuntimeDriver`、ACP 驱动、任务工作台 `TaskWorkbenchOrchestrator`、插件工具桥），没有统一 `IAgentRuntime` / `ITool` / `ITaskManager` / `IMemoryStore` / `IEventBus` 接口，也没有统一 Planner / Reflector / Evaluator / Retry Controller 组件。任务工作台的状态机是专用闭环，不是通用 Agent Loop。
- **Agent Evaluator**：未发现系统化评估模块或固定任务集回归基线（仅有 `m1/verify.mjs`、`reportValidator` 等专项校验）。
- **长期记忆分层与召回**：只有项目级加密模板记忆、agent 日志记忆、知识图谱 memory MCP；缺少工作/情景/语义/程序/项目分层、跨会话相关性召回、自动写入护栏后的统一入口、冲突处理与记忆中心 UI（当前只有 `WorkspaceMemoryDialog` 局部界面）。
- **Skills 统一**：Cherry Skills 与 Hermes Skills（SKILL.md 体系）尚未统一为同一注册中心；无技能自动沉淀、版本化的完整管道（T24 历史记录为部分/未完整验收，需按新规划重审）。
- **多智能体**：未发现 Subagent/Coordinator/并行队列的产品实现；Cherry 有会话 fork/context checkpoint，但不等同多 Agent 协调。
- **统一能力注册中心**：模型、工具、MCP、Skills、插件、子 Agent、工作流、记忆、Computer Use Provider 分散在不同服务，无统一目录/发现接口。
- **独立运行**：真实任务仍依赖 WSL 内的外部 Hermes 部署；`/opt/openagent/hermes-src` 与 `acp_adapter.entry` 仍在 `wslHermesSandbox.ts`、`wslHermesTransport.ts` 命中。严格独立检查不通过。
- **高质量统一测试基线**：没有运行全量上游单测/CI；核心架构变更缺少回归测试门禁。

---

## 4. 测试基线（本轮真实执行）

环境：`env-m0` 的等价变量在 Git Bash 注入（Node `v26.15.1`、pnpm `12.6.0`、隔离 `CS_DEV_PROFILE_ROOT=.m0/profile`）；没有 PowerShell 7，只有 Windows PowerShell 5.1，因此 `scripts/*.ps1` 因 `#requires -Version 7.0` 无法直接执行，已在 Git Bash 中复现等价静态扫描并单独记录。未启动 Electron、未访问外部网关、未调用本地 Qwen。

### 4.1 聚焦测试

| 套件 | 命令（均通过 `node .m0/package/bin/pnpm.mjs`） | 结果 | 退出码 |
|---|---|---|---|
| 主进程 taskWorkbench + plugins + ACP 桥 | `pnpm test:main src/main/ai/taskWorkbench src/main/ai/plugins src/main/ai/runtime/acp/__tests__/taskAcpBridge.test.ts` | 11 passed / 3 skipped，142 tests passed / 11 skipped | 0 |
| 渲染层 taskWorkbench + 插件页 | `pnpm test:renderer src/renderer/components/taskWorkbench src/renderer/pages/plugins/__tests__/OpenAgentPluginsPage.test.tsx` | 6 files / 67 passed | 0 |
| 共享契约 | `pnpm exec vitest run --project shared src/shared/ai/__tests__/taskWorkbench.test.ts` | 1 file / 9 passed | 0 |
| 独立复跑示例（reportValidator） | `pnpm test:main src/main/ai/taskWorkbench/__tests__/reportValidator.test.ts` | 28 passed | 0 |
| ACP 桥单测（并入主进程套件） | `pnpm test:main src/main/ai/runtime/acp/__tests__/taskAcpBridge.test.ts` | 11 passed | 0 |

跳过项为条件启用的真实 WSL 手动测试（`wslHermesSandbox.test.ts` 5 skipped、`wslHermesTransport.manual.test.ts` 4 skipped、`taskWorkbench.process.manual.test.ts` 2 skipped），不是失败。真实 Electron/真实 WSL Hermes/外部网关本轮**未执行**，不得把这些聚焦单测当作真实闭环验收。

### 4.2 静态与构建

| 检查 | 命令 | 结果 | 退出码 |
|---|---|---|---|
| 全量 lint | `pnpm exec oxlint --deny-warnings` | 11650 files，0 warnings / 0 errors（+ case-collisions 由 `pnpm lint` 定义，本轮单独跑了 oxlint；此前历史记录 `pnpm lint` 0/0） | 0 |
| Node 类型检查 | `pnpm typecheck:node` | 无错误 | 0 |
| Web 类型检查 | `pnpm typecheck:web` | 无错误 | 0 |
| E2E 类型检查 | `pnpm typecheck:e2e` | 无错误 | 0 |
| 生产构建 | `pnpm exec electron-vite build` | 成功 | 0 |
| 独立化默认静态扫描（Git grep 等价） | 根目录 + desktop 路径表达式 | `referencePathHits` 为空 | grep 无命中（脚本语义退出 0） |
| 独立化严格扫描（Git grep 等价） | `wslHermesSandbox.ts`、`wslHermesTransport.ts` 命中 `/opt/openagent/hermes-src|hermes-site|acp_adapter[.]entry` | 命中 2 个文件 | 有命中（脚本语义退出 2） |
| E2E 类型检查文件数 | — | 三组 typecheck 均 0 | — |

### 4.3 既有证据文件可解析性

- `handoff/evidence/T15-A06-process.json`：4 个案例（3 个 `cancelled` + 1 个 `failed/process_exited`），`remainingProcesses=0`、`reportWritten=false`，可解析。
- `handoff/evidence/T15-A07-*-post-crash.json`（4 个提交点）与 `T15-T21-performance.json`（5 个主题）存在且可解析。
- `m1/verify.mjs` 可运行并退出 0；`handoff/baseline.json` 与 `m1/results.json` 为 27 条历史结果（pass 5 / no-write 4 / fail 8 / failure 8 / timeout 2），不是成功率基线。

### 4.4 未执行/受阻项

- 未运行 `pnpm test` 全量上游单测（3242 个测试文件，范围超出本轮审计时间与预算）。
- 未运行 Playwright Electron E2E（需要真实 Electron 窗口与显示环境）；历史记录中真实 E2E、真实 WSL Hermes、WorkBuddy 网关验收属于既有证据，本轮未复核。
- 未运行 `scripts/Test-Independence.ps1`、`scripts/Test-WorkbenchEvidence.ps1`（需 PowerShell 7；当前只有 5.1）。静态扫描已在 Git Bash 用等价正则执行。
- 未启动桌面应用/未检查真实 UI。
- `desktop/` 工作树有 60 项未提交改动，测试结果对应“当前工作树”，不是干净 HEAD。

---

## 5. 外部参考项目真实现状

| 项目 | 版本/提交 | 技术栈 | 规模证据 | 许可证 |
|---|---|---|---|---|
| Cherry Studio | `2.2.9`，`3fdcd6dc`（main） | Electron 45 + TypeScript + React 19 + Vite/electron-vite + Drizzle/SQLite | 50 packages；`src` + `packages` + `tests` 约 3580 个 `.test.ts(x)`；`src/main` 95 个目录、`src/renderer` 140 个目录 | AGPL-3.0 |
| Hermes Agent | package `1.0.0`（pyproject `1.0.6`），`e2b8af9c`（main） | Python（`requires-python >=3.11,<3.15`）+ pytest | 约 14422 个 `.py`（含 tests；`agent/` 575、`tools/` 297、`gateway/` 475、`plugins/` 308、`tests/` 10319 个 test_*.py）；43 个内置 SKILL.md、142 个 optional-skills | MIT |
| DeepSeek Harness | `@deepseek-ai/dsh-root 0.3.0-rc.4`，`9e7a0955`（master） | TypeScript + pnpm workspace + Cordis（everything-is-a-plugin） | 55 packages、6 apps；约 2692 个 `.spec/.test.ts`；`packages/client` 2389 个 ts/tsx，`core` 176，`boot` 148，`session` 307，`subagent` 132，`computer-use` 182 | MIT（含 vendored MIT 组件） |

### 5.1 能力对照（用于复用决策，而非直接拼接代码）

| 能力 | Cherry Studio 现场已有 | Hermes 现场已有 | DSH 现场已有 | OpenAgent 现场已有 |
|---|---|---|---|---|
| Agent Loop | `aiSdk/Agent.ts` + `runtime/*`；任务工作台专用编排 | `agent/conversation_loop.py`、`turn_loop_errors.py`、`tool_executor.py`、`context_compressor*.py` | `packages/core/agent-loop`、`agent`、`session-store`、`tools` | 任务工作台状态机（专用文件任务）；尚无通用可替换 Agent Loop |
| Planner | 无统一 planner（有 prompt/context） | `plan_prompt.py`（`/plan` 计划模式）、`plan_limits.py` | `packages/plan` | 无 |
| Memory | `mcp/servers/memory.ts`（知识图谱）、`agentMemory.ts`（按 agent 日志）、`workspaceMemory.ts`（任务工作台项目记忆） | `memory_manager.py`、`memory_provider.py`、`plugins/memory`、`memory_context.py`、压缩管线 | `packages/compaction`、`packages/session`/`session-query` | 局部 | 
| Skills | `SkillService`、`mcp/servers/skills.ts`、`agentGlobalSkill` 表 | `skills/`（43+142 个 SKILL.md）、`skill_utils.py`、`skill_preprocessing.py`、`evals/evo_skills` | `packages/skill` | 未统一；只有 Cherry 侧 |
| Subagents | 无多 Agent 编排（有 session fork） | `agent/subagents/*`（delegate_task、batch、routes、worktree、output_schema、registry） | `packages/subagent`（132 个 ts）、`packages/team` | 无 |
| Tools / MCP | `ai/mcp/*`、`ai/tools/*`、toolApproval | `tools/builtin/files`、`tools/mcp`、`tools/computer_use`、`tools/registry.py` | `packages/core/tools`、`ptc-runtime`、`mcp`、`extensions` | taskWorkbench 只读 MCP 桥、本地插件层 |
| Computer Use | `ComputerUseService`、`ComputerAutomationSession`、`@cherrystudio/computer-use` | `tools/computer_use/*`（backend/cua/program） | `packages/computer-use`（182 个 ts）、`packages/browser-use` | 与 Cherry 同源可复用，任务工作台尚未接入 |
| Browser | `features/browser/*`（BrowserSessionService、GuestSession、CDP、snapshot） | `browser/*`、`agent/browser_provider.py` | `packages/browser-use` | 与 Cherry 同源 |
| 插件生命周期/DI/事件 | `core/lifecycle`（DI/服务容器）、`features/plugins`、`plugin-sdk`、`mcp/extensions/events` | `plugins/*`、`agent/hooks`（部分） | `packages/boot/plugin-manager`、`vendor/cordis`（inject/plugin 生命周期、Events: emit/parallel/serial）、`docs/cordis-api` | 自研 `ai/plugins`（Worker/CLI/iframe/theme）+ 任务插件 MCP 桥；与上游插件机制重叠 |
| 配置/模型接入 | `ai/provider`、`provider-registry`、凭证/设置 | `providers/`、`auxiliary_*` 多 provider | `packages/llm`、`settings`、`credentials` | 沿用 Cherry |
| 任务状态/恢复 | 任务工作台 TaskEventStore + commitGate + 恢复核对 | `agent/checkpoints/*`、`persistence/*` | `packages/session`、`jobs`、`schedule` | 文件任务专用；无通用长任务检查点/恢复队列 |
| Evaluator | 无 | `evals/`（大量场景脚本，不是统一评估 API） | `benchmarks/` | 无 |
| 知识库 | `features/knowledge`（完整管线） | 无同等模块 | `packages/document` 等 | 沿用 Cherry |
| 独立运行 | 桌面可通过 Electron 打包 | Python 独立进程/CLI | 独立 CLI/web/desktop apps | 桌面源码可离线安装构建回放；真实任务仍依赖外置 Hermes |

### 5.2 许可证结论

- `desktop/` 是 AGPL-3.0 的 Cherry Studio 衍生工作副本（`desktop/LICENSE` 为 AGPL v3，根仓库没有 LICENSE 文件）。
- Hermes 与 DSH 为 MIT；若把 MIT 代码迁移进 AGPL 衍生项目，AGPL-3.0 兼容 MIT，但必须保留 MIT 版权与许可声明、记录来源文件路径和修改内容。
- 若未来想把 OpenAgent 改为 Apache-2.0，则不能把 `desktop/` 的 AGPL 代码按 Apache-2.0 发布；必须先做授权策略决策（继续 AGPL-3.0 开源，或重写/隔离非兼容部分）。当前 Phase 0 不解决该法律决策，但列为阻断发布的高风险项。
- 本次已核对仓库根 LICENSE 现状：根仓库无 LICENSE；`desktop/package.json` 仍是上游 `CherryStudio 2.2.9` 元数据。

---

## 6. Phase 0 结论

1. **仓库真实存在且不是从零开始**：根仓库是 `cheng200606/open-agent-desktop`；`desktop/` 是 Cherry Studio 独立工作副本，已有任务工作台、插件系统、审批、隔离、恢复与测试的大量实现。
2. **“OpenAgent 独立化”目前只完成了桌面代码级脱钩**：源码可脱离 `references/` 构建与回放，但真实任务仍依赖 WSL 中另装的 Hermes；严格独立扫描仍命中 `wslHermesSandbox.ts`/`wslHermesTransport.ts`。
3. **大量规划能力在 Cherry 基线已有基础实现，不应重复实现**：Computer Use、Browser、MCP、Provider/模型管理、会话、知识库、部分 Memory/Skills、生命周期 DI 与事件基础设施均已有代码。后续 Phase 1–5 的首要工作是**统一接口、收编与改造**，而非从零开发。
4. **现有主要架构债务**：两套插件机制并行（Cherry plugin-sdk/PluginManager vs OpenAgent `ai/plugins`）、两套/多套执行路径、无统一 Agent Runtime/能力注册中心/事件总线/Evaluator、任务状态机局限于文件任务、独立化仍依赖外部 Hermes 部署、测试未覆盖全量且有 60 项未提交工作树与双层 Git 跟踪不一致。
5. **基线检查通过但范围有限**：本轮聚焦主进程 142 项、渲染 67 项、共享 9 项、lint 0/0、三组 typecheck 0、electron-vite build 0；未做真实 Electron/WSL/网关与全量单测，不能据此宣称完整验收通过。
