# OpenAgent 独立化与能力融合长期总路线图（Roadmap V1.0）

> **2026-12-22 更新**：当前长期战略已升级为 **Self-improving Autonomous Agent System**，见 [ROADMAP-v2.md](ROADMAP-v2.md)。本文作为 V1.0 历史路线与 Phase 0–8 工程基础保留；与 V2 冲突处以 V2 为准，已锁定产品决策继续有效。V1↔V2 阶段映射与 OA-001…OA-015 任务状态见 V2 第 9–10 节。

制定日期：2026-12-21  
定位：OpenAgent 长期总路线图与产品/技术决策依据。  
配套 Phase 0 审计交付物（基于现场代码实测，不是纸面规划）：

- [项目现状审计](phase0/01-project-audit.md)
- [现有架构分析](phase0/02-architecture-analysis.md)
- [外部项目复用评估](phase0/03-external-reuse-assessment.md)
- [功能差距分析](phase0/04-capability-gap.md)
- [测试基线报告](phase0/05-test-baseline.md)
- [风险与问题清单](phase0/06-risks-and-issues.md)

既有产品约束与历史记录以 [AGENTS.md](../AGENTS.md)、[handoff/START.md](../handoff/START.md)、[handoff/DECISIONS.md](../handoff/DECISIONS.md)、[handoff/ACCEPTANCE.md](../handoff/ACCEPTANCE.md)、[handoff/INDEPENDENCE.md](../handoff/INDEPENDENCE.md) 为准；本路线图不覆盖用户已锁定的产品决策，只在其上定义长期演进顺序。

---

## 0. 愿景与原则

**最终目标**：把 OpenAgent 做成架构统一、功能完整、可独立运行、可持续扩展的开源通用智能体桌面系统；以 ChatGPT Agent 为交互、任务执行、工具调用、记忆和 Computer Use 的能力标杆；以 Cherry Studio、Hermes Agent、DeepSeek Harness 为技术参考，把优秀能力提取、改造、整合进 OpenAgent 自身架构，**运行时不再依赖三个外部仓库**。

执行原则：

1. **先审计、定接口，再迁移**；禁止一次性大规模复制三个项目的代码。
2. **不重复造轮子**：Cherry 基线已有成熟能力优先保留/改造（桌面壳、Provider、会话、MCP、知识库、Computer Use、Browser、DI、数据层等，见 [功能差距](phase0/04-capability-gap.md) §6）。
3. **许可证先审后迁**：Cherry 为 AGPL-3.0，Hermes/DSH 为 MIT；每次迁移记录来源仓库、文件路径、许可证、版权声明、修改内容与目标位置。
4. **不以文档代替代码证据**：区分历史记录 vs 本轮实测，区分回放/模拟/真实；未验证不标完成。
5. **不破坏现有稳定闭环**：文件任务工作台的审批绑定、commitGate、隔离、独立校验、恢复语义在演进中保持不退化。
6. **高风险操作必须可控**：权限、审批、停止、审计始终是核心能力，不是后期补丁。
7. **每轮完成一个可验证闭环**，不同时铺开大量未完成模块；架构变更必须补回归测试。

---

## 1. 目标架构（六层，接口隔离）

```
Presentation   Desktop / Chat / Agent Workspace / Task Dashboard / Memory Center / Skills Center / Settings
Application    Conversation Manager / Task Manager / Agent Coordinator / Workflow Engine / Context Manager
Agent Runtime  Agent Loop / Planner / Executor / Reflector / Tool Dispatcher / Subagent Manager / Agent Evaluator
Capability     MCP Manager / Skills Engine / Plugin Manager / Browser / Computer Use / Terminal / File Ops
Intelligence   LLM Gateway / Model Router / Memory Engine / Knowledge Retrieval / Multimodal / Context Optimization
Infrastructure Event Bus / DI / Persistence / Permission / Logging / Config / Security
```

**三个关键设计约束**（规划第十一章，必须落在架构里）：

