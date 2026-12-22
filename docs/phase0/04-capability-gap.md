# OpenAgent Phase 0 功能差距分析

日期：2026-12-21  
方法：以《OpenAgent 独立化与能力融合开发规划 V1.0》的模块 A–G、Phase 0–8 与最终交付标准为 checklist，对照现场代码、既有 handoff 证据和本轮测试基线逐项判定。  
判定口径：
- **已有**：当前代码存在且可定位，有相应测试或证据（不自动等于完整验收）。
- **部分**：有基础实现但缺规划要求的接口、统一性、任务接入或完整验收。
- **缺失**：未发现产品实现（可能有参考项目设计可借鉴）。
- **仅外部/参考**：当前通过外置 WSL Hermes 或参考仓库设计存在，尚未沉淀进 OpenAgent 自身。

## 1. 七大核心能力（规划 1.2）

| # | 能力 | 现状 | 关键证据 | 差距 |
|---|---|---|---|---|
| 1 | 智能对话（多模型/上下文/流式/多模态） | **已有**（Cherry 基线） | `src/main/ai/provider`、`packages/aiCore`/`provider-registry`、`streamManager`、`messages`、`localModel`、`features/fileProcessing` | 规划要求统一 Model Provider 抽象/路由/回退/费用统计——已有配置与目录基础，缺任务级 `IModelProvider` + Router 统一层；无需重做聊天 |
| 2 | 自主执行（规划/分解/执行/反思/纠错/交付） | **部分** | 任务工作台 `taskWorkbenchService.ts`：状态机、一次纠正、独立校验、审批、恢复；`aiSdk/Agent.ts` 通用 loop | 无通用 Planner/Reflector/动态任务分解/长任务规划；现有状态机仅文件任务专用；无通用 Task Manager |
| 3 | 工具生态（MCP/Skills/插件/API/终端/本地应用） | **部分** | Cherry MCP 全套、`ai/tools`、`toolApproval`；OpenAgent `ai/plugins` + `taskPluginBridge`；`SkillService` | 无统一 `ITool`/Tool Dispatcher/能力注册中心；插件双轨；Skills 双体系；终端/本地应用集成未纳入统一风险模型 |
| 4 | 计算机操作（浏览器/桌面/文件/GUI） | **部分（基础已在）** | `ComputerUseService`、`@cherrystudio/computer-use@0.4.1`、`ComputerUseApproval`、`ai/tools/computerUse.ts`；`features/browser`（CDP/snapshot/actions） | 未接入任务工作台/Agent Runtime；未做任务级授权、风险等级、禁票清单、操作日志/截图证据统一；未做多任务隔离与接管/共存模式 |
| 5 | 长期记忆（画像/经验/项目/跨会话） | **部分** | `workspaceMemory.ts`（项目加密模板记忆）、`mcp/servers/memory.ts`（知识图谱）、`agentMemory.ts`（agent 日志+锁） | 无统一分层记忆（工作/情景/语义/程序/项目）、无自动摘要与语义召回、无冲突处理/去重/记忆中心 UI；现有三处存储未统一 |
| 6 | 多智能体协作（Subagents/委派/并行/汇总） | **缺失** | 无产品实现；Cherry 有 session fork 与 context checkpoint 但不是多 Agent | SubagentManager、Coordinator、并行队列、权限隔离、成本统计均缺；Hermes/DSH 有可参考设计 |
| 7 | 系统自进化（任务评估/反馈/优化） | **缺失** | 无 Agent Evaluator；只有 `m1/verify.mjs` 与 `reportValidator` 专项校验、`evals/` 仅外部参考 | 无固定评估集、无任务成功率/工具准确率/规划质量/恢复率/记忆准确率/成本/延迟/安全维度；无技能自动沉淀完整闭环 |

## 2. 规划模块 A–G 逐项差距

### 模块 A：桌面交互系统

