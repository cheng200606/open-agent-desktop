# OpenAgent 自我进化路线图（Roadmap V2.0）

制定日期：2026-12-22  
定位：OpenAgent 长期核心技术路线升级为 **Self-improving Autonomous Agent System**。  
关系：V1.0（[ROADMAP.md](ROADMAP.md)）记录 Phase 0–8 的独立化与能力融合路线与现场审计结论，作为历史与工程基础保留；V2 在其上给出自我进化目标、架构、阶段与任务编号（OA-xxx）。两者冲突时以本文为准；已锁定的产品决策（Hermes 唯一产品运行路径、DSH 仅代码参考、v0.1 不公开、许可证先审后迁）继续有效。

> 状态标记沿用 [OpenAgent 开发交接](OpenAgent-开发交接.md)：**仅规划 / 已有代码 / 自动化验证 / Windows 实测 / 已发布**。只有文件、提交、测试或日志能支撑时才升级状态。

---

## 0. 愿景与核心定位

**愿景**：用户只提出目标，OpenAgent 能理解任务、制定计划、组织 Agent、调用工具、积累经验、评估结果，并依据失败与反馈持续改进自身；不仅完成任务，还逐渐提高完成任务的能力。

**定位**：具备自主规划、持续执行、长期记忆、协同工作、客观评估和受控自我改进能力的通用智能体平台。

**三条长期原则**：Research-driven · Open Source · Local-first。

**产品/技术边界（沿用已锁定决策）**：

| 项 | 决策 |
|---|---|
| 桌面技术栈 | 保持 **Electron + React + TypeScript**（Cherry Studio 基线 `desktop/`），不迁移 Tauri/重写桌面端 |
| 主产品运行路径 | Hermes 唯一主运行时；DSH 仅代码参考；不复刻 ChatGPT Desktop/Hermes，也不并存三套 Runtime |
| 记忆与测试基础设施 | SQLite + 本地文件为主；本地向量索引/检索评估可后置，不提前引入分布式基础设施 |
| 模型接入 | 云端 API 与本地模型混合；模型与运行时通过统一 Model Adapter 解耦；本地算力（RTX 4070 Laptop 8GB 显存，32GB RAM）用于本地检索、数据清洗、小模型与 QLoRA 实验 |
| 安全 | 自我改进从设计之初纳入权限分级、隔离实验、版本化、独立评估与回滚；Evaluator 不能被被评估 Agent 控制 |
| 范围 | 首版不追求所有能力本地化；先完成前四阶段核心闭环，不同时铺开多个未完成模块 |
| 既有资产 | Phase 0 审计已完成，见 [phase0/01-project-audit.md](phase0/01-project-audit.md)；Cherry 已含 Computer Use/Browser/MCP/部分 Memory/Skills/DI，优先统一接口与收编，禁止重复造轮子 |

---

## 1. 六大能力与闭环

目标不是“Agent 数量多”，而是六种相互关联的能力形成持续闭环：

| # | 能力 | 含义 | 当前落点（已有基础/待补） |
|---|---|---|---|
| 01 | Autonomous Planning 自主规划 | 理解模糊目标、分析约束、分解任务、制定并动态调整计划 | `modelPlanner.ts`、`AgentRuntime`（Planner/Executor/Reflector/Retry）已有最小闭环；动态重规划与约束建模待补 |
| 02 | Multi-Agent Collaboration 多智能体协作 | 专业 Agent 分配、并行、交换结果、处理冲突，主 Agent 对质量负责 | `subagent.ts`/`subagentManager.ts` 有界只读并行最小实现（T36）；2026-12-22 已接入产品任务流程（`subagent` 后端 + 主任务验收）；Coordinator 与写权限隔离待补 |
| 03 | Persistent Memory 持续记忆 | 不只聊天，还积累经验、项目知识、失败原因、有效流程、用户偏好 | `workspaceMemory.ts`、`agentMemory.ts`、memory MCP、知识库已有局部；统一四层记忆与检索融合待补 |
| 04 | Tool and Environment Interaction 环境交互 | MCP、Skills、文件系统、终端、浏览器、桌面、仿真环境 | Cherry 已有 MCP/工具/Computer Use/Browser 基础；统一 Capability/Tool 模型与任务接入待补 |
| 05 | Self-Evaluation 自主评估 | 独立测试、Benchmark、真实环境验证任务质量，而非模型自评 | `agentEvaluator.ts`（8 指标，T31/T33）已有最小套件；Benchmark 管理、失败分析、回归报告待补 |
| 06 | Self-Improvement 自我改进 | 依据错误和评估优化提示词、Skills、工具配置、记忆、工作流，逐步到数据/模型 | 仅规划；须等 Evaluator/实验管理/记忆/版本管理具备基础后再开发 OA-015 |