1. **Agent Evaluator**：固定任务集评估 Task Success / Tool Accuracy / Planning Quality / Recovery Rate / Memory Accuracy / Execution Cost / Latency / Safety；每次 Agent Runtime 改动都跑回归。
2. **Harness 与 Agent Runtime 分离**：Agent Runtime 决定如何思考/规划/执行；Harness 提供运行环境、上下文、工具、权限、事件、执行约束。换模型/Agent Loop/策略不重写系统。
3. **统一能力注册中心**：Models、Tools、MCP Servers、Skills、Plugins、Subagents、Workflows、Memory Providers、Computer Use Providers 统一注册与发现；新能力不修改核心执行逻辑。

---

## 2. 参考项目定位与复用策略（经 Phase 0 核实后修正）

| 来源 | 定位 | 重点吸收（不直接搬运） | 现有可用基础（复用/适配） |
|---|---|---|---|
| Cherry Studio（AGPL-3.0） | 桌面底座与交互层 | 保留 Electron/React/会话/Provider/MCP/知识库/Computer Use/Browser/DI/SQLite | `desktop/` 已是其工作副本；**Computer Use、Browser、MCP、Provider、Skills 管理器、知识库、事件/DI 基础均已存在，禁止从零重写** |
| Hermes Agent（MIT） | Agent Runtime 核心参考 | Agent Loop 容错/续写/压缩、Memory Provider 接口与护栏、Skills 格式与渐进加载、Subagents 生命周期、Eval 场景、Planner prompt 规则 | 当前仅经 ACP 在 WSL 外置运行；尚未源码整合 |
| DeepSeek Harness（MIT，developer preview） | 工程架构参考 | 插件生命周期、DI/服务上下文、事件语义（emit/parallel/serial）、session 事件溯源、Agent Loop/Tool Registry 可替换设计、sandbox/guard/approval 分层 | 保留 ACP 适配器作代码参考；**不将预览版运行时作为产品依赖，不引入 Cordis 作为第三套 DI** |

复用优先级：**直接复用 → Adapter 适配 → 模块迁移 → 自主实现 → 放弃引入**。  
明确不纳入首版：Hermes 的 IM Gateway/Bots、DSH 的 Desktop/Web/CLI apps、宿主式多渠道平台、插件市场商业化等（P2/放弃）。

---

## 3. 分阶段路线图（Phase 0–8）

### Phase 0：全面审计与基线建立（本轮已完成）

**状态：完成**（2026-12-21，现场代码 + 本轮实跑基线）。  
交付：`docs/phase0/01–06` 与 `docs/ROADMAP.md`；既有文档已链接。

### Phase 1：架构统一（P0，进行中）

**进展（2026-12-21 T29/T30/T31）**：已实现最小可用的 OpenAgent Core 契约层、任务/插件接入、Cherry 能力只读聚合与只读 IPC（[T29](../handoff/status/T29.md)）；已完成插件双轨统一门面与统一描述符/能力投影/只读 IPC，插件生命周期事件跨 Cherry/OpenAgent 统一，事件总线扩展到会话创建/消息保存/工具审批（[T30](../handoff/status/T30.md)）。（[T31](../handoff/status/T31.md) 继续补齐统一插件安装/卸载路由、统一权限/风险模型、MCP/Computer Use 事件，并完成 Phase 2 的通用 Agent Task 状态机、最小 AgentRuntime 与 AgentEvaluator 固定套件。）剩余：插件物理存储合并、事务后事件、其余工具/记忆事件、真实模型/工具接入 AgentRuntime、更多 Evaluator 指标与真实环境验证。

**目标**：核心模块通过统一接口交互，消除重复基础设施，为 Agent Runtime 与扩展生态奠基。

