# OpenAgent Phase 0 风险与问题清单

日期：2026-12-21  
来源：Phase 0 现场代码/文档/Git/测试/外部参考审计。按严重度与阶段影响排序；每条给出证据与建议动作。  
状态口径：**Open**＝未解决；**Partial**＝有基础但未满足目标；**Decision**＝需用户/架构决策。

## 高风险（阻断目标/发布/安全）

| ID | 风险/问题 | 严重度 | 状态 | 现场证据 | 建议动作 |
|---|---|---|---|---|---|
| R01 | 独立运行未达成：真实任务仍依赖 WSL 内另装的 Hermes 源码与基准路径（`/opt/openagent/hermes-src`、`hermes-site`、`acp_adapter.entry`），严格独立扫描命中 | 阻断 Phase 7 / 交付标准 16–17 | Open | `src/main/ai/taskWorkbench/wslHermesSandbox.ts`、`wslHermesTransport.ts`；本轮 Git grep 严格扫描命中 2 文件 | Phase 7 前设计并实现随包/内置执行器，或把所需 Agent Runtime 能力沉淀为 OpenAgent 自研 TS 运行时；重跑严格检查与隔离真实闭环 |
| R02 | AGPL-3.0 许可约束与“可闭源/Apache-2.0”预期冲突：`desktop/` 是 Cherry 衍生（AGPL v3），根仓库无 LICENSE | 法务/发布阻断 | Decision | `desktop/LICENSE`、`references/cherry-studio/LICENSE`；`desktop/package.json` 仍为 CherryStudio 元数据 | 在对外发布前明确许可策略：继续 AGPL-3.0 并履行源码/声明义务，或重构底座/获商业许可；建立第三方声明与对应源码交付流程 |
| R03 | 两套插件系统并行（Cherry `PluginManagerService`/`plugin-sdk` 与 OpenAgent `ai/plugins`），manifest、存储、权限、生命周期、UI 均不同 | 架构债务/安全一致性 | Open | `src/main/features/plugins/*`、`packages/plugin-sdk`、`src/main/ai/plugins/*` | Phase 1 做合并/择一决策：统一 `IPlugin` 与 PluginManager，保留现有样例与任务插件桥兼容 |
| R04 | 第三方插件无安全沙箱；`readOnly` 是开发者契约不是安全边界；文档已声明风险由用户承担 | 安全 | Partial | `handoff/RELEASE-v0.1.md` 安全与边界；`pluginRuntime.ts` Worker/CLI/iframe | 对外表述保持诚实；统一插件权限声明与风险等级；评估可隔离执行（进程/权限限制）；禁止把插件工具默认暴露给真实工作区 |
| R05 | PowerShell 7 工具链缺失：项目脚本（独立化/证据复核/启动）均要求 pwsh 7，本机只有 5.1；直接运行失败 | 开发/复验阻断 | Open（环境） | 本轮 `powershell.exe` 版本 5.1.26100.9818；脚本 `#requires -Version 7.0` | 安装 PowerShell 7 或提供 Node 等价检查脚本；在文档明确环境前置；不可假装脚本已跑 |
| R06 | `desktop/` 与根仓库双重跟踪不一致：根仓库以普通 blob 跟踪 16548 个 desktop 文件，desktop 独立仓库 9 个文件显示 untracked 但根仓库已跟踪 | 提交/回退/CI 阻断 | Open | 本轮 `git -C desktop status --porcelain`（9 ??）与 `git ls-files desktop/<file>` 命中 | 明确唯一权威提交入口与同步流程；统一 CI；避免两层 diff 误判；在修复前每次交付同时核对两层 status |
| R07 | `desktop/` 工作树有 60 项未提交（51 modified + 9 untracked），本轮测试针对工作树 | 交付可复现性 | Open | 本轮 `git -C desktop status --porcelain \| wc -l` = 60 | Phase 1 开始前梳理未提交改动，确认归属并形成干净可复现基线（需用户授权提交/暂存策略） |

## 中风险（功能/架构/验收）

