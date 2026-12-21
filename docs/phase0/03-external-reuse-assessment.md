# OpenAgent Phase 0 外部项目复用评估报告

日期：2026-12-21  
评估对象：`references/cherry-studio`、`references/hermes-agent`、`references/deepseek-harness`（仅只读对照，未修改）。  
原则：先接口与许可证审查，再按模块迁移；禁止一次性大规模复制。

## 1. 许可证审查摘要

| 仓库 | 许可证 | 关键约束 | 迁移到 `desktop/` 的相容性 | 迁移到独立 Apache-2.0 仓库的相容性 |
|---|---|---|---|---|
| Cherry Studio | AGPL-3.0 | 衍生作品需按 AGPL 提供源码；网络服务亦触发；商业豁免需联系上游 | `desktop/` 已是 AGPL 衍生，兼容 | **不兼容**；除非完全重写/隔离或取得商业许可 |
| Hermes Agent | MIT | 保留版权与许可声明；无担保 | 兼容（MIT 代码可并入 AGPL 项目，保留声明） | 兼容 |
| DeepSeek Harness | MIT（含 vendored MIT 组件） | 保留版权与许可声明；注意 `vendor/` 各目录自身 LICENSE 与 `THIRD_PARTY_NOTICES.md` | 兼容（需保留声明） | 兼容 |

**事实核对**：
- `references/cherry-studio/LICENSE` 为 GNU AGPL v3（661 行）；`desktop/LICENSE` 同为 AGPL v3。
- `references/hermes-agent/LICENSE` 为 MIT（Copyright (c) 2025 Nous Research）。
- `references/deepseek-harness/LICENSE` 为 MIT（Copyright (c) 2026 DeepSeek），另有 `THIRD_PARTY_NOTICES.md` 记录 vendored MIT 包。
- 根仓库当前无 `LICENSE` 文件。若继续以 `desktop/` 为产品底座，当前事实上的许可证是 AGPL-3.0（必须保留 upsteam 版权与许可，并履行 AGPL 源码义务）。规划中提到的“如 OpenAgent 计划继续采用 Apache-2.0”与当前代码事实冲突，需要用户做明确授权决策；Phase 0 不擅自改许可证。

**迁移记录模板（后续每次迁移必须填写）**：

```yaml
source_repo: <CherryHQ/cherry-studio|NousResearch/hermes-agent|deepseek-ai/deepseek-harness>
source_commit: <40 位 SHA>
source_path: <原文件/目录>
source_license: <AGPL-3.0|MIT>
original_copyright: <原文版权行>
modifications: <改造摘要>
openagent_target: <desktop 内新路径>
maintainer: <后续维护责任模块/负责人>
tests: <对应测试与验证证据>
```

## 2. Cherry Studio 复用评估

**基线**：`desktop/` 已是 Cherry `cf5e95e7` 的工作副本，`references/cherry-studio` 当前 HEAD 为 `3fdcd6dc`（比基线新，不能假定完全一致；迁移对照需记录实际 commit）。

### 2.1 评估矩阵