任务清单：
- 建立 `OpenAgent Core` 公共接口（放在 `desktop/src/shared` 或独立包，不放 UI 层）：`IAgentRuntime`、`ITool`、`ITaskManager`、`IEventBus`、`IMemoryStore`、`ISkill`、`IPlugin`、`ICapabilityRegistry`、`IComputerUseProvider`、`IModelProvider`。
- 统一事件总线：在现有 `mcp/extensions/events` 基础上抽象领域事件目录（task/tool/plugin/memory/agent），支持异步订阅、过滤、优先级、错误隔离、日志追踪、持久化与执行链路追踪；定义核心事件（`conversation.created`、`message.received`、`agent.started`、`task.created/planned/started/paused/completed/failed`、`tool.called/completed/failed`、`agent.reflected`、`memory.updated`、`plugin.loaded/unloaded`）。
- 统一插件生命周期：**先决策合并 Cherry plugin-sdk 与 OpenAgent `ai/plugins` 双轨**（见风险 R03），形成单一 PluginManager，保留现有任务只读 MCP 桥兼容。
- 统一能力注册中心：Models、Tools、MCP、Skills、Plugins、Subagents、Workflows、Memory Providers、Computer Use Providers 的统一目录与动态发现。
- 统一配置/日志/追踪/权限：不新造第二套配置或 DI；在 `core/lifecycle`、Preference、`loggerService`、`toolApproval` 上扩展。
- 明确权威仓库与提交流程（风险 R06/R07）：统一根仓库与 `desktop/` 的跟踪/提交策略，保住干净基线。

**验收**：核心模块通过 `OpenAgent Core` 接口交互；不存在同一能力的并行基础设施（插件/任务/事件至少各收敛为一套）；旧有 `task_workbench.*` IPC 与任务契约不破坏；聚焦测试/typecheck/lint/build 通过；新增接口有单测。

### Phase 2：核心 Agent 能力融合（P0，进行中）

**进展（2026-12-21 T31 最小闭环）**：已新增通用 Agent Task 状态机、可注入 AgentRuntime（Planner/Executor/Reflector/Retry）、Core 事件桥和 AgentEvaluator 固定套件（详见 [handoff/status/T31.md](../handoff/status/T31.md)）；[T32](../handoff/status/T32.md) 已将 AgentRuntime 接入本地 Core 工具执行器、加入 `AgentTaskStore` 持久化/中断恢复与可选 Hermes ACP Planner/Executor；真实模型/真实 WSL Hermes 闭环、Memory/TaskManager 完整持久化仍待后续。 [T33](../handoff/status/T33.md) 进一步新增 `agent_task.list/get/resume` IPC 与 `AgentTaskRecoveryPanel` 恢复 UI、`DesktopAgentTaskService`（`useHermes` 走 Task Workbench 的 `TaskAcpBridge`），并用 `agentRuntimeHermes.manual.test.ts` 完成真实 WSL Ubuntu + bwrap Hermes 闭环（WorkBuddy 合成输入 1 passed，WSL 隔离探针 10 项通过）；同时修复/隔离 Windows 符号链接与路径测试失败。同 T33 还新增 `modelPlanner.ts`（OpenAI-compatible 模型 Planner/Reflector/Executor + 429/5xx 退避重试）、`agent_task.start` IPC 与三后端（local/model/hermes）新任务创建、AgentRuntime 取消信号与 reflector 错误隔离；模型后端已用本地假网关真 HTTP 闭环验证。检查点续跑、Memory/TaskManager 完整持久化仍待后续。

**目标**：独立完成多步骤任务，支持工具调用、失败恢复、任务暂停/恢复，形成可测试的 Agent Runtime 组件（禁止单体大函数）。