| ID | 风险/问题 | 严重度 | 状态 | 现场证据 | 建议动作 |
|---|---|---|---|---|---|
| R08 | 任务工作台状态机/数据模型专用（文件 Markdown 汇总），无法直接承载规划要求的新任务状态集与通用任务；`TaskRuntimeId='hermes'\|'dsh'` 强耦合 | 功能扩展阻断 | Open | `src/shared/ai/taskWorkbench.ts`、`taskWorkbenchService.ts` | Phase 2 抽象通用 Task 模型/状态机与 `IAgentRuntime`，工作台作为其特化；不同时保留/新建第三套任务模型 |
| R09 | 任务模型不止一套：taskWorkbench（文件+审批+提交）与 Cherry `AgentTaskService`/`AgentTaskRunService`（调度任务）并存 | 数据/产品一致性 | Partial | `src/main/data/services/AgentTaskService.ts`、`taskWorkbench/*` | Phase 1/2 统一 Task Manager 视图与存储边界，明确调度任务 vs 交互任务的模型关系 |
| R10 | Memory 三处并存且语义不同（知识图谱 MCP、agent 日志记忆、项目加密模板记忆）；无分层/召回/冲突处理/自动沉淀 | Phase 4 核心缺口 | Partial | `mcp/servers/memory.ts`、`agentMemory.ts`、`workspaceMemory.ts` | 建立统一 Memory Engine 与 `IMemoryStore`，吸收现有后端；补自动写入护栏、去重、冲突、管理 UI |
| R11 | Skills 双体系（Cherry SkillService/市场与 Hermes SKILL.md/optional-skills）；无统一权限体系 | Phase 4 核心缺口 | Partial | `src/main/ai/skills/*`、`references/hermes-agent/skills` | 统一 `ISkill`、格式兼容、版本/来源/权限；选择性迁移 MIT Skill 内容并留声明 |
| R12 | Computer Use / Browser 虽已有基础代码，但未接入任务/Agent Runtime；风险等级与高危禁票清单未定；GUI 操作无法逐字节校验 | 安全/Phase 5 | Partial/Decision | `ComputerUseService`、`ComputerUseApproval`、`@cherrystudio/computer-use`、`DESIGN.md`、`DECISIONS.md` 未决事项 | Phase 5 前评审接管/共存模式、高危禁票、任务级授权与操作日志/截图证据；先复用而非再造 |
| R13 | 无统一 Agent Runtime 组件拆分：缺 Planner/Reflector/Retry Controller/通用 Checkpoint/Evaluator；`taskWorkbenchService.ts` 已 1007 行 | Phase 2 | Open | `docs/phase0/02-architecture-analysis.md`、文件行数 | 按 B01–B10 拆分独立组件；不得把 Agent Loop 写成单体函数 |
| R14 | 无 Agent Evaluator / 固定任务集回归，无法量化任务成功率、工具准确率、规划质量、恢复率、记忆准确率、成本、延迟、安全 | 规划第十一章硬要求 | Open | 全仓库检索无评估模块 | 建立最小 Evaluator：固定任务集 + 指标 + 每次 Agent Runtime 改动回归；复用 `m1`/`reportValidator` 与证据格式 |
| R15 | 统一事件总线缺失：MCP `InMemoryEventBus`、`internalEventRegistry`、IPC 事件与任务事件存储分散；无统一优先级/过滤/持久化/trace | Phase 1/3.5 | Partial | `src/main/ai/mcp/extensions/events`、`internalEventRegistry.ts`、`TaskEventStore` | 建立 `IEventBus`（可基于现有总线扩展），统一核心事件目录与链路追踪 |
| R16 | 统一能力注册中心缺失：Models/Tools/MCP/Skills/Plugins/Subagents/Workflows/Memory Providers/Computer Use Providers 各自注册 | Phase 1/扩展生态 | Open | 各模块分散；无 `CapabilityRegistry` | 建立能力目录与发现接口；新能力不改核心执行逻辑 |
| R17 | 统一 Tool API/Dispatcher 缺失；工具来源多（内置/MCP/插件/Skills/本地/HTTP/Browser/Computer Use），风险/超时/日志/权限不一致 | 安全/Phase 1–2 | Partial | `ai/tools/*`、`toolApproval/*`、`taskPluginBridge.ts` | 定义 `ITool` 元数据与统一 Dispatcher；与 toolApproval/commitGate 对接 |
| R18 | 长期/并发可靠性证据不足：多小时压力、备份还原、升级故障、完整权限审计未做；插件桥只有分钟级压测；主题性能只采 JS 堆与 60 帧 | Phase 6 验收 | Partial | `handoff/PROGRESS-v0.2.md`、`T15-T21-performance.json` | 设计长时/并发/故障注入矩阵；补备份、升级、崩溃恢复真实场景 |
| R19 | 完整视觉/品牌/无障碍/性能验收未完成：T19/T20 记录缺完整 wordmark、线性图标、token/组件记录、多主题/窄窗/light-dark 走查 | Phase 3/8 | Partial | `handoff/status/T19-T20.md`、`T21.md` | 按 T19–T21 补走查与截图证据；避免把已有样式当完整验收 |
| R20 | 真实环境测试未纳入本轮自动化门禁：无根仓库 CI workflow（仅 `desktop/.github/workflows` 上游）；真实 E2E/WSL/网关靠手动；全量测试成本高 | 质量门禁 | Open | 本轮目录检查：根无 `.github`；`desktop/.github/workflows/ci.yml` 存在 | 建立根级/产品级质量门禁（至少变更聚焦测试+typecheck+lint+build；核心架构增回归测试）；标注真实测试为条件门禁 |
| R21 | 参考项目版本漂移与部署版本未核对：Cherry/Hermes gitlink 与 README 首验值不一致；WSL 部署 Hermes 版本未知 | 迁移/验收准确性 | Open | 本轮 `git ls-files -s references`、`git -C references/* rev-parse HEAD`；`INDEPENDENCE.md` 旧值也不同 | 迁移前固定并记录实际 commit；核对 WSL 运行版本与依赖（MCP SDK、Python）；设计可复现升级流程 |
| R22 | 测试/证据口径易混淆：回放替身、模拟单测、真实 WSL/网关混在文档中；历史结果可能被误读为当前通过 | 验收可信度 | Open | `handoff/ACCEPTANCE.md` 口径说明；`m1/results.json` 27 条非成功率 | 持续区分“回放/模拟/真实/未执行/受阻”；最终报告只引用本轮可复现证据 |
| R23 | Windows 隔离边界：当前仅 WSL+bwrap 方案部分验证，方案 A（低权限 Windows 用户+ACL+Job Object）未落地；“Windows 仅用于隔离测试目录”限制持续 | 真实工作区可用性 | Partial/Decision | `handoff/ACCEPTANCE.md` A03、`AGENTS.md` 风险说明 | 明确首版是否坚持 WSL，或投入方案 A 验证；在完成前不开放任意真实工作区写入 |
| R24 | 高危操作确认清单未定：文件删除、外部发布、支付、Git 推送、批量修改的审批策略与禁票清单未逐一落代码 | 安全 | Decision | `handoff/DECISIONS.md` 第 6 节未决事项；规划 E 模块要求 | Phase 5 前拍板清单并接入统一风险/审批模型；禁止模型自行绕过 |