**自我进化闭环**：`Observe → Diagnose → Hypothesize → Experiment → Evaluate → Promote / Reject → Rollback`。  
**硬原则**：Agent 不能自己宣布自己变强；必须有独立评估证据。晋级前除任务成功率外还须检查：是否牺牲其他任务、工具调用次数、Token/成本、新安全问题、是否对测试集过拟合。

---

## 2. 总体架构（七层）

```
L7 User Experience       桌面端 UI、聊天、任务控制台、Agent 管理、记忆浏览、实验报告、权限审批
L6 Intelligence          主 Agent、Planner、Coordinator、Evaluator、Scheduler、Reflection
L5 Self-Improvement      实验管理、错误分析、策略优化、Skill Evolution、Data Optimization、Model Tuning（独立系统层）
L4 Agent Runtime         Agent Loop、任务调度、子 Agent、状态机、事件总线、失败恢复、并行执行
L3 Capabilities          MCP、Skills、工具注册表、Computer Use、浏览器、终端、文件操作、外部服务
L2 Memory & Knowledge    工作记忆、情景记忆、语义记忆、程序记忆、知识图谱、检索与经验沉淀
L1 Infrastructure        模型适配器、SQLite、文件存储、向量检索、权限引擎、日志、配置、备份
```

**关键架构决策**：
1. **Self-Improvement 独立成层**（L5），不被当作 Agent Runtime 的工具；它需要管理实验、评估、版本、回滚与长期性能变化。
2. **五个控制器职责分离**（落在 L5/L6 与现有 Core）：Planner（目标理解与计划调整）、Coordinator（Agent 分配/并行/结果整合）、Evaluator（质量检查与失败定位）、Scheduler（资源与优化方向决策）、Reflection（总结经验、形成记忆、提出改进假设）。Evaluator 与 Scheduler 是重点研究方向。
3. **复用现有底座，不新建第三套 Runtime/DI/存储**：Agent Runtime 与任务状态沿用 `desktop/src/shared/ai/runtime/*`、`desktop/src/main/ai/runtime/*` 与 Core 事件总线/工具派发；模型适配沿用 Cherry Provider 与 `modelPlanner` 接口；记忆落在 SQLite/现有 memory/知识库之上。
4. **模型与运行时解耦**：任何模型通过统一 Model Adapter 接入，不绑定单一厂商。

---

## 3. 自我进化四级体系（L5 核心）

| 级别 | 名称 | 优化对象（不改模型权重→改权重） | 例子 |
|---|---|---|---|
| Level 1 | Harness Evolution | System Prompt、任务分解策略、工具选择与调用顺序、协作流程、失败重试与上下文管理 | 复杂任务常调错工具 → 依据失败记录优化工具选择策略 |
| Level 2 | Skill & Memory Evolution | 成功轨迹提取 Skills、失败轨迹提取避错规则、项目工作流、记忆检索、知识/经验版本管理 | 多次成功 SolidWorks 建模 → 沉淀可复用 Skill |
| Level 3 | Data Evolution | 识别系统性错误、生成针对性训练样本、过滤低质量数据、构建困难样本集、优化数据分布/覆盖 | 机械制图尺寸标注反复出错 → 构建专项数据集 |
| Level 4 | Model Evolution（长期） | LoRA/QLoRA、Adapter、PEFT、模型选择与路由、小模型蒸馏、特定任务微调 | 特定专业任务错误 → 筛选数据训练专用模型并对照实验 |