| 能力 | 外部现场模块 | OpenAgent 现有状态 | 处理方式 | 优先级 | 迁移/整合风险 |
|---|---|---|---|---|---|
| 桌面应用架构/窗口/生命周期/DI | `src/main/core/lifecycle`、`core/window`、`core/paths`、`core/security`、`core/job`、`core/scheduler` | 已直接复用 | **保留**，作为 Phase 1 统一 DI 与基础设施底座 | P0 | 低；注意不要另起一套容器 |
| 聊天交互/会话/消息流 | `src/renderer/components/chat`、`pages/home`、`components/composer`、`Sidebar`、`data/services/AgentSession*` | 已复用并有任务工作台扩展 | **保留 + 增量改造**（ChatGPT 风格已开始） | P0 | 中：避免破坏上游测试与既有 IPC |
| 多模型管理/Provider | `src/main/ai/provider`、`packages/aiCore`、`packages/provider-registry`、凭证/设置/计费 | 已复用 | **保留**，在 `packages/aiCore` 之上建立统一 `IModelProvider`/Model Router 接口，不复制 provider 实现 | P0 | 中：模型路由需与任务/Agent Runtime 解耦 |
| MCP 接入 | `src/main/ai/mcp/*`（runtime/connections/servers/oauth/tasks/events） | 已复用 + 只读任务 MCP 桥 | **保留**，统一到 Tool Registry / Capability Registry | P1（按规划表）实际可 P0 收编 | 中：MCP 工具与内置工具审批策略需统一 |
| 知识库 | `src/main/features/knowledge/*`（完整管线）、`mcp/servers/difyKnowledge.ts` | 已复用 | **保留**，作为 Knowledge Retrieval 后端；不重复造 | P1 | 低-中 |
| 插件系统（上游） | `src/main/features/plugins/*`、`packages/plugin-sdk`、`packages/plugin-cli`、`pluginInstallation` 等表 | 与 OpenAgent 自研 `ai/plugins` 并行 | **先评估合并/择一**，不建议继续双轨；在 Phase 1 形成统一 `IPlugin`/生命周期 | P1 | 高：两套 manifest/存储/生命周期差异大 |
| Computer Use | `src/main/services/ComputerUseService.ts`、`ComputerUseApproval.ts`、`src/main/ai/tools/computerUse.ts`、`@cherrystudio/computer-use@0.4.1` | 已在主线可用，任务工作台未接入 | **优先复用**，补任务级授权/风险等级/安全禁票与操作日志、接入 Computer Use Provider 接口 | P1（规划中 Phase 5） | 中：原生包仅支持 win/darwin/linux 预编译；需核对 AX/截图能力在目标机器可用性 |
| 浏览器自动化 | `src/main/features/browser/*`（BrowserSessionService、GuestSession、CDP、snapshot、actions） | 已复用 | **保留并适配**为 Browser/Capability Provider | P1 | 中：动作回放与不可重放语义需与 Agent Runtime 对齐 |
| 长期记忆（部分） | `mcp/servers/memory.ts`（知识图谱文件）、`mcp/servers/agentMemory.ts`（按 agent 日志+文件锁） | 与 `workspaceMemory.ts` 并存 | **保留实现作为存储/工具后端**，在其上建统一 Memory Engine（分层、检索、冲突、护栏） | P0/P1 | 中：现有两种形态语义不同，需抽象 `IMemoryStore` |
| Skills | `src/main/ai/skills/SkillService.ts`、`SkillInstaller.ts`、`mcp/servers/skills.ts`、`agentGlobalSkill`/`agentSkill` 表 | 已在，但未与 Hermes SKILL.md 体系统一 | **保留管理器**，增加统一 `ISkill` 与 Hermes 兼容解析、权限/版本/来源 | P1 | 中 |
| 配置/偏好/安全 | PreferenceService、BootConfig、credential、safeStorage、core/security | 已复用 | **保留** | P0 | 低 |
| 流式消息 | `streamManager`、`aiSdk/Agent.ts`、`messages` | 已复用 | **保留**；Agent Runtime 事件需适配到既有流式展示 | P0 | 中 |
| 多模态 | `messages/messageCapabilities`、`localModel`、`fileProcessing`、`attachment` | 已复用 | **保留** | P2 | 低 |
| 任务/Agent 数据层 | `AgentTaskService`、`AgentTaskRunService`、`JobScheduleService`、`agentTaskRun` 表（调度任务） | 已有调度任务模型，与 taskWorkbench 文件任务模型分离 | **在 Phase 2 统一 Task Manager 模型时参考并整合**，避免另建第三套 | P0 | 高：命名/状态/存储差异 |

### 2.2 复用结论

Cherry 侧不需要“迁移代码”（因为 `desktop/` 就是它的分支）；需要的是：
1. **保留**成熟模块；
2. 在它们之上增加 OpenAgent 统一接口与适配器；
3. **重点解决插件双轨、任务模型双轨、Memory 三处并存**；
4. 评估时以 `desktop/` 当前代码为准，`references/cherry-studio` 只作上游新变化参考（当前已领先基线）。

## 3. Hermes Agent 复用评估