## 低风险/维护项

| ID | 风险/问题 | 严重度 | 状态 | 现场证据 | 建议动作 |
|---|---|---|---|---|---|
| R25 | `desktop/package.json` 名称/版本/描述仍是 `CherryStudio 2.2.9`；根仓库无 LICENSE/package.json；`AGENTS.md` 提到 `registry.ts` 路径与当前 `runtime/registry.ts` 一致但文档有少量旧路径引用 | 低 | Open | `desktop/package.json`、根目录列表、`AGENTS.md` | Phase 8 产品元数据/打包配置统一（不立即改名避免破坏上游测试） |
| R26 | `references/` 中的 `desktop/` 基线 `cf5e95e7` 与当前 references Cherry `<3fdcd6dc>` 不同；参考仓库有未跟踪/警告风险（禁止修改） | 低 | Open（只读对照） | 本轮 git commit 对比 | 迁移时基于 `desktop/` 实际代码，不盲目追上游 HEAD；记录 diff |
| R27 | 文档体系分散且有多份历史/重叠文档（README、handoff 多文件、FRONTEND 两篇）；新会话需读多文件才知全貌 | 低-中 | Open | `handoff/` 文件列表 | 本轮新增 `docs/ROADMAP.md` 与 `docs/phase0/*`；后续维护以最新实测为准，历史文档保留作记录；暂不擅自合并/删除 |
| R28 | `m1/` 的测试策略（Hermes 精确批准一次、DSH 直接写）仅适用于合成目录；容易被误用 | 低（文档已警示） | Open | `AGENTS.md`、`m1/README.md` | 持续强调仅合成数据；禁止扩展为真实工作区策略 |
| R29 | 本地模型/网关/外部账号强依赖本机路径与授权（WorkBuddy 127.0.0.1:8787、Qwen 权重路径），换机器不可复现 | 低-中（可复现性） | Open | `AGENTS.md`、`handoff/RELEASE-v0.1.md` | 测试脚本参数化；脱敏证据；文档记录前置条件；不把本机绝对路径硬编码进产品代码 |
| R30 | `diagnostics/` 目录为空；根 `scripts` 只有 PowerShell 且无 Node 等价检查；`m1/results.json` 被忽略但历史文档引用 | 低 | Open | 本轮 `ls diagnostics` 为空；`scripts/` 列表 | 补跨平台诊断/基线脚本或明确依赖pwsh7；历史引用不当作本轮证据 |