| 编号 | 能力 | 状态 | 依据/差距 |
|---|---|---|---|
| A01 | 主界面布局优化 | **部分** | Cherry 桌面 + ChatGPT 风格改造（`chatgpt-theme.css`、侧栏/消息流/审阅区）已有；T19/T20 记录完整品牌视觉/图标/token/组件记录未完成 |
| A02 | 多会话管理 | **已有** | Cherry 会话/侧栏/搜索/历史成熟；任务按会话筛选已实现 |
| A03 | Agent 对话模式 | **部分** | 有会话内任务切换（`ChatContent` + `TaskWorkspace`）；无通用 Agent 任务对话（规划/步骤/工具过程）模式；当前仅文件任务工作台 |
| A04 | 文件拖放和附件预览 | **已有** | Cherry 附件/预览/`fileProcessing`/`FilePreview`；任务工作台工作目录 chip 化已实现 |
| A05 | Markdown 与代码渲染 | **已有** | Cherry markdown/代码/文件预览成熟 |
| A06 | 工具调用过程展示 | **部分** | `MessageProcessGroup`、`ToolBlockGroup`、`AgentToolCallCard` 已有；任务工作台时间线/阶段条已有；缺统一工具调用可视化的跨运行时一致性 |
| A07 | Agent 执行状态展示 | **部分** | 任务工作台状态/阶段条/错误码已实现；仅限文件任务状态机；通用 Agent 状态（PLANNING/WAITING_FOR_TOOL 等）未实现 |
| A08 | 任务进度面板 | **部分** | 任务历史列表、审阅区、阶段条已有；无多任务队列面板、子任务面板 |
| A09 | 多模型切换 | **已有** | Cherry ModelSelector/设置/Provider；任务工作台固定 Hermes 执行器但仍选模型 |
| A10 | 设置和配置中心 | **部分** | Cherry 设置齐全；Hermes 配置向导已有；缺 Memory Center、Skills Center、统一权限/安全中心 |

### 模块 B：Agent Runtime

| 编号 | 能力 | 状态 | 依据/差距 |
|---|---|---|---|
| B01 | Agent Loop | **部分** | Cherry `aiSdk/Agent.ts` + hooks/observers；任务工作台专用编排；无统一可替换 `IAgentRuntime`。**硬约束：不能写成巨型单函数**——现有 `taskWorkbenchService.ts` 1007 行已需拆分 |
| B02 | Planner | **缺失** | 无 Planner 组件；可参考 Hermes `plan_prompt.py` 与 DSH `packages/plan` |
| B03 | Executor | **部分** | 执行能力分散在 AI SDK Agent、ACP（Hermes/DSH）、taskWorkbenchRuntime；无统一 Executor 接口 |
| B04 | Reflector | **缺失** | 仅任务工作台“校验失败后一次纠正”；无通用反思/纠错步骤 |
| B05 | Tool Dispatcher | **部分** | Cherry `ai/tools` + MCP manager + `toolApproval`；插件桥只读；缺统一调度抽象（超时、风险、日志、权限、返回格式） |
| B06 | Context Manager | **部分** | Cherry `contextBuild/`、`streamManager/context/`、`AgentSessionContextService`；缺跨任务/记忆/技能的统一上下文构建与压缩（Hermes wrapper 需参考） |
| B07 | Task State Manager | **部分** | `taskEventStore` + `TASK_TRANSITIONS` 仅文件任务状态；目标状态集（PENDING/PLANNING/RUNNING/WAITING_FOR_TOOL/WAITING_FOR_APPROVAL/PAUSED/RETRYING/COMPLETED/FAILED/CANCELLED）未统一实现；`AgentTaskService/AgentTaskRunService` 存在另一套调度任务模型 |
| B08 | Retry Controller | **部分** | `MAX_VALIDATION_ATTEMPTS` 一次纠正；`MAX_READONLY_RETRIES=2`；单任务重试逻辑散落；无统一 Retry Controller/退避策略 |
| B09 | Checkpoint Manager | **部分** | Cherry `AgentSessionContextCheckpoint`；`agent/checkpoints` 仅外部；任务工作台有提交点恢复/重启对账，但无通用长任务检查点（Phase 2 B09 / T25 长任务压缩和恢复未完成） |
| B10 | Agent Evaluator | **缺失** | 无评估模块；规划第十一章要求必须补充 |

### 模块 C：Skills 与插件生态