**实施顺序铁律**：不要一开始做模型微调。先做 Level 1 Harness 与 Level 2 Skill，再接入 Level 3 Data 与 Level 4 Model。很多 Agent 失败来自任务分解、工具选择、上下文、记忆检索、流程与验证缺失，Harness/Skill 优化成本更低。

**Adaptive Scheduler（资源感知调度）**：把 Harness–Data–Model 三元算子扩展为 `Harness – Skill/Data – Model – Evaluator – Scheduler`，按预算/质量/风险决策下一轮优化算子：

- 目标：`a* = argmax_{a∈A} ( E[ΔQ_a] − λ R_a ) / ( C_a + ε )`，其中 `ΔQ_a` 预期质量提升、`R_a` 风险、`C_a` 计算/API/时间成本、`λ` 风险权重、`ε` 防零。
- 硬约束：显存、API 预算、实验时间、安全等级。
- 决策规则：Prompt 不合理→Harness；缺操作经验→Skill；数据覆盖不足→生成数据；持续模型能力缺陷→再微调；收益不抵成本→停止。

---

## 4. 分阶段开发路线（Phase 0–7）

> 时间估算为单人 + AI Agent 辅助的初步工程估算，前提是每阶段验收通过再进入下一阶段；实际以仓库审计与实测调整。阶段映射到现有 handoff 阶段：V1 Phase 0–1 = 已完成审计与统一底座；V2 Phase 0–2 是在其上的继续推进。

### Phase 0 — 项目基线与架构审计（最高优先级，**已完成**）
- 交付：`docs/phase0/01–06`、`docs/ROADMAP.md` V1.0，现场实测基线（2026-12-21）。
- 补充说明：原粘贴文档称“代码基线尚未核实”，该前提已在 Phase 0 审计与 T00–T38 中解决；Phase 0 的状态标记为**完成**（证据见 phase0 与 PROGRESS-v0.2）。
- 验收：能区分仅规划/已有代码/自动化验证/Windows 实测/已发布（已满足）。

### Phase 1 — Reliable Agent Runtime（P0，**进行中**）
- 目标：可靠完成任务，是所有后续能力的基础。
- 模块：Agent Loop、Task Manager（状态机与持久化）、Tool Registry、Event Bus、Permission Engine、Recovery（超时/取消/重试/恢复）、Model Router。
- 统一任务状态：`CREATED → PLANNING → RUNNING → WAITING_APPROVAL → RUNNING → VERIFYING → COMPLETED / FAILED / CANCELLED`（与既有通用 Agent Task 状态机对齐；文件任务工作台作为特化不另建第三套）。
- 已有基础：T29–T34、T36–T38 的统一 Core 契约、AgentTaskStore 崩溃恢复、模型 Planner、取消/恢复、权限闸门、只读子智能体。
- 待补：检查点续跑与压缩后的目标/约束保留、统一 Model Router 入口、旧任务元数据迁移、全链路 trace、真实重复恢复验证。
- 验收场景：桌面启动只读任务→真实调用工具→展示执行状态→处理授权拒绝与取消→重启后保留正确终态（既有 A02/A04 已覆盖文件任务，需扩展到通用 Agent Task）。

### Phase 2 — Memory & Learning Foundation（P1）
- 目标：积累并调用长期经验。
- 四层记忆：Working（当前任务/上下文/临时变量）、Episodic（任务与轨迹）、Semantic（事实/知识/关系/偏好）、Procedural（Skills/流程/策略）。
- 技术：SQLite 结构化记录、向量检索语义召回、文件存储原始轨迹、知识图谱（后置）、Memory Consolidation（归纳去重）、Memory Provenance（来源/置信度/时间/版本）。
- 验收：跨会话正确调用项目经验；区分事实/推断/未确认；错误记忆可修正；原始记录可追溯。先保证准确性/可追溯/检索效果，不先建复杂知识图谱平台。