## 需用户/架构决策的事项（Phase 0 不擅自决定）

1. **许可证路线**：继续 AGPL-3.0 开源，还是调整底座/取得商业许可后 Apache-2.0？（影响所有复用与发布）
2. **权威仓库与提交流程**：根仓库与 `desktop/` 嵌套仓库如何统一？是否保留双层跟踪？是否在本轮之后提交当前未提交改动？
3. **独立化执行器路线**：随包内置 Hermes 执行器（Python/WSL）还是把 Agent Runtime 用 TypeScript 重写沉淀到 OpenAgent？（影响 Phase 2/7 工作量和架构）
4. **插件合并方向**：保留 Cherry `plugin-sdk` 并迁移 OpenAgent 自研能力，还是以自研插件协议为主、兼容上游？（影响 Phase 1）
5. **GUI 接管模式与高危禁票清单**：接管 vs 共存；保密/支付/删除/格式化/关闭安全软件等禁票规则（DECISIONS 未决项）
6. **首版真实工作区范围**：是否继续只支持 WSL+bwrap 隔离的测试/选定目录，还是先完成 Windows 方案 A（低权限用户 ACL + Job Object）
7. **Memory 存储后端选型**：统一使用 SQLite（可加向量扩展）还是文件+SQLite 混合；是否引入外部 embedding 模型/本地模型
8. **文档体系**：是否要在根目录建立 `PROJECT_STATUS.md`/`ROADMAP.md`/`CHANGELOG.md`/`ARCHITECTURE.md`/`TEST_REPORT.md` 五件套，还是继续以 `handoff/` + `docs/` 为主并让五件套作为索引？（本轮未擅自创建平行体系）
9. **是否允许修改/提交 `desktop/` 未提交工作树**：当前 60 项改动归属与提交策略需确认后再进入 Phase 1 实现。
10. **是否批准运行真实外部网关/本地 Qwen 真实闭环测试**：后续 Phase 验收涉及外部请求时必须逐次确认与使用合成数据。

## 风险处置优先级（供下一轮）

1. 先解决 R05（工具链）、R06/R07（仓库一致性/未提交基线）、R01/R02 的决策确认——否则 Phase 1 实施会被环境或法务/架构分歧阻塞。
2. 随后 Phase 1 优先处理 R03/R15/R16/R17（插件/事件/能力/工具统一），同步设计 R08/R09（通用任务模型），避免在旧模型上继续堆功能。
3. Phase 2 再补 R13/R14（Agent Runtime 组件化 + Evaluator），并把 R12/R24（Computer Use/高风险操作）作为独立评审门。
4. Phase 6/7 处理 R18/R23/R01（可靠性、Windows 隔离、独立化），Phase 8 处理 R19/R20/R25（视觉/CI/发布合规）。