| 编号 | 能力 | 状态 | 依据/差距 |
|---|---|---|---|
| C01 | Skills 注册与发现 | **部分** | Cherry `SkillService`、`findAllSkillDirectories`、`agentGlobalSkill` 表；Hermes SKILL.md 目录体系未接入 |
| C02 | Skills 加载与卸载 | **已有（Cherry 侧）** | `SkillService`/`SkillInstaller`；任务工作台/Agent Runtime 与 Cherry Skills 未统一 |
| C03 | Skills 元数据管理 | **部分** | Cherry schema 有 name/description/source/version/tags；与 agent skills/MCP skills 边界未统一 |
| C04 | Skills 版本管理 | **部分** | `contentHash`/来源/版本字段与 `SkillInstaller`；缺统一版本历史/回滚语义（Hermes 有 skills index/evo） |
| C05 | Skills 权限管理 | **缺失** | 无统一 Skills 权限体系；只有插件/工具的审批 |
| C06 | Skills 依赖管理 | **部分** | `mcpSkillContent`/`skillDependencies` 存在（Claude Code 侧），未统一 |
| C07 | MCP 集成 | **已有（底座）** | Cherry MCP 完整；OpenAgent 只读任务桥已接入；缺统一能力目录暴露 |
| C08 | 插件生命周期 | **部分** | OpenAgent 自研 `pluginRuntime`（安装/启停/日志/卸载/崩溃隔离）+ Cherry `PluginManagerService`；双轨未合并 |
| C09 | 插件隔离 | **部分** | Worker/CLI 子进程/iframe 已有；第三方插件仍是受信任本机代码（文档已声明），缺统一沙箱/权限声明 |
| C10 | 插件市场基础设施 | **已有（Cherry 侧部分）** | Cherry `marketplace` 路由/skill marketplace/plugin marketplace 基础存在；规划为 P2；OpenAgent 自研插件无市场 |

### 模块 D：长期记忆系统

| 编号 | 能力 | 状态 | 依据/差距 |
|---|---|---|---|
| D01 | 短期对话记忆 | **已有** | Cherry 会话/消息/上下文/压缩基础；AgentSessionContextService |
| D02 | 长期用户记忆 | **缺失** | 无用户画像/跨会话用户事实记忆（`agentMemory` 偏 agent 私有文件；`memory.ts` 为知识图谱 MCP） |
| D03 | 项目记忆 | **部分** | `workspaceMemory.ts` 项目级加密笔记/模板 + `WorkspaceMemoryDialog`；仅限任务工作台、手动/有限自动模板；无项目知识检索 |
| D04 | 工作记忆 | **部分** | 会话上下文/任务事件存在；无独立工作记忆抽象 |
| D05 | 经验记忆 | **缺失** | 无成功任务经验沉淀/技能自动生成（T24 未完成/历史部分） |
| D06 | 记忆检索 | **部分** | 知识库检索成熟（per-base sqlite-vec/BM25）；记忆检索无统一入口/分层召回 |
| D07 | 记忆压缩 | **部分** | Cherry contextBuild/streamManager；Hermes `context_compressor*` 仅参考；任务工作台无长任务摘要压缩 |
| D08 | 记忆去重 | **缺失** | `workspaceMemory` 有模板去重；统一记忆去重未实现 |
| D09 | 记忆更新 | **部分** | 项目记忆可手动保存/编辑/回滚；无自动写入管道（仅成功任务模板有限场景） |
| D10 | 记忆冲突处理 | **缺失** | 无 |

### 模块 E：Computer Use

| 编号 | 能力 | 状态 | 依据/差距 |
|---|---|---|---|
| E01 | 浏览器自动化 | **部分** | `features/browser`（BrowserSessionService、GuestSession、CDP、snapshot/actions、BrowserControlSession）已有；未接入任务审批/通用 Agent |
| E02 | 页面元素识别 | **已有** | snapshot（AX + DOM）/describeElement/refs 已有 |
| E03 | 屏幕截图与视觉理解 | **部分** | Computer Use 包支持截图；`ai/tools/computerUse.ts` 返回 observation；多模态模型接入由 Cherry 提供；缺统一视觉理解管线/证据链 |
| E04 | 鼠标操作 | **已有（包能力）** | `@cherrystudio/computer-use@0.4.1` + computerUse tools；未在产品任务闭环中开放 |
| E05 | 键盘输入 | **已有（包能力）** | 同上（type_text/press_key/set_value） |
| E06 | 窗口管理 | **已有（包能力）** | `getWindowInventory`/window query/ComputerWindow；未统一任务集成 |
| E07 | 文件管理 | **部分** | 任务工作台文件闭环 + commitGate 很强；通用文件工具/Cherry 工具存在；但不构成任意文件任务（当前校验器仅 Markdown 汇总） |
| E08 | 应用程序操作 | **部分** | `ComputerUseService` 可 list/open app（不自动启动），AX 观测与动作；缺正式产品任务接入和风险清单 |
| E09 | 操作结果验证 | **部分** | Computer Use 每步返回 observation 且提示“执行完成≠任务成功”；缺任务级验证策略/证据归档 |
| E10 | 失败恢复 | **部分** | 有 stop/批准/清理语义；缺 GUI 操作失败恢复、重试策略 |