**版本**：`e2b8af9c`（main），`pyproject.toml` 版本 `1.0.6`，Python >=3.11,<3.15。`references/hermes-agent/LICENSE` MIT。仅作设计/算法/格式参考与按需迁移；当前真实任务通过 WSL 外置运行 Hermes，不等于源码已整合。

### 3.1 评估矩阵

| 能力 | 现场模块（路径） | 规模/证据 | 处理方式 | 优先级 | 备注 |
|---|---|---|---|---|---|
| Agent Loop | `agent/conversation_loop.py`、`turn_loop_errors.py`、`tool_executor.py`、`tool_guardrails.py`、`chat_completion_helpers*` | 文件多且高度耦合（单文件含几十个 `_mid*` 辅助函数） | **重点参考设计**（状态、错误恢复、压缩、工具批次、截断续写），不直接整文件移植；在 TS 中重写为独立可测组件 | P0 | Python 与 TS 异构，且 Hermes 依赖其配置/Provider/工具注册表；直接复制会造成巨量依赖 |
| 上下文压缩 | `agent/context_compressor.py` 及 `context_compressor_*` 系列、`conversation_compression*.py`、`compression_facade.py` | 压缩/保留/水位/检查点/遥测一整套 | **重点参考并迁移算法思想**；可与 Cherry `contextBuild` 合并 | P0（长任务） | 需要保证目标/约束/证据保留（现有验收要求） |
| Planner | `agent/plan_prompt.py`（`/plan` 计划模式）、`plan_limits.py` | 提示词模式，不是独立 Planner 引擎 | **参考 prompt 规则**；OpenAgent 需要自己的 Planner 组件（B02） | P0 | — |
| Memory Manager / Provider | `agent/memory_manager.py`、`memory_provider.py`、`memory_context.py`、`memory_manager_tools.py`、`plugins/memory/*` | Provider 接口 + 多 provider hook（prefetch/sync_turn/on_pre_compress） | **重点参考接口与护栏**（预取超时、卡死门禁、v2 checkpoint、敏感信息 redact）；以 TS 实现统一 Memory Engine | P0 | 现有 `plugins/memory` 只有少量目录（config_schema/query_rewrite），具体 provider 需进一步读取；不要假设已有完整外部存储 |
| Skills | `agent/skill_utils.py`、`skill_preprocessing.py`、`skill_bundles.py`、`skills/`、`optional-skills/`、`evals/evo_skills` | 43 个内置 SKILL.md、142 个可选；支持渐进式加载、bundle、索引缓存 | **重点复用格式与目录规范**（SKILL.md + references/templates/assets/scripts）；可选择性迁移一批通用 Skill 内容（记录来源/许可） | P0/P1 | MIT 内容可迁移，但需逐文件核对与声明；Cherry 现有 SkillService 需兼容该格式 |
| Subagents | `agent/subagents/*`（spawn/batch/child_run/config/routes/toolsets/registry/progress/results/output_schema/live_log/sessions/background/worker_ledger/recovery_hints/resumable/continuation/auto_resume） | 21 个模块，设计完整 | **重点参考架构**：路由、批量、输出 schema、隔离、恢复、日志、结果汇总；后续在 TS 中实现 `SubagentManager` | P1 | 不要直接移植 Python 代码；先实现最小 spawn/collect |
| Tool registry / dispatch / guardrails | `tools/registry.py`、`agent/tool_executor.py`、`tool_call_batches.py`、`tool_dispatch_*`、`tool_guardrails.py` | 完整工具调用、批次、超时、尝试记录 | **参考**统一 `ITool`、Dispatcher 和风险/权限字段 | P0 | Cherry 已有 `ai/tools` + `toolApproval`，应在其上统一 |
| 上下文/记忆工具 | `agent/memory_manager_tools.py`、`memory_context.py`、`session_rules/turns.py` | 记忆注入上下文与工具 | 参考并接入 OpenAgent Memory Engine | P1 | — |
| Checkpoints / 恢复 | `agent/checkpoints/*`、`persistence/*` | 有 checkpoint manager/pruning/refs | 参考长任务检查点设计 | P1 | 与 taskWorkbench 的 commit 恢复不同层：这是 Agent 会话/执行检查点 |
| 评测 | `evals/`（大量场景）、`benchmarks`/`tests` | 场景脚本 + 9777 个测试文件 | 参考评估维度与故障注入场景；迁移一小组为 OpenAgent Evaluator 固定任务集 | P1 | 不能直接把 pytest 套件搬进 Electron；要转成任务型评估 |
| Computer Use（Hermes） | `tools/computer_use/*`（cua_backend、native_ax、program、permissions 等） | 16+ 文件 | **参考**；OpenAgent 已有 Cherry `@cherrystudio/computer-use`，优先复用 Cherry，再吸收 Hermes 的权限/观测/程序化思路 | P1 | 避免同时维护两套 CUA 后端 |
| Browser（Hermes） | `browser/*`、`agent/browser_*.py` | CDP/会话/云/真实 profile | 参考；OpenAgent 已有 Cherry browser | P1 | 同上 |
| Gateway/Channels | `gateway/*`、`bots/*` | 大量（475 个 py） | **不纳入首版**（规划未要求 IM 网关） | P2/放弃 | 与个人桌面 Agent 方向不直接冲突，但维护成本高 |
| 调度/Cron | `cron/*`、`hermes_cli/*` | 完整 cron | **参考**；OpenAgent 已有 Job/Scheduler，避免重复 | P2 | — |