- B01 Agent Loop：可替换驱动；复用现有 `aiSdk/Agent.ts` 与 ACP/Hermes 执行后端作为首批 Executor。
- B02 Planner：动态规划、执行中调整计划（借鉴 Hermes plan prompt / DSH plan 包）。
- B03 Executor：模型调用 + 工具调用循环；与 Harness 解耦。
- B04 Reflector：结果检查、反思纠错（超越当前仅文件校验一次纠正）。
- B05 Tool Dispatcher：统一工具调度（参数校验、超时、错误、日志、权限、风险等级）。
- B06 Context Manager：上下文构建、压缩、长任务摘要（保留目标/约束/证据）；参考 Hermes compressor。
- B07 Task State Manager：通用任务状态机（PENDING/PLANNING/RUNNING/WAITING_FOR_TOOL/WAITING_FOR_APPROVAL/PAUSED/RETRYING/COMPLETED/FAILED/CANCELLED）；现有文件任务工作台作为其特化/适配，**不另建第三套任务模型**。
- B08 Retry Controller + B09 Checkpoint Manager：失败重试、退避、检查点、暂停恢复；写入副作用不自动重放，需重新审批。
- B10 Agent Evaluator：固定任务集 + 指标（见 §4），每次 Runtime 改动回归。
- 长任务：支持任务暂停/恢复/重启核对；将现有 commitGate 语义推广为通用“副作用确认”机制。

**验收**：通过 Agent Runtime 独立完成至少一个多步骤真实任务；工具失败可恢复；暂停/恢复与重启不重复写入；Evaluator 报告可复现；核心组件均有单元测试。

### Phase 3：桌面端体验完善（P0）

- ChatGPT 式统一体验：左侧可隐藏窄侧栏（Chat/任务/记忆/插件/设置）、中间单列对话流、底部 composer；任务进度在对话流展开，右侧可折叠 diff/产物审阅区。
- 工具调用过程可视化、执行日志、错误可操作提示、加载/异常状态完整。
- 多模型切换与任务模型选择打通（模型选择与 Agent Runtime 解耦）。
- Agent 工作区：会话内发起任务、任务历史、审批摘要卡。
- 长对话性能：虚拟滚动/长报告/长路径/窄窗；light/dark；响应式。
- 品牌与视觉基线：wordmark、单色线性几何空状态、统一线性图标、正式应用图标、token/组件记录（T19/T20/T21 余项）。
- Memory Center / Skills Center 基础页面入口（与 Phase 4 同步）。

**验收**：真实窗口走查 + 截图证据；宽/窄/明/暗/多主题一致；无页面错误；关键交互不破坏既有 testid/IPC/状态机。

### Phase 4：记忆与 Skills 系统（P1）

- 统一 Memory Engine：分层记忆 Working / Episodic / Semantic / Procedural / Project；建立在现有 `memory.ts`、`agentMemory.ts`、`workspaceMemory.ts`、知识库检索与 SQLite 之上，不另造孤立存储。
- 记忆检索、压缩、去重、更新、冲突处理；来源可追溯；自动写入护栏（可一键关闭、按项目隔离、版本回滚、敏感过滤、配额）。
- 记忆管理界面：查看/编辑/删除/导入/导出。
- 统一 Skills Engine：兼容 Hermes SKILL.md 与 Cherry 现有 Skill 体系；注册/发现/加载/卸载/元数据/版本/权限/依赖；成功任务技能沉淀（失败/取消/拒绝不生成）。
- Skills 权限体系与安全使用说明。

**验收**：跨会话相关记忆召回；两项目互斥标记不串；删除后不再召回；关闭后不新增；成功任务可沉淀/回滚；Skills 可在任务中使用且权限受控。

### Phase 5：Computer Use 与多智能体（P1）

- 复用 Cherry `ComputerUseService`/`@cherrystudio/computer-use` 与 `features/browser`，接入统一 Capability/Tool/审批模型与任务。
- 浏览器自动化、页面元素识别、截图与视觉理解、鼠标/键盘/窗口/应用操作；**分层执行：API/结构化接口 → DOM/自动化 → 视觉/GUI**。
- 操作结果验证与失败恢复；操作日志与截图证据（GUI 不承诺逐字节校验）。
- 权限控制与风险等级；**先拍板接管/共存模式与高危禁票清单**（文件删除、外部发布、支付、Git 推送、批量修改等必须确认/必要时禁止）。
- SubagentManager/Coordinator：Subagent 创建/注册/委派/并行/汇总/依赖/重试/通信/权限隔离/成本统计；专业 Agent 最小权限；先实现只读子任务并行与主任务验收。