**高风险操作确认**：现有 `toolApproval`、`ComputerUseApproval`、`commitGate` 已有审批/风险控制；规划要求“文件删除、外部发布、支付、Git 推送、批量修改必须用户确认”尚未统一为一份风险等级清单与禁票策略（DECISIONS.md 第 6 节也把高危禁票清单列为未决）。

### 模块 F：多智能体协作

| 编号 | 能力 | 状态 | 依据/差距 |
|---|---|---|---|
| F01–F10 | Subagent 创建/注册/委派/并行/汇总/依赖/重试/通信/隔离/成本 | **缺失** | 全部未实现；参考 Hermes `agent/subagents/*`、DSH `packages/subagent`/`team`；可复用 Cherry session fork/context 隔离作为基础 |
| — | Coordinator 架构 | **缺失** | 无 |

### 模块 G：任务管理与工作流

| 编号 | 能力 | 状态 | 依据/差距 |
|---|---|---|---|
| G01 | 任务创建 | **部分（专用）** | taskWorkbench 文件任务创建；Cherry `AgentTaskService`/Job 调度任务另一套 |
| G02 | 任务分解 | **缺失** | 无 Planner 驱动的通用分解；文件任务只有校验纠正 |
| G03 | 任务依赖 | **缺失** | 无任务 DAG/依赖 |
| G04 | 任务优先级 | **缺失** | 无通用队列优先级（Job/Scheduler 可能支持调度但非 Agent 任务队列） |
| G05 | 任务进度 | **部分** | 文件任务事件流/阶段条；缺多任务/子任务进度 |
| G06 | 定时任务 | **部分（Cherry 已有）** | `AgentJobsService`、`scheduled-tasks` 路由、`JobScheduleService`、`cron` 外部参考；但未与 Agent Runtime/任务工作台统一 |
| G07 | 任务暂停恢复 | **部分** | 文件任务停止/重启对账/重新审批；无通用 `PAUSED` 状态与长任务续跑 |
| G08 | 执行历史 | **已有（专用）** | `TaskEventStore` 历史回看、任务页；通用执行历史需统一模型 |
| G09 | 任务提醒 | **部分** | Cherry 通知/任务通知 `agentTaskNotification`；未统一 |
| G10 | 工作流模板 | **部分** | 项目报告模板（`taskWorkbench` 成功任务模板）；无通用 workflow 模板/引擎 |

## 3. 规划阶段（Phase 0–8）完成度判定