### Phase 3 — Evaluation & Reflection Engine（核心技术里程碑，P1）
- 目标：让 Agent 判断自己做得好不好，是自我进化的基础。
- 模块：Task Evaluator、Trajectory Evaluator、Failure Analyzer、Benchmark Manager、Experiment Tracker、Regression Tester。
- 指标：`Q = f(S, A, R, C, T)`（成功率、过程正确性、可靠性、成本、时间）；严重安全违规为独立硬门槛，不得被其他高分抵消。
- 已有基础：`agentEvaluator.ts` 8 指标套件；待补：固定 Benchmark 任务集管理、失败原因定位、版本对比、可复现报告。
- 验收：同一组任务可重复执行；准确记录失败原因；比较不同版本表现；生成可复现评估报告。

### Phase 4 — Self-Improvement Engine（核心创新阶段，P0）
- 目标：第一版自主改进（先 Harness + Skill，后 Data + Model）。
- 流程：自动收集失败→分析错误类型/频率→生成优化假设→选择优化算子→创建隔离实验环境→执行修改→跑测试与 Benchmark→新旧版本对比→审批后晋级→保留历史与回滚。
- 验收：系统自动发现反复失败→提出方案→隔离环境验证→判断真实提升→成功修改晋级为新版本。

### Phase 5 — Multi-Agent Orchestration（P1）
- 目标：Supervisor 架构——主 Agent（目标/分解/调度/质量控制）+ Research/Coding/Testing/Memory Agent + 独立 Evaluator。
- 能力：子 Agent 创建销毁、任务委派与并行、共享上下文、Agent 间通信、结果汇总与冲突处理、Token/时间/资源预算、Agent 权限隔离。
- 已有基础：T36 只读并行子智能体最小实现；2026-12-22 已接入产品任务流程（`subagentTaskRuntime`/`agentTaskService` `subagent` 后端/IPC/UI + 主任务验收），真实模型 Harness 闭环验收通过；待补：Coordinator 完整编排、写权限子 Agent 的审批隔离、整体质量高于单 Agent 基线的对照证据。
- 验收：真实复杂任务分配多 Agent 并行完成独立子任务，正确整合、处理失败与冲突，且整体质量高于合理的单 Agent 基线。

### Phase 6 — Adaptive Optimization & Model Evolution（长期研究，P2）
- 目标：资源感知的自主优化能力（Harness–Skill–Data–Model 自适应调度、动态模型路由、失败样本挖掘、自动训练数据生成、LoRA/QLoRA、蒸馏/迁移、成本管理）。
- 验收：相同任务集与预算下，与固定优化策略比较，证明自适应调度在质量/成本/效率上稳定改善。

### Phase 7 — Advanced Environment Interaction（长期扩展，P2）
- 方向：Computer Use、Browser Agent、CAD Agent（SolidWorks/Blender）、Code Environment、Simulation Agent、Robotics Interface；本机优先 Windows 桌面、SolidWorks、Blender。
- 验收：完成具有明确验收条件的复杂真实工作流，而非演示一次工具调用。

---

## 5. OpenAgent Benchmark 与量化指标

### 5.1 六大测试维度
Task Completion · Long-horizon · Memory · Collaboration · Recovery · Self-improvement  
参考方向：Anthropic *Demystifying Evals for AI Agents*、SWE-bench（关注 SWE-bench Pro，避免只看 Verified 分数污染）、AgentBench。

### 5.2 指标表（至少记录）

| 指标 | 定义 |
|---|---|
| Task Success Rate | 任务成功率 |
| Recovery Rate | 失败恢复成功率 |
| Memory Accuracy | 记忆调用准确率 |
| Tool Accuracy | 工具选择与调用正确率 |
| Regression Rate | 改进引入的回归率 |
| Improvement Gain | 相对旧版本质量提升 `G_t = (Q_t − Q_0)/Q_0 × 100%` |
| Cost per Task | 单任务平均成本 |
| Improvement ROI | 单位资源投入带来的有效提升 |

汇报必须同时给出成功率、成本、稳定性与安全违规率，不能只给综合分。