### 3.2 复用结论

- Hermes 是 **Agent Runtime 设计的主要参考源**，尤其：Agent Loop 的容错/续写/压缩、Memory Provider 接口与护栏、Subagents 生命周期、Skills 格式与渐进加载、eval 场景设计。
- 直接复制 Python 实现不现实也不安全（依赖庞大、与 TS/Electron 架构异构、许可证虽兼容但维护成本高）。推荐 **按模块重写 + 逐条记录设计来源**，必要时迁移纯数据资产（SKILL.md、fixture 场景）并保留 MIT 声明。
- 当前产品通过 ACP 调用另装 Hermes（WSL），不是源码整合；Phase 7 独立化需要把所需能力落到 OpenAgent 自身（TS 实现或随包执行器），不能再以“引用参考克隆”充当运行时。

## 4. DeepSeek Harness 复用评估

**版本**：`@deepseek-ai/dsh-root 0.3.0-rc.4`，`9e7a0955`（master），MIT；`README` 明示 developer preview、会有破坏性变更。`packages` 55 个、`apps` 6 个，Cordis everything-is-a-plugin 架构。`desktop/packages/agent-runtime-deepseek-harness-acp` 已适配其 ACP（仅保留代码参考，不进入任务工作台产品路径）。

### 4.1 评估矩阵