| Phase | 规划内容 | 完成度判定 | 现场依据 |
|---|---|---|---|
| Phase 0 全面审计与基线 | 确认仓库、读文档、Git、目录、功能、测试、CI、依赖、三外部项目、功能差距 | **本轮完成** | 本目录 6 份交付物 + `docs/ROADMAP.md`；本轮实跑基线见 `05-test-baseline.md` |
| Phase 1 架构统一 | 模块边界/统一接口/Event Bus/DI/插件生命周期/配置/日志追踪/权限 | **未完成（有部分基础）** | DI：`core/lifecycle` 已有；事件：MCP events 分散；插件双轨；配置/日志/权限分散 |
| Phase 2 核心 Agent 能力融合 | Agent Loop/Planner/Executor/Reflector/Tool Dispatcher/Task Manager/Context Manager/Retry/Checkpoint/Evaluator | **未完成（仅有文件任务闭环）** | 见模块 B；无通用 Planner/Reflector/Evaluator/通用 Task Manager |
| Phase 3 桌面端体验完善 | 主界面/聊天/模型管理/Agent 工作区/任务面板/工具可视化/执行日志/长对话性能/异常态 | **部分** | Cherry UI + ChatGPT 风格改造 + 任务工作台审阅区；完整视觉/图标/token/性能走查未完成（T19/T20/T21） |
| Phase 4 记忆与 Skills 系统 | Skills 迁移完善/记忆分层/检索/更新/冲突/管理界面/Skills 权限 | **部分** | Skills 管理器存在、项目记忆与模板存在；分层记忆/召回/冲突/权限/自动沉淀缺 |
| Phase 5 Computer Use 与多智能体 | 浏览器/GUI/文件/结果验证/Subagent/并行/协调/隔离 | **部分** | Computer Use/Browser 基础代码在；任务接入、风险清单、Subagent/Coordinator 缺 |
| Phase 6 性能、安全和可靠性 | 内存/上下文/调度/事件/长任务/异常恢复/沙箱/审计/备份/升级 | **部分** | A06/A07 进程故障、插件桥压力采样、主题性能采样、隔离与审批强；多小时负载/备份/升级/完整审计缺 |
| Phase 7 外部项目依赖清理 | 删除外部依赖/临时 Adapter/重复模块/统一启动/独立构建运行 | **部分** | 无 `references` 路径引用；离线构建回放已通过（历史）；**严格扫描仍命中 WSL Hermes 路径**；真实任务仍依赖外置 Hermes 源码部署，未独立 |
| Phase 8 最终产品打磨 | UI/交互/错误/性能/测试/文档/安装包/发布 | **未开始/早期** | 图标有占位/更新（T28 部分）；electron-builder 配置/签名/安装升级卸载未验；发布合规（AGPL/品牌/第三方声明）未完成 |

## 4. 三个额外关键设计（规划第十一章）

| 额外设计 | 现状 | 差距 |
|---|---|---|
| 1. Agent Evaluator（Task Success / Tool Accuracy / Planning Quality / Recovery Rate / Memory Accuracy / Cost / Latency / Safety） | **缺失** | 无评估模块、无固定任务集、无每次 Runtime 改动的回归评估。现有 `m1/verify.mjs`、`reportValidator` 只覆盖单一文件汇总任务；`handoff/evidence/*` 是历史过程证据 |
| 2. Harness 与 Agent Runtime 分离 | **部分** | Cherry 已有 ACP/运行时驱动分层，taskWorkbench 却把 `TaskRuntimeId` 固定为 `hermes | dsh` 并把宿主逻辑与 Hermes 路径耦合；需要明确 `Agent Runtime`（思考/规划/执行策略）与 `Harness`（运行环境/上下文/工具/权限/事件/约束）边界与接口 |
| 3. 统一能力注册中心（Models/Tools/MCP/Skills/Plugins/Subagents/Workflows/Memory Providers/Computer Use Providers） | **缺失** | 各能力分散在 `provider`、`ai/tools`、`mcp`、`SkillService`、`plugins`、`ComputerUseService`；无 `CapabilityRegistry` 目录与动态发现 |

## 5. 最终交付 18 条检查（规划第十章）

| # | 条件 | 当前 |
|---|---|---|
| 1 | 核心架构完整 | ✗ 未统一接口/事件/能力注册中心 |
| 2 | Agent Runtime 稳定 | ✗ 仅文件任务闭环；无通用 Runtime |
| 3 | 模型接入正常 | ~ Cherry Provider 可用（本轮未真实调用外网）；缺 Router/统一接口 |
| 4 | 工具系统完整 | ~ 分散；无统一 Tool API/Dispatcher |
| 5 | Skills 系统可用 | ~ Cherry Skills 可用；未统一/权限缺 |
| 6 | 长期记忆正常 | ✗ 仅项目局部/知识图谱/agent 日志；无分层召回 |
| 7 | 多智能体协作可用 | ✗ 缺失 |
| 8 | Computer Use 可用 | ~ 代码已有（Cherry 包）；未产品化接入/风险清单未决 |
| 9 | 任务管理完整 | ~ 文件任务工作台可用；无通用 Task Manager/队列/依赖/暂停恢复 |
| 10 | UI 体验成熟 | ~ 有基础与改造；完整视觉/性能走查未完成 |
| 11 | 权限和安全机制有效 | ~ 文件审批/隔离/提交门强；统一风险模型/插件沙箱/隐私细节待补 |
| 12 | 自动化测试通过 | ~ 本轮聚焦 142 主进程 + 67 渲染 + 9 共享通过；非全量、非真实 E2E |
| 13 | 真实环境测试通过 | ~ 历史有真实 WSL Hermes/WorkBuddy 网关模型证据；本轮未复跑；独立部署未过 |
| 14 | 性能可接受 | ~ 有主题帧率/堆采样历史；无系统性能基线/长会话压测结论 |
| 15 | 文档与代码一致 | ~ 文档较多且有重叠；本轮新增 Phase 0 审计并保留历史文档 |
| 16 | 可独立构建部署 | ~ 桌面源码无参考仓库可离线构建回放（历史）；真实运行时依赖外置 Hermes，安装包未验 |
| 17 | 不依赖三外部项目运行环境 | ✗ 真实任务依赖 WSL 内 Hermes 源码部署；严格独立扫描命中 |
| 18 | 无阻断严重问题 | ~ 仍有未定决策/已知限制（双插件/双任务模型、WSL 边界、Windows 仅隔离目录等） |