### 5.3 预期验证实验设计（尚未执行）
100 个带明确验收标准的编程与工具使用任务，固定模型/任务集/预算：
- Baseline（固定 Prompt/Skill）、Group A（Harness 优化）、Group B（Harness + Memory + Skill）、Group C（完整自适应优化调度）。
- 流程：跑第一轮收集失败→允许分析并产生改进→独立验证集评估→多轮重复→比较各组性能与成本→消融实验。
- 可作为未来 CCF-B 论文核心实验基础；研究切入点聚焦 **Resource-Aware Self-Improvement for Autonomous Agents**。

---

## 6. 资源与硬件分配（本机 RTX 4070 Laptop 8GB / 32GB RAM + 云端 API）

| 任务 | 环境 |
|---|---|
| 主 Agent 复杂推理、多 Agent 协调 | 云端 |
| 子 Agent、记忆检索、数据清洗、Embedding、小模型推理、LoRA/QLoRA 实验、自动化测试 | 本地为主/混合 |
| 大规模数据生成、高质量评估 | 云端 |
| 大模型训练 | 暂不考虑本地 |

显存容量需在实验前复核；QLoRA 依模型大小、序列长度、batch 调整。首版不追求全部本地化，重点是统一调度与执行架构，使本地/云端只是不同资源提供者。

---

## 7. 安全机制（从架构设计之初加入）

| 权限等级 | 允许操作 | 审批 |
|---|---|---|
| L0 | 分析、提出建议 | 无需 |
| L1 | 隔离环境内修改 Prompt、Skill | 自动 |
| L2 | 晋级正式版本、修改工具配置 | 用户审批 |
| L3 | 修改 Runtime、执行代码、模型训练、系统级变更 | 明确授权 |

必须机制：实验/生产环境隔离；每次修改生成版本快照；独立 Evaluator 验证；不通过自动回滚；限制 API/Token/显存/时间预算；危险工具二次审批；记忆中的外部文本不能自动变成可信指令；禁止 Agent 自行提权或关闭安全检查。

---

## 8. 双主线与产品 UI 方向

- **产品主线** OpenAgent — Autonomous Agent Platform：真实任务执行、体验、工具、记忆、可靠性、多 Agent 协作。
- **研究主线** Self-improving Agent — Adaptive Intelligence：算法、评估体系、实验数据、理论分析与可复现结果。
- 两条线互相促进：产品产生真实数据→暴露短板→研究提出改进→应用到 OpenAgent→产生新一轮实验结果。

**桌面端未来五区（概念，不代表当前已有）**：Workspace（对话与任务入口）、Agents（Agent 团队与协作）、Memory（知识与经验管理）、Evolution（实验与能力进化）、Evaluation Center（Benchmark、性能变化、对比、回归与成本）。Evolution Dashboard 中的“成功率提升”等数字为概念示例，当前尚未取得此类测试成绩。

---

## 9. 首批任务清单（OA-001 … OA-015）

规则：首批不超过 15 个；依赖未完成不得提前开发。每条任务完成后在 `handoff/status/OA-xxx.md` 记录领用范围、命令、退出码、证据、未测范围与回退方式；GitHub Issues 使用相同编号与标题。任务与历史 T 编号对应关系见下表备注。