| 能力 | 现场模块/文档 | 处理方式 | 优先级 | 备注 |
|---|---|---|---|---|
| 插件生命周期 | `packages/boot/plugin-manager`、`packages/boot/app-boot`、`packages/bundle`、`vendor/cordis` | **重点参考**：插件安装/启停/配置热更新/兼容性预检/fiber 生命周期；在 OpenAgent 建立统一 `IPlugin` 与 PluginManager（先合并 Cherry 与自研两套） | P1 | DSH 自述预览版，不直接依赖其运行时 API；只吸收设计 |
| 依赖注入 / 服务上下文 | `vendor/cordis`（`ctx.plugin/inject`、Service、Fiber）、`docs/cordis-api/registry.md`、`docs/cordis-api/context.md` | **参考**；OpenAgent 已有 `core/lifecycle`（ServiceContainer/DependencyResolver），优先增强现有 DI，不引入 Cordis 以保持架构统一 | P1 | 避免第三套 DI |
| 事件系统 | `docs/cordis-api/events.md`（`emit`/`parallel`/`serial`、事件声明、错误聚合）、`packages/core/session` 事件日志 | **重点参考**事件声明与调度语义；在 OpenAgent 建立统一 Event Bus（异步订阅、过滤、优先级、错误隔离、持久化、trace）；可复用现有 `InMemoryEventBus` 实现并按需扩展 | P0 | 规划 3.5 的核心；当前分散在 MCP events/IPC |
| 统一执行上下文 / 会话日志 | `packages/core/session`、`session-store`（append-only event log、projection、fork）、`packages/core/scope` | **参考**事件溯源与增量投影思路；OpenAgent 已有 `TaskEventStore`（文件）与 SQLite 会话，应抽象统一事件/投影接口 | P0 | 不直接搬代码（307 文件） |
| Agent Loop / Agent 抽象 | `packages/core/agent-loop`、`agent`、`agent-default-model`、`tools`、`tool-registry-native`/`ptc` | **参考**“Agent 驱动可替换 + 根工具注册表 + guarded pipeline + 可取消/保留 inbox 语义”；OpenAgent 自研 `Agent Runtime` 时对标这些职责拆分 | P0 | 与 Hermes 参考互补：DSH 偏工程契约，Hermes 偏执行经验 |
| 工具注册/调度 | `packages/core/tools`、`tool-registry-native`、`tool-registry-ptc`（run_code/PTC）、`agent-tool-presentation` | **参考**统一 Tool Registry + 执行管线 + 并行/排他屏障；OpenAgent 在 Cherry `ai/tools` 上实现统一 Dispatcher | P0 | 规划 3.4 |
| 子 Agent / Team | `packages/subagent`（132 ts）、`packages/team`（21 ts） | **参考**子 Agent 接口与团队编排；结合 Hermes subagents 设计 OpenAgent SubagentManager | P1 | 不直接移植整个包 |
| 沙箱/权限/审批 | `packages/sandbox`、`packages/guard`、`packages/extensions`、`docs/subsystems/approval.md`、`permission-presets.md`、`sandbox.md` | **参考**权限预设与审批抽象；与 OpenAgent 现有 taskWorkbench 审批/commitGate 和 Cherry `toolApproval` 对齐 | P0/P1 | 安全是硬约束 |
| Computer Use / Browser Use | `packages/computer-use`（182 ts）、`packages/browser-use` | **参考**接口与工具形态；OpenAgent 优先复用 Cherry `@cherrystudio/computer-use` 与 `features/browser` | P1 | 避免三套后端 |
| Skills | `packages/skill` | 参考；与 Hermes SKILL.md 规范和 Cherry `SkillService` 对齐 | P1 | — |
| Compaction / Session Query | `packages/compaction`、`packages/session-query`、`packages/spill` | 参考长会话上下文管理；与 Hermes compressor 选型后择优实现 | P1 | — |
| Boot / Profile / 配置 | `packages/boot/*`、`packages/boot/config-editor`、`packages/settings` | 参考配置加载/校验/热更新设计；OpenAgent 已有 BootConfig/Preference，不替换 | P2 | — |
| Apps/Desktop/Web/CLI | `apps/desktop`、`apps/web`、`apps/cli`、`apps/desktop-host` | **不纳入首版**（OpenAgent 桌面用 Cherry Electron） | 放弃 | 仅参考 `apps/desktop` 交互/打包思路如需要 |
| `desktop/src/main/services/deepSeekHarness` | Cherry 侧已有 DSH 服务/适配 | 保留为代码参考，不进入产品路径（T22 已决定） | — | 注意其仍被通用 localAgent 预设引用 |

### 4.2 复用结论

- DSH 的强项是 **工程架构与契约**：Cordis 插件生命周期/DI、事件语义、session append-only + projection、Agent Loop 与 Tool Registry 的可替换设计、sandbox/guard/approval 分层。这些应作为 OpenAgent Phase 1（架构统一）和 Phase 2（Agent Runtime）的**设计蓝本**。
- DSH 为 developer preview，且有 55 个包、数千文件；**不建议把 DSH 运行时作为依赖引入桌面**。OpenAgent 应实现自己的轻量版本（TS），保留相似概念与接口边界，而不是复制 `packages/core` 或引入 Cordis。
- 现有 ACP 适配器保留作为兼容入口/参考，不进入任务工作台默认路径。

## 5. 外部模块 → OpenAgent 目标模块映射汇总（按规划的 5.2 + 现场修正）