**验收**：受控本地表单浏览器任务 + 停止后无后续操作；GUI 高危被拦截；外部发送单独批准；子任务失败可定位且不覆盖主任务成果；多 Agent 任务归属/审批清晰。

### Phase 6：性能、安全和可靠性（P0/P1）

- 内存/上下文/工具调度/事件处理/长任务优化。
- 异常恢复：长时间运行不因单个工具/插件异常崩溃；插件崩溃隔离扩展到统一插件层。
- 安全：统一沙箱/权限审计/数据备份/升级机制；密钥不落日志；敏感信息过滤；真实工作区隔离边界明确（WSL+bwrap 与/或 Windows 方案 A 决策）。
- 可靠性测试矩阵：多小时负载、并发、进程崩溃/强杀、磁盘满、断网、升级/回滚、备份还原；覆盖真实与回放不同层级。

**验收**：长时间运行稳定；故障不导致整体崩溃或数据损坏；关键操作有审计；恢复流程可复现并有不重复写入证据。

### Phase 7：外部项目依赖清理与独立化（P0）

- 决策并落实**运行时自包含**：随包内置执行器或把所需能力沉淀为 OpenAgent 自身 TypeScript Agent Runtime；去掉对 WSL 内 `/opt/openagent/hermes-src` 等外部源码部署的依赖。
- 删除不必要外部依赖/临时 Adapter/重复模块（保留历史参考说明；不破坏通用 ACP 入口除非已迁移消费者）。
- 统一配置与启动流程；整理内部代码；更新安装与部署脚本。
- 在无 `references/`、无外部 Hermes 源码、干净环境的机器上验证独立安装、构建、运行与真实文件任务闭环；通过严格独立检查（默认与 `-RequireStandalone`，并补齐 Node 等价检查脚本解决 pwsh7 依赖）。
- 记录参考项目实际版本；保持 `references/` 只读。

**验收**：不依赖外部仓库源码/子模块/运行时进程/开发环境；安装包可独立安装运行；真实任务通过；严格独立检查退出 0。

### Phase 8：最终产品打磨与发布（P1）

- UI 细节/动效/交互/错误提示/性能/无障碍完整走查。
- 自动化测试与质量门禁（根级/产品级 CI 或等价脚本；聚焦回归 + 真实测试条件门禁）；固定任务集 Evaluator 持续回归。
- 文档完善与代码一致；安装包测试（升级/卸载）；发布流程与合规：**先完成许可证决策**（R02），再处理 Cherry AGPL 对应源码交付、第三方声明、品牌、Electron 商标、签名、`electron-builder.yml` 配置。
- 最终交付 18 条检查逐项复核（见 [功能差距](phase0/04-capability-gap.md) §5）。

**验收**：达到可供真实用户长期使用和社区开发者参与的稳定版本；正式交付评审通过。

---

## 4. 测试与质量体系

- **五层测试**：L1 单元；L2 集成；L3 端到端（Electron/Playwright）；L4 性能（响应/内存/并发/长时）；L5 真实场景（真实模型/真实 MCP/真实文件/真实桌面）。
- **核心验收场景**（沿用规划）：复杂任务执行、跨会话记忆、工具调用、多 Agent 协作、Computer Use、长时间任务、安全性、独立部署。
- **质量门禁**：静态检查、类型检查、单元测试、相关集成测试、必要 E2E、构建验证；核心架构修改必须新增回归测试。不得删除/跳过测试或降低要求制造通过。
- **本轮基线（2026-12-21）**：主进程聚焦 142 passed / 11 skipped、渲染 67 passed、共享 9 passed、lint 0/0、三组 typecheck 0、electron-vite build 0；严格独立扫描仍命中 WSL Hermes 路径。详见 [测试基线](phase0/05-test-baseline.md)。