| ID | Issue | 优先级 | 依赖 | 状态（2026-12-22） | 现有基础/备注 |
|---|---|---|---|---|---|
| OA-001 | 仓库和架构基线审计 | P0 | 无 | 已完成（Phase 0 / T29–T38） | 见 `docs/phase0/*`、`handoff/PROGRESS-v0.2.md`；根/desktop 仓库关系需随当前检出更新 |
| OA-002 | 统一 Agent Runtime 接口 | P0 | OA-001 | 部分完成：`AgentRuntime`、Core 契约、事件桥已建（T29/T31/T32） | 待补统一接口收敛、三套执行路径边界与文档 |
| OA-003 | 任务状态机与持久化 | P0 | OA-002 | 已有代码+自动化验证：`agentTask.ts`、`AgentTaskStore`、`eventSeq`/快照恢复（T31/T32/T37） | 待补完整状态机迁移核对与旧任务元数据迁移 |
| OA-004 | 统一 Tool Registry | P0 | OA-002 | 部分完成：Core Tool Dispatcher/能力注册（T29/T38） | 待补 Cherry/MCP/插件/Skills 的统一发现与参数/风险元数据 |
| OA-005 | 权限审批和取消机制 | P0 | OA-003、OA-004 | 部分完成：权限/风险模型与门禁（T30/T31/T38），取消信号（T33） | 待补统一审批 UI/审计与旧任务契约兼容回归 |
| OA-006 | 事件总线与执行轨迹 | P0 | OA-002 | 部分完成：Core 事件总线与会话/消息/审批事件（T29/T30/T31）；2026-12-22 增量补齐通用 AgentRuntime 全生命周期轨迹映射（traceId=taskId、task.created/started/paused、工具步骤事件、重试 reflected、CANCELLED） | 待补事件持久化与 trace 导出、工具审批事件接入 |
| OA-007 | Agent 失败恢复机制 | P1 | OA-003、OA-006 | 已有代码+自动化验证：中断恢复、检查点持久化、备份（T32/T33/T37） | 待补长任务检查点续跑、压缩后目标/约束保留、真实重复恢复验证 |
| OA-008 | 四层记忆接口 | P1 | OA-003 | 部分完成（2026-12-22 增量）：`shared/ai/runtime/memory.ts` 四层接口 + provenance/版本回滚/consolidation/过期/配额、`main/ai/runtime/fileMemoryStore.ts` 文件持久化、`shared/ai/runtime/memoryRecall.ts` 轨迹→情景记忆与召回 | 待补与现有 workspaceMemory/agentMemory/memory MCP 统一适配、IPC/UI 记忆中心、加密评估 |
| OA-009 | 记忆检索与来源追踪 | P1 | OA-008 | 部分完成（2026-12-22 增量）：`memoryRetrieval.ts` 关键词+语义混合召回（可注入 embedder）、provenance 过滤、命中原因/来源链追踪、删除后不再召回与嵌入缓存失效 | 待补真实 embedding 模型接入、跨项目融合、IPC/UI 记忆中心 |
| OA-010 | Benchmark 基础设施 | P1 | OA-006 | 部分完成（2026-12-22 增量）：套件指纹/校验、可复现报告序列化、版本对比与晋级门槛 | 待补任务集管理（导入/版本化）与对比报告落盘 |
| OA-011 | Task Evaluator | P1 | OA-010 | 部分完成（2026-12-22 增量）：8 指标套件 + Trajectory Evaluator（从持久化任务轨迹独立推导证据）+ `evaluatePersistedTasks` | 待补与期望工具清单对照、IPC/UI 报告持久化 |
| OA-012 | Failure Analyzer | P1 | OA-011 | 部分完成（2026-12-22 增量）：失败类型归类、分层定位（model/prompt/tool/approval/runtime/cancelled/unknown）、跨任务频次聚合与 dominant | 待补结构化错误码信号、skill/memory 层可靠信号 |
| OA-013 | Experiment Tracker | P1 | OA-010 | 部分完成（2026-12-22 增量）：实验全记录（版本/原因/配置/报告/对比/成本/审批/晋级/回滚）、门禁失败禁晋级、版本化 JSON 往返 | 待补 IPC/UI 与文件持久化 |
| OA-014 | Skill Versioning | P1 | OA-008、OA-013 | 部分完成（2026-12-22 增量）：`skillVersioning.ts` 统一注册、SKILL.md 解析与导入、append-only 版本历史、来源/权限与统一风险评估、依赖解析、实验门禁晋级、回滚、procedural 记忆映射 | 待补与 Cherry `SkillService`/Hermes 现有技能路径统一适配、磁盘持久化与 IPC/UI 技能中心 |
| OA-015 | Self-Improvement MVP | P0 核心目标 | OA-011–OA-014 | 部分完成（2026-12-22 增量）：`selfImprovement.ts` Harness + Skill 优化闭环最小实现（Observe/Diagnose→Hypothesize→Experiment→Evaluate→Promote/Reject→Rollback，含实验预算与显式审批） | 2026-12-22 增量：`runtimeEvaluationRunner.ts` 将 EvaluationRunner 接入真实 `AgentRuntime`+`AgentEvaluator`，Node 26.15.1 下 `oa015-acceptance.ts` 8/8 通过（含 typecheck/build 日志）；待补真实模型执行器、持久化与 UI；Data/Model 演化属 Phase 6 |