| 外部来源 | 能力 | 目标模块（OpenAgent） | 现场状态 | 优先级 | 复用方式 |
|---|---|---|---|---|---|
| Cherry | Desktop UI / 窗口 / 生命周期 | `desktop` 底座 | **已复用** | P0 | 保留 |
| Cherry | Model Provider / 凭证 / 配置 | 模型接入层（建立在 `ai/provider` + `aiCore` 上） | **已复用** | P0 | 加 `IModelProvider`/Router 适配层 |
| Cherry | Conversation / Session | Application 层 Conversation Manager | **已复用** | P0 | 保留并接入统一事件/任务 |
| Cherry | MCP | Capability 层 MCP Manager | **已复用** | P0 | 统一 Tool Registry |
| Cherry | Knowledge | Intelligence 层 Knowledge Retrieval | **已复用** | P1 | 保留 |
| Cherry | Computer Use | Capability 层 Computer Use Provider | **代码已在** | P1（Phase 5） | 优先复用 + 任务级授权 |
| Cherry | Browser | Capability 层 Browser Automation | **代码已在** | P1 | 复用 + 适配 |
| Cherry | Memory（MCP 图谱 + agent memory） | Memory Engine 存储后端 | **代码已在** | P0/P1 | 抽象 `IMemoryStore` 接入 |
| Cherry | Skills（SkillService + 表） | Skills Engine 管理器 | **代码已在** | P1 | 统一格式与注册中心 |
| Cherry | 插件（PluginManager/plugin-sdk） | Plugin Manager | **与自研冲突** | P1 | Phase 1 决策合并 |
| Hermes | Agent Loop / 压缩 / 工具执行 | Agent Runtime 执行层设计 | **仅外置 ACP** | P0 | 参考重写（TS），不是移植 |
| Hermes | Memory Provider / 护栏 | Memory Engine 接口与护栏 | **未落地** | P0/P1 | 参考接口与策略 |
| Hermes | Skills 格式/SKILL.md | Skills Engine 内容与解析 | **未统一** | P0/P1 | 复用格式与部分内容（记录 MIT） |
| Hermes | Subagents | Subagent Manager | **未落地** | P1 | 参考架构重写 |
| Hermes | Planner（plan mode） | Planner 组件 | **未落地** | P0 | 参考提示词/规则 |
| Hermes | Evals | Agent Evaluator 场景集 | **未落地** | P1 | 参考场景设计 |
| DSH | 插件生命周期 / DI | Plugin Manager / DI 增强 | **未统一** | P1 | 参考设计，用现有 lifecycle |
| DSH | 事件系统 / session 事件溯源 | Event Bus / 统一任务事件 | **未统一** | P0 | 参考契约，扩展现有 |
| DSH | 统一工具注册/调度 | Tool Dispatcher | **未统一** | P0 | 参考管线设计 |
| DSH | Subagent / Team / sandbox / approval | 参考 | **未落地** | P1 | 参考；不引入运行时 |

## 6. 复用风险与限制

1. **版本漂移**：`references/cherry-studio` 和 `references/hermes-agent` 的当前 HEAD 已不同于 README 首验记录；任何迁移/对照必须先记录实际 commit，并避免把上游新增差异误当 OpenAgent 改动。
2. **AGPL 传染性**：任何直接把 Cherry 新代码合并进 `desktop/` 都继续受 AGPL 约束；MIT 代码迁移需保留声明，但若最终想闭源会受 Cherry AGPL 限制。
3. **外部项目测试不可直接用于验收**：Cherry 有 3580 个测试文件，Hermes 有 9777 个 `test_*.py`，DSH 有 2692 个测试；全量运行成本极高，且 Python/TS 环境不同。OpenAgent 需要自己的聚焦测试 + 固定任务集 Evaluator，而非以“上游有测试”作保证。
4. **DSH 预览版不稳定**：不要依赖其内部插件 API；只借设计。
5. **Hermes 部署版本未核对**：`wslHermesSandbox.ts` 引用 `/opt/openagent/hermes-src`，当前 WSL 内实际部署版本与 `references/hermes-agent` HEAD 关系未核实，需要 Phase 7 前记录。
6. **代码质量无法仅靠规模判断**：Cherry 有长期删减/重构痕迹，Hermes 代码文件高度碎片化（单个 `conversation_loop.py` 千行以上、大量 `auxiliary_*`），DSH 包多且预览；迁移应按模块边界与测试可行性评估，不能盲目搬。