**结论**：距离正式交付还存在大量 P0/P1 差距；Phase 0 审计完成不等于项目接近交付。下一阶段应优先 P0：Phase 1 架构统一 → Phase 2 核心 Agent Runtime → Phase 7 独立化中的运行时自包含。

## 6. 已被现有代码覆盖、不应重复开发的清单（防止重复造轮子）

- 模型接入/Provider/凭证/设置/多模态（Cherry）。
- 会话/消息/流式/附件/Markdown/代码渲染/知识库（Cherry）。
- MCP 客户端/服务/oauth/工具桥（Cherry）。
- Computer Use 原生包与审批基础（Cherry，`@cherrystudio/computer-use`）。
- Browser 会话引擎（Cherry）。
- 生命周期 DI/服务容器/窗口/路径/日志/配置（Cherry）。
- SQLite/Drizzle/migration/DataApi（Cherry）。
- 已有 Skills 管理/安装/市场基础（Cherry）。
- 已有任务工作台的文件任务闭环、审批绑定、commitGate、隔离、校验器、插件桥（OpenAgent v0.1）。

**需要新建或统一的核心（不是重复）**：统一能力注册中心、统一事件总线与事件持久化、通用 Task/Agent Runtime 接口与 Planner/Reflector/Retry/Checkpoint/Evaluator、统一 Memory Engine、统一 Skills Engine/权限、统一 Tool API/Dispatcher、统一 Plugin Manager（合并双轨）、SubagentManager、独立化运行时打包与内置执行器。

## 7. 功能差距优先级建议（输入 Phase 1/2）

| 优先级 | 事项 | 对应差距 |
|---|---|---|
| P0 | 建立 `OpenAgent Core` 接口层（IAgentRuntime/ITool/ITaskManager/IMemoryStore/IEventBus/IPlugin/ISkill/ICapabilityRegistry） | Phase 1 |
| P0 | 事件总线统一（task/tool/plugin/memory + 持久化 + trace） | 3.5 |
| P0 | 统一插件生命周期（合并 Cherry plugin 与自研 plugins）并确定信任/权限模型 | C08/C09、架构债务 |
| P0 | 通用 Task Manager + 任务状态机（含暂停/重试/检查点）与现有文件任务工作台的关系 | B07/G01–G10 |
| P0 | 通用 Agent Runtime：Planner/Executor/Reflector/Retry/Checkpoint/Tool Dispatcher，先以现有 Hermes ACP 或内置执行器驱动 | B01–B09 |
| P0 | Agent Evaluator 最小闭环：固定任务集 + 成功率/工具/恢复/成本/延迟/安全指标 | 第十一章、B10 |
| P0 | 独立运行路径：去除外置 Hermes 源码依赖的随包/内置执行器方案 | Phase 7 |
| P1 | 统一 Memory Engine（分层、检索、自动写入护栏、冲突/去重、管理界面） | 模块 D |
| P1 | 统一 Skills Engine（SKILL.md 兼容、权限、版本、自动沉淀） | 模块 C |
| P1 | Computer Use / Browser 接任务、高风险清单、操作日志/截图证据 | 模块 E |
| P1 | SubagentManager/Coordinator/并行队列/权限隔离 | 模块 F |
| P1 | 完整视觉/性能/长任务/安装升级测试与发布合规 | Phase 6/8 |