> 状态列仅记录 2026-12-22 的当前落点，不替代各任务状态页的验收证据；“部分完成/已有代码”不表示验收通过。

---

## 10. 与 V1.0 路线图的对应关系

| V2 阶段 | V1.0（ROADMAP.md）对应 | 说明 |
|---|---|---|
| Phase 0 审计 | V1 Phase 0 | 已完成；交付物即 `docs/phase0/01–06` |
| Phase 1 Reliable Runtime | V1 Phase 1 架构统一 + Phase 2 核心 Agent 能力融合 + Phase 6 部分可靠性 | 合并收敛为统一 Core/Runtime/任务/权限/事件；独立化（V1 Phase 7）作为基础硬约束并行推进，不另立第八阶段 |
| Phase 2 Memory | V1 Phase 4 记忆与 Skills | 扩展为四层记忆 + provenance + 检索 |
| Phase 3 Evaluation | V1 Phase 6 测试/质量门禁的一部分，新增独立里程碑 | 新增 Trajectory Evaluator/Benchmark Manager/Experiment Tracker/Regression Tester |
| Phase 4 Self-Improvement | V1 未单列（新增 L5） | 新增等级 L1–L4 与 Observe→…→Rollback 闭环 |
| Phase 5 Multi-Agent | V1 Phase 5 Computer Use 与多智能体 | 拆出多 Agent 为独立阶段，先 Supervisor/只读并行再写权限与 GUI |
| Phase 6 Adaptive Optimization | V1 Phase 7 外部依赖清理与独立化的长期延伸 | 2026-12-22 新增 `adaptiveScheduler.ts`（四算子选择/目标函数/预算与安全硬约束/Model opt-in），待接 SelfImprovementEngine 自动串联 |
| Phase 7 Advanced Environment | V1 Phase 5 Computer Use/Browser 产品化 + Phase 8 发布打磨的长期扩展 | 覆盖 CAD/Simulation/Robotics 等更广环境 |
| （贯穿）发布合规与独立部署 | V1 Phase 7–8 | 许可证、自包含执行器、安装包与 `INDEPENDENCE.md` 严格检查继续按 V1 执行，V2 不降低要求 |

**历史任务与 OA 编号**：T00–T38 保留为历史任务与 `handoff/status/` 索引；OA-001…OA-015 为 V2 新路线任务编号；同一主题的旧任务状态（如 T31/T32/T33/T36/T37/T38）已在上表备注中给出对应基础，不重开同一工作项。

---

## 11. 每轮执行要求

每轮开发：读取当前进度与实际代码→找出最高优先级的可复现问题→选择一个可独立验收的改动→直接实施→编写/更新测试→实际执行并记录结果→更新路线图与进度记录→说明未验证部分与下一步。禁止为了功能数量同时铺开多个未完成模块；禁止仅凭界面/接口/文档存在宣称功能完成；未经授权不产生真实付费调用、危险操作或修改正式环境。

**文档落点**：状态与验收继续更新 `handoff/PROGRESS-v0.2.md`、`handoff/ACCEPTANCE.md`、`handoff/BACKLOG.md`、`handoff/INDEPENDENCE.md`、`handoff/status/OA-*.md`；本文件作为 V2 总路线图持续修订并保留变更记录。

---

## 12. 文档变更记录

- 2026-12-22：创建 Roadmap V2.0（基于用户提供的《OpenAgent — Self-improving Autonomous Agent System》战略文档拆解）；保留 V1.0 为历史，补充 V1↔V2 映射、OA-001–OA-015 状态落点、Electron 技术栈决策与 Phase 0 审计已完成的事实修正。