---

## 5. 优先级管理（P0/P1/P2）

| 级别 | 内容 |
|---|---|
| P0 | 项目审计（已完成）、统一架构与接口、事件总线、通用 Agent Runtime、工具系统/权限、统一任务状态管理、模型接入统一接口、核心桌面交互基线、测试与质量门禁、独立化运行时决策/自包含、Agent Evaluator |
| P1 | 长期记忆、Skills 统一与权限、Subagents/多 Agent、Computer Use/Browser 产品化、工作流、长任务检查点/恢复、插件统一、完整视觉/性能/可靠性验收 |
| P2 | 插件市场、Skills 市场、社区共享、高级自动化、多模态扩展、高级数据分析、个性化 Agent、IM 网关（Hermes gateway/bots） |

**顺序要求**：优先完成 P0 与架构质量，不为功能数量牺牲架构；不要在 Phase 1 之前大规模搬代码。

---

## 6. 每轮持续开发机制

每轮按闭环执行：**读取路线图/最新状态 → 检查代码与 Git（两层仓库）→ 检查测试与证据 → 识别最重要问题 → 按依赖与收益排序 → 实施单一完整闭环 → 测试验证 → 修复 → 复核 → 更新文档**。

每轮记录：修改模块/文件、解决的问题、新增功能、实际执行的命令与退出码、测试结果、性能变化（如有）、未测/受阻项、尚存问题、下一轮优先事项。  
文档更新原则：已有文档优先维护原文件，避免重复体系——状态与验收继续更新 `handoff/PROGRESS-v0.2.md`、`handoff/ACCEPTANCE.md`、`handoff/BACKLOG.md`、`handoff/INDEPENDENCE.md`、`handoff/status/*`；架构级决策可新增 `handoff/status/` 或 `docs/` 记录；本文件作为总路线图持续修订（版本升级时保留变更记录）。

**停止条件**：P0/P1 全部达到验收标准、独立部署验收通过、核心测试与真实场景通过、无未解决严重问题，才进入正式交付评审；单轮完成不代表项目完成。

---

## 7. 当前立即可执行的下一步（从 Phase 0 进入 Phase 1）

1. **确认待决事项**（见 [风险清单](phase0/06-risks-and-issues.md) 末节）：许可路线、权威仓库/提交策略、独立化执行器路线、插件合并方向、GUI 接管/禁票、Windows 隔离范围、Memory 后端、文档五件套是否建立、是否可提交 60 项未提交改动、真实网关测试授权。
2. 在确认后先做 **Phase 1 架构统一最小闭环**：
   - 定义 `OpenAgent Core` 接口包与事件目录；
   - 统一事件总线（复用 `InMemoryEventBus` 扩展 + 持久化/trace 设计）；
   - 输出插件双轨合并方案并实现单一 PluginManager 雏形；
   - 建立 CapabilityRegistry 与 Tool 接口；
   - 补充根级/Node 可运行的检查脚本，解决 pwsh7 依赖；
   - 同步处理根/desktop 双仓库基线问题。
3. 然后以现有任务工作台作为首个 `ITaskManager`/`IAgentRuntime` 适配样例，验证接口不是空中楼阁，并保证既有审批/提交/恢复语义与测试不退化。

---

## 8. 文档变更记录

- 2026-12-21：创建 Roadmap V1.0；记录 Phase 0 审计结果、现场能力修正（Cherry 已有 Computer Use/Browser/Memory/Skills/MCP 等基础，禁止重复造轮子）、待决事项与 Phase 1 下一步。
- 2026-12-22：战略升级，新增 [Roadmap V2.0](ROADMAP-v2.md)（Self-improving Autonomous Agent System）；本 V1.0 保留为历史与工程基础，不改写既有阶段结论。桌面技术栈确认保持 Electron + TypeScript；OA-001…OA-015 新任务与 V1 映射见 V2 §9–§10。
