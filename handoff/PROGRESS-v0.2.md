# OpenAgent 开发与验收记录

2026-12-21 · 对应《制定开发规划》Phase 0–8 · 桌面分支 `feature/task-workbench`，基线 `821e9ccb23`，包含工作树增量。当前仅限隔离测试目录。本文记录 v0.1 后续开发，不改变历史版本结论。

## 现在能做什么

- 从工作台扫描 Markdown 后打开「本地项目记忆」。默认关闭，启用后手动保存、搜索、编辑、复制、回滚、删除。关闭时停止新增和检索，保留加密文件。主进程按规范路径的 SHA-256 分区，使用 Electron safeStorage，凭据样例、重复、过期版本和超额写入会被拒绝。每项目 32 条，每条 512 字符、5 个版本。敏感词过滤可能漏检，不要保存密钥。
- 可另行开启成功任务模板。真实 Hermes 验证完成后，按语言保存通用 Markdown 待办规则，未获批准、失败、取消、恢复时缺上下文均不生成。模板不保存文件内容或原始提示，可停用或编辑，选择插入时保留草稿，需主动发送。手写笔记不会自动送给模型。
- 对历史中的中断任务选择「核对原输入文件」。主进程核对原目录、最后事件与输入摘要，不引入新增文件。文件缺失禁止确认，选择后再变更则在建会前失败。确认仅恢复选择，须重新填写并发送，旧任务保留，写入重新审批。已出现提交意图时按磁盘对账，不通过此入口重试。
- 提交临时文件独占打开后记录随机后缀和文件身份。恢复时仅在未提交、目录一致、单链接普通文件、身份和内容摘要全部匹配时清理。文件被替换或部分写入则保留并提示人工检查。清理仅针对已结束任务在宿主管理目录下的暂存副本。极短的打开到登记间隙、旧记录或存储损坏可能没有身份凭据，禁止按通配符删除。
- 工作台支持主动请求已开放的只读 MCP 插件。每次列举及调用均核对会话初始授权和实时允许列表。主机监听队列 32，最多 8 个待处理请求，关闭时停止接收。插件依然是受信任的本机代码。开发者模式默认关闭。
- 新应用图标已生成 Windows ICO、PNG 与 ICNS，主窗口和子窗口在 Windows 与 Linux 使用新图标。窄窗审批卡会定位到写入目标，防止固定操作栏挡住路径。应用内其他品牌、托盘和安装包待核查。

## 规划对应关系

| 阶段 | 现场依据与进度 | 尚缺的验收 |
|---|---|---|
| 0 审计 | [复用和依赖审计](INDEPENDENCE.md)、本表、[验收表](ACCEPTANCE.md) 与现场复跑 | 上游版本差异见审计，未运行全部 Cherry Studio CI |
| 1 统一架构 | 沿用现有生命周期容器、IpcApi、ACP、插件运行时与 TaskEventStore，记忆和恢复使用新增类型化 IPC | 跨功能能力目录及统一追踪尚不完整 |
| 2 执行闭环 | Hermes 文件任务具备工具、一次纠正、独立验证、审批和重启对账 | 通用规划、评估、可暂停的长任务与上下文压缩 |
| 3 桌面交互 | 工作台历史、审批差异、收起历史和审阅、明暗主题、长路径和 82 行报告实测 | 全局中英文一致性、超长聊天和多显示器走查 |
| 4 记忆和技能 | T23/T24 本地记忆和通用待办模板可用 | 自动摘要、标签、授权语义召回、跨任务技能归纳及完整技能权限体系 |
| 5 自动化和协作 | 文件审批隔离保持，任务插件可撤销 | T26 并发任务队列、子任务隔离与汇总，T27 接管、浏览器及桌面控制均未交付 |
| 6 可靠性 | A06/A07、插件桥并发、恢复和主题短采样 | 多小时负载、备份还原、升级故障和完整权限审计 |
| 7 独立化 | 干净源码副本无需 references 即可安装、构建、回放。真实任务使用另装 WSL Hermes | 自包含执行器分发和干净机器实测。严格检查仍退出 2 |
| 8 发布打磨 | T28 应用图标和发布检查清单 | 品牌、签名、安装升级卸载、许可证材料与正式发布评审 |

## 实验记录

在项目根目录使用 PowerShell 7。桌面命令先执行 `. ./env-m0.ps1`。所有测试目录均为合成数据。下列数字按套件单独报告，存在重叠，不能相加当作独立覆盖数。

| 复验 | 实测与证据 |
|---|---|
| 依赖与构建 | 冻结锁文件离线安装、全量 pnpm run build 通过。中断输入复核增量后重新执行 electron-vite build、三组类型检查。日志位于 .m0/release-build.log、retry-build.log、latest-*.log |
| 主进程、渲染、共享与 WSL | 设 RUN_WSL_SANDBOX_TESTS=1，聚焦 21 个文件 398 项通过，另两个真实套件的 6 项单独执行。已覆盖重启清理、变更、撤销、冲突与重复提交 |
| 真实 WSL + Hermes | WorkBuddy 网关 deepseek-v4.1-flash 的 wslHermesTransport.manual 4 项通过，含执行器探测、孤儿进程、真实 JS 插件和文件任务。taskWorkbench.process.manual 2 项通过，三处停止及执行器强杀见 [进程记录](evidence/T15-A06-process.json) |
| 真实工作台 | 三轮拒绝、批准、再批准，检查模板不会提前出现、停用、插入与去重。真实 WSL 模型经 Windows 网关仅收合成资料。另两轮安装只读标记工具、调用、停用、再次请求，插件日志仍只有一次调用。见 [模板](evidence/T24-workbuddy-template.png)、[第三轮](evidence/T24-workbuddy-third-succeeded.png)、[插件停用](evidence/T17-gui-revoked.png) |
| 插件桥压力 | 6 并发 × 1000 轮，另一路故意阻塞。13 项通过，用时 115.49s。主机 Python 桥和合成回显，非多小时 WSL 实测，日志 .m0/bridge-soak2.log |
| 真实进程 + 合成执行器 | 9 项 Electron 场景通过（2.9 分钟），含暂存读取、提交意图后、临时文件写完、替换前、替换后实际 abort 和外部编辑。复核 [中断输入](evidence/T25-review.png)、[临时文件恢复](evidence/T15-A07-temp_written-recovery.png)、[手动检查](evidence/T15-A07-manual-check.png)。另有真实 Hermes [重启重批](evidence/T25-wb-restart-reapproval.png) 1 项通过（45.9 秒） |
| 界面 | [窄窗](evidence/T15-T20-narrow-light.png)、[五主题性能数据](evidence/T15-T21-performance.json)。每主题 60 个动画帧间隔，阈值 30 fps 和 P95 小于 100 ms。记录 JS 堆而非总内存，无法据此证明长期无泄漏 |

回归故障证据包括旧构建留下 .report 临时文件、两项重启测试残留暂存目录、窄窗命中测试被操作栏遮挡、旧桥停用后仍列出工具、慢调用阻塞其他请求。复算脚本使用篡改副本把停止后写入改为 true 时退出 1。机器日志和原始运行时仅保留在 .m0，不发布。

## 核心复测命令

~~~powershell
pwsh -NoProfile -File ./scripts/Test-WorkbenchEvidence.ps1
pwsh -NoProfile -File ./scripts/Test-Independence.ps1
. ./env-m0.ps1
pnpm run build
$env:RUN_TASK_COMMIT_CRASH_E2E='1'
$env:RUN_TASK_VISUAL_E2E='1'
pnpm exec playwright test taskWorkbench.commitCrash taskWorkbench.visual plugins.test.ts taskWorkbench.test.ts --reporter=list
~~~

外部请求需本次授权，仅发合成输入。另开 PowerShell 7 会话，先按 [T15](status/T15.md) 配置网关和模型。设置 RUN_WSL_HERMES_E2E=1 与 WSL_E2E_THREE_ROUNDS=1 运行 taskWorkbench.real.test.ts。专项撤销将 WSL_E2E_THREE_ROUNDS 设为 0 并设置 WSL_E2E_REVOKE_PLUGIN=1。真实重启使用 RUN_WSL_HERMES_RESTART_E2E=1 和 taskWorkbench.restart.real.test.ts。用不同 WSL_E2E_EVIDENCE_PREFIX 区分证据。

## 下一步与回退

1. 在保持 Hermes 主执行路径下确定随包分发方式、锁定 Python 与 MCP 依赖、核对上游声明。在无预置 /opt/openagent 的隔离机器上重跑真实文件矩阵。禁止以回放替代此验收。
2. T25 后续保留经确认的任务目标、限制、证据和工具副作用，压缩后连续重启两次，验证未复用审批和未重复写入。T26 再按任务分配独立租约、取消范围与资源上限，两个只读子任务中一个超时时不写半成品。
3. T27 先评审接管和高风险操作，在本地测试页验证停止和外发单次审批。T28 核对 electron-builder.yml 的 appId、productName、协议、可执行文件、更新地址、签名与安装包资源，准备 AGPL 对应源码和第三方声明，再测全新安装、升级、卸载。
4. 回退时关闭模板开关和项目记忆，停用插件或关闭开发者模式。CS_TASK_WORKBENCH=0 保留只读历史。保留原数据和提交记录，勿在旧版本自动重放未确认写入。此次没有提交、推送或发布。

## Phase 0 全面审计（2026-12-21 本轮新增）

按《OpenAgent 独立化与能力融合开发规划》完成 Phase 0 现场审计，交付物位于 [docs/phase0/](../docs/phase0/01-project-audit.md)（现状审计、架构分析、外部项目复用评估、功能差距、测试基线、风险清单），长期总路线图位于 [docs/ROADMAP.md](../docs/ROADMAP.md)。本轮在当前工作树实跑：主进程聚焦 142 passed / 11 skipped（11 files，含 taskWorkbench、plugins、taskAcpBridge）、渲染层 67 passed（6 files）、共享 9 passed、lint 0/0、三组 typecheck 退出 0、electron-vite build 成功；严格独立扫描仍命中 `wslHermesSandbox.ts`/`wslHermesTransport.ts`。未运行全量单测、真实 Electron/WSL/网关与 PowerShell 7 脚本（当前只有 pwsh 5.1）。审计确认 Cherry 基线已含 Computer Use、Browser、MCP、知识库、部分 Memory/Skills 与 DI/事件基础，后续优先统一接口与收编，禁止重复造轮子。未提交、推送或发布。


## Phase 1 架构统一首个闭环（2026-12-21 T29）

新增 [T29 状态页](status/T29.md)：实现 OpenAgent Core 统一契约（事件总线/能力注册中心/工具调度器，共享层 + 主进程单例）、任务工作台事件桥接、插件生命周期与能力同步、Cherry 能力聚合（Providers/Models、MCP、Skills、Computer Use/Browser 偏好门控）、以及只读 IPC（openagent_core.info/refresh/events）。实跑：Core 共享 5 passed、主进程聚焦 149 passed / 11 skipped（18 files，含 core/taskWorkbench/plugins/ACP 桥/IPC）、渲染 67 passed、共享 14 passed、全量 lint 0/0、三组 typecheck 0、electron-vite build 成功。未执行真实 Electron/WSL/网关；未合并插件双轨（Cherry plugin-sdk 与自研 ai/plugins），列为 Phase 1 下一决策。未提交、推送或发布。


## Phase 1 插件双轨统一门面与事件扩展（2026-12-21 T30）

新增 [T30 状态页](status/T30.md)：统一插件描述符与门面 `UnifiedPluginManager`（Cherry PluginManagerService + OpenAgentPluginRuntime 合并视图、能力投影、开关路由、`openagent_plugins.unified/unified_set_enabled` IPC），Cherry 插件生命周期接入 Core 事件；Core 事件扩展到 `conversation.created`、`message.received`、`tool.approval.requested/resolved`（数据层用 Emitter 桥接以遵守 import-boundary）。实跑：UnifiedPluginManager 6 passed、双族桥接 1 passed、统一 IPC 1 passed、Core 事件桥接 5 passed、sessionEvents 1 passed、approval coreEvents 1 passed、Cherry PluginManagerService 49 passed、会话/消息 252 passed；聚焦主进程 22 files passed / 3 skipped（227 passed / 11 skipped）、渲染 67 passed、共享 590 passed、全量 lint 0/0、三组 typecheck 0、electron-vite build 成功。已知非本轮引入失败：Windows 符号链接 EPERM 导致 sandboxPolicy/sandboxAdapters/userDataSqliteGuard 7 tests 失败（既有边界）。未提交、推送或发布。


## Phase 1 收尾与 Phase 2 最小闭环（2026-12-21 T31）

新增 [T31 状态页](status/T31.md)：统一插件安装/卸载入口与 IPC（`openagent_plugins.unified_install/unified_uninstall`）、独立统一权限/风险模型 `permissionRiskModel.ts` 与 `permissionGuard.ts`、MCP 与 Computer Use 工具事件接入 Core 事件总线、通用 Agent Task 状态机、可注入 `AgentRuntime`（Planner/Executor/Reflector/Retry）、Core 事件桥和 `AgentEvaluator` 固定套件。实跑：风险模型 5、权限门禁 3、风险集成 1、MCP/CU 事件 1、UnifiedPluginManager 8、Agent Task 4、Agent Runtime 5、Core Agent 桥 1、Evaluator 共享 3 + Runtime 1 全部通过；聚焦主进程 27 files passed / 3 skipped（231 passed / 11 skipped）、共享 26 passed、全量 lint 0/0、三组 typecheck 0、electron-vite build 成功。注意：本轮误覆盖过的 `src/shared/ai/permissionRisk.ts` 已从 Git 恢复，新模型在独立 `permissionRiskModel.ts`。既有 Windows 符号链接 EPERM 7 项失败未变。未提交、推送或发布。


## Phase 2 真实可验证执行与任务持久化（2026-12-21 T32）

新增 [T32 状态页](status/T32.md)：`AgentTaskStore`（task.json 原子快照 + events.jsonl + `recoverInterrupted()` 将中断非终态任务标记 PAUSED）、`AgentRuntime` 可选 store 与 `run(goal, existing)` 恢复、`localToolRuntime.ts`（显式步骤 Planner + Core Tool Dispatcher Executor）、`hermesRuntimeAdapter.ts`（复用 TaskAcpBridge 的可选 Hermes ACP Planner/Executor）。实跑：agentRuntimePersistence 6 passed、hermesRuntimeAdapter 2 passed、runtime 聚焦 5 files/14 passed、共享 runtime/risk 3 files/12 passed、全量 lint 0/0、三组 typecheck 0、electron-vite build 成功。既有 Windows 符号链接 EPERM/路径分隔符失败未变（connections.test.ts 2 项等）。未执行真实 WSL/网关 Hermes 闭环；未提交、推送或发布。


## Phase 2 后续：恢复 IPC/UI、真实 WSL Hermes 闭环与 Windows 测试修复（2026-12-21 T33）

新增 [T33 状态页](status/T33.md)：`agent_task.list/get/resume` IPC 与 `DesktopAgentTaskService`（`<userdata>/AgentRuntime/tasks` 持久化、首次访问 `recoverInterrupted()`、终态拒绝恢复、默认本地 Core 工具执行器、`useHermes: true` 经 Task Workbench 的 `TaskAcpBridge` 执行）；`AgentTaskRecoveryPanel` 挂载到 `TaskWorkspace`（列表/详情/恢复按钮/使用 Hermes 开关）；`hermesRuntimeAdapter` 增加 `stageHermesInputs` 与通用任务提示词；新增 gated 手工验收测试 `agentRuntimeHermes.manual.test.ts`。Windows 测试：修复 `userDataSqliteGuard.ts`（保留原始单词处理反斜杠路径）、`connections.test.ts` 的 `terminal-path` 在 EPERM 时回退 `copyFile`、`localAgent.mjs` 用 `join(cwd,'plan.md')`、`sandboxPolicy` 平台感知路径 API，并隔离 2 项 symlink 测试。实跑：userDataSqliteGuard+connections 349 passed/3 skipped；sandboxPolicy+sandboxAdapters 14 passed/2 skipped；agentTask IPC 5 passed；恢复面板+轮询 3 passed；runtime 回归 4 files/18 passed；主进程聚焦 44 files passed/4 skipped（1166 passed/17 skipped）；共享 5 files/26 passed；全量 lint 0/0；三组 typecheck 0；electron-vite build 成功。真实环境：WSL bwrap 隔离探针 1 passed（10 项检查）；真实 AgentRuntime↔WSL Hermes 闭环（WorkBuddy 网关 deepseek-v4.1-flash，合成输入）1 passed / 18.97s；本地 Qwen 未运行。未执行真实 Electron 窗口走查；未提交、推送或发布。

**2026-12-21 Phase 2 Step 2（续 T33）**：新增 `modelPlanner.ts`（OpenAI-compatible Planner/Reflector/Executor：429/5xx 退避重试、尊重 Retry-After、错误只暴露 HTTP 状态码、取消信号），`agent_task.start` IPC + `DesktopAgentTaskService.start`（local/model/hermes 三后端），`AgentTaskRecoveryPanel` 新任务编辑区；`AgentRuntime` 增加取消信号与 reflector 抛错隔离。新增/扩充测试：modelPlanner 8、agentRuntime 8、agentTask 8、recoveryPanel 3 全部通过；本地假网关 model 后端真 HTTP 闭环 1 passed；WorkBuddy 网关 429 配额下干净失败（非代码缺陷）。主进程聚焦 45 files/1181 passed、renderer 4、shared 26、lint 0/0、三组 typecheck 0、build 成功。详见 [T33](status/T33.md)。

**2026-12-21 Phase 6 前置**：Agent Evaluator 指标从 4 项扩展到 8 项（新增 Tool Accuracy、Planning Quality、Memory Accuracy、Execution Cost、Safety Violations，安全违规强制判负），向后兼容；`agentEvaluator.test.ts` 5 passed。typecheck/lint/build 均通过。详见 [T33](status/T33.md)。

## T34 · 2026-12-21

[恢复、取消与迁移演练](status/T34.md)补充 T33 的真实桌面验证。通用任务持久化后端、模型和网关摘要，按步骤检查点恢复并要求确认未知结果。176 项定向测试和 4 项 Electron 用例通过，含本机模拟网关真实进程重启。已有外部网关验收仅覆盖此前明确记录的流程。独立部署严格检查仍返回 2，后续见[独立化审计](INDEPENDENCE.md)。

## Phase 6 自适应调度器 · 2026-12-22

[evidence/OA-015-phase6-adaptive-scheduler.md](evidence/OA-015-phase6-adaptive-scheduler.md)：新增 `shared/ai/runtime/adaptiveScheduler.ts`（Harness/Skill/Data/Model 四算子选择、目标函数 `(E[ΔQ]−λR)/(C+ε)`、API/时间/显存/安全硬约束、Model 显式 opt-in、无可行算子返回 stop）；`adaptiveScheduler.test.ts` 14 passed。修复 `renderer/utils/naming.ts` 的 `getProviderDisplayName` 语言参数与 `AgentTaskModelFields.tsx` useMemo 依赖，全量 oxlint 恢复 0 errors / 0 warnings。Node 26.15.1 实跑：shared 12 files/108 passed；oxlint 全量 0/0；node/web/e2e typecheck 0；electron-vite build 成功（17.05s）。未跑真实 Electron E2E；调度器未接 IPC/UI 与 SelfImprovementEngine 的自动串联。未提交、推送或发布。

## Phase 5 子智能体接入 + 真实模型 Harness 闭环 · 2026-12-22

[evidence/OA-015-phase5-subagent-model.md](evidence/OA-015-phase5-subagent-model.md)：新增 `main/ai/runtime/subagentTaskRuntime.ts` 与 `modelHarnessRunner.ts`。子智能体接入产品任务流程：`agentTaskService` 支持 `subagent` 后端（只读并行子任务 + 主任务验收，失败/超时子任务使主任务 FAILED 不局部验收）、IPC schema 与 `AgentTaskRecoveryPanel`（backend 选项+子任务条目输入，18 个 locale 新增键并通过 i18n-check）。真实模型 Harness 闭环：`createModelHarnessRunner` 接真实 `AgentRuntime`+`modelPlanner` 与授权 WorkBuddy 网关（`deepseek-v4.1-flash`，合成提示），`modelHarness.manual.test.ts` gated 验收 **1 passed (16.75s)**；假 transport 单测 2 passed。实跑：subagentTask 4 passed、panel 11 passed、main 6 files/47 passed、shared 11 files/94 passed；oxlint 0 errors/1 既有 warning；node/web/e2e typecheck 0 errors；electron-vite build 成功(20.54s)；i18n-check 通过(160334 条)。未跑真实 Electron 窗口 E2E。未提交、推送或发布。

## OA-015 Runner 接通 · 2026-12-22

[OA-015](status/OA-015.md) 增量：[evidence/OA-015-node26-acceptance.md](evidence/OA-015-node26-acceptance.md)：新增 `main/ai/runtime/runtimeEvaluationRunner.ts`，将 `EvaluationRunner<HarnessCandidate>` 接入真实 `AgentRuntime` + `AgentEvaluator`（retryPolicy→maxAttempts、taskDecomposition→步骤数、toolSelection→toolName）；`evaluateCandidate` 支持 `baselineCandidate` 与 `gate` 透传；修复 `skillVersioning.rollback` 类型与未使用 `now`。Node v26.15.1（`.m0/node-v26.15.1-win-x64`）下实跑：`oa015-acceptance.ts` 8/8 通过（0.5→0.75 成功率提升、promote/rollback、skill gate/rollback）；oxlint 全量 0 errors / 1 既有 warning；typecheck node/web/e2e 均 exit 0；electron-vite build 成功（21.40s）；shared 11 files/94 passed、main 13 files/75 passed。日志 `.m0/logs/`（不提交）。未跑真实 Electron/WSL；默认 executor 为确定性模拟，未接真实模型。未提交、推送或发布。

## OA-015 增量 · 2026-12-22

[OA-015](status/OA-015.md)：新增 Self-Improvement MVP（`shared/ai/runtime/selfImprovement.ts`）——Harness + Skill 优化闭环最小实现：Observe/Diagnose（复用 `analyzeFailures`）→ Hypothesize（dominant 失败类型→Harness/Skill 假设）→ Experiment/Evaluate（注入 `EvaluationRunner`，`ExperimentTracker` 记录 + OA-010 门禁）→ Promote/Reject（显式批准才应用，Skill 经 `SkillRegistry.promoteWithExperiment`）→ Rollback（技能回滚到基线/调用 rollback 钩子）；含实验预算与统计。实跑：`selfImprovement.test.ts` 9 passed；shared runtime+core 11 files / 94 passed；改动文件 oxlint 0/0、oxfmt 已格式化。未跑真实 Electron/WSL、全量 lint/typecheck 与 build。未提交、推送或发布。

## OA-014 增量 · 2026-12-22

[OA-014](status/OA-014.md)：新增技能版本化（`shared/ai/runtime/skillVersioning.ts`）——SKILL.md 解析、统一注册与 append-only 版本历史、来源/权限元数据与统一风险评估（禁用权限类别拒绝）、依赖解析、实验门禁晋级（仅 evaluated/promoted 可更新）、回滚（追加新版本）、Hermes 导入默认只读、procedural 记忆映射、版本化状态导出/加载。实跑：`skillVersioning.test.ts` 15 passed；shared runtime+core 10 files / 85 passed；改动文件 oxlint 0/0、oxfmt 已格式化。未跑真实 Electron/WSL、全量 lint/typecheck 与 build。未提交、推送或发布。

## OA-009 增量 · 2026-12-22

[OA-009](status/OA-009.md)：新增混合记忆检索与来源追踪（`shared/ai/runtime/memoryRetrieval.ts`）——关键词 + 语义（可注入 embedder，内置确定性哈希词袋嵌入）加权召回、provenance 过滤（origin/sourceId/置信度/记录时间窗）、命中原因与来源链追踪、删除记录/scope 后不再召回且不误伤其他项目、嵌入缓存按 revision 失效。实跑：`memoryRetrieval.test.ts` 13 passed；shared runtime 8 files / 65 passed；改动文件 oxlint 0/0、oxfmt 已格式化。未跑真实 Electron/WSL、全量 lint/typecheck 与 build。未提交、推送或发布。

## OA-008 增量 · 2026-12-22

[OA-008](status/OA-008.md)：新增四层记忆接口（`shared/ai/runtime/memory.ts`：Working/Episodic/Semantic/Procedural + Project scope、provenance、版本历史/回滚、consolidation、过期清理、敏感内容拦截、per-scope 配额）、文件持久化适配（`main/ai/runtime/fileMemoryStore.ts`，原子写/损坏隔离/scope 校验）与轨迹→情景记忆/召回桥接（`shared/ai/runtime/memoryRecall.ts`）。实跑：memory 11 passed、memoryRecall 4 passed、fileMemoryStore 8 passed；shared runtime 7 files / 52 passed；改动文件 oxlint 0/0、oxfmt 已格式化。未跑真实 Electron/WSL、全量 lint/typecheck 与 build。未提交、推送或发布。

## OA-013 增量 · 2026-12-22

[OA-013](status/OA-013.md)：新增 Experiment Tracker（`shared/ai/runtime/experimentTracker.ts`）——记录原始/修改版本、原因、配置、基线/候选报告、对比、成本、审批、晋级与回滚；门禁失败的候选禁止晋级；支持版本化 JSON 往返；`experimentTracker.test.ts` 6 passed，shared runtime 5 files / 37 passed；改动文件 oxlint 0/0、oxfmt 已格式化。未跑真实 Electron/WSL、全量 lint/typecheck 与 build。未提交、推送或发布。

## OA-012 增量 · 2026-12-22

[OA-012](status/OA-012.md)：新增 Failure Analyzer（`shared/ai/runtime/failureAnalyzer.ts`）——基于既有 `classifyErrorCategory` 与轨迹上下文归类失败类型与分层（model/prompt/tool/approval/runtime/cancelled/unknown），跨任务聚合频次与 dominant 失败、支持取消单独归类与重试恢复计数；`failureAnalyzer.test.ts` 9 passed，shared runtime 4 files / 31 passed；改动文件 oxlint 0/0、oxfmt 已格式化。未跑真实 Electron/WSL、全量 lint/typecheck 与 build。未提交、推送或发布。

## OA-011 增量 · 2026-12-22

[OA-011](status/OA-011.md)：新增 Trajectory Evaluator（`shared/ai/runtime/trajectoryEvaluator.ts`）与 `evaluatePersistedTasks`，从持久化任务快照+事件日志独立推导步骤/工具/重试/耗时/恢复指标，不再只依赖调用方自报；`trajectoryEvaluator.test.ts` 5 passed，`agentEvaluatorRuntime.test.ts` 3 passed，shared runtime 3 files / 22 passed；改动文件 oxlint 0/0、oxfmt 已格式化。未跑真实 Electron/WSL、全量 lint/typecheck 与 build。未提交、推送或发布。

## OA-010 增量 · 2026-12-22

[OA-010](status/OA-010.md)：Benchmark 基础设施补齐可复现报告与晋级门槛——`hashEvaluationSuite`/`validateEvaluationSuite`/`compareEvaluationReports`/`serializeEvaluationReport`/`parseEvaluationReport` 及报告元数据（`suiteHash`/`label`/`evaluatedAt`）；`agentEvaluator.test.ts` 13 passed；`agentEvaluatorRuntime` + `agentTask` IPC 13 passed；改动文件 oxlint 0/0、oxfmt 已格式化、tsrs 无类型错误。未跑真实 Electron/WSL、全量 lint/typecheck 与 build。未提交、推送或发布。

## OA-006 增量 · 2026-12-22

[OA-006](status/OA-006.md)：通用 AgentRuntime 到 Core 事件总线的执行轨迹映射补齐——所有事件带 `traceId = taskId`，覆盖 `task.created`、`task.started`、`task.planned`、工具步骤 `tool.called/completed/failed`、重试 `agent.reflected`、`task.paused`、`task.completed`、`task.failed`（含 `FAILED`/`CANCELLED`）。实跑：`agentBridge.test.ts` 6 passed；聚焦回归 13 files / 86 passed；shared 3 files / 14 passed；改动文件 oxlint 0/0、oxfmt 已格式化、tsrs 对改动文件无类型错误。未跑真实 Electron/WSL、全量 lint/typecheck 与 build。未提交、推送或发布。

## Roadmap V2 · 2026-12-22

长期战略升级为 Self-improving Autonomous Agent System，见 [docs/ROADMAP-v2.md](../docs/ROADMAP-v2.md)。首批任务 OA-001…OA-015 及与 T00–T38 的对应关系见 V2 §9–§10。本轮仅更新规划与文档，不改变既有代码与历史验收结论。

## T36–T38 · 2026-12-22

[只读并行子智能体](status/T36-subagents.md)：新增 `shared/ai/runtime/subagent.ts` 与 `main/ai/runtime/subagentManager.ts`（有界并发、超时隔离、取消、只读风险护栏、确定性聚合摘要，未接入产品流程），15 项测试通过。

[持久化一致性与崩溃恢复](status/T37-backup.md)：`AgentTaskStore` 快照记录 `eventSeq`（1-based 日志序号），`commit(task, events)` 先追加事件再写快照，`get()`/`recoverInterrupted()` 重放 `eventSeq` 之后的 `state.changed`/`step.updated`/`task.error` 并修复快照；每次快照成功后镜像 `task.json.bak`，仅对账路径回退、轮询 `list()` 永不回退；legacy 快照不重放；`AgentRuntime`/`AgentTaskService` 改用 `commit`，完成态仍先持久化终态再写完成事件。新增 `agentTaskStoreCrashRecovery.test.ts` 8 项。

[离线备份/校验/还原](status/T37-backup.md)：新增 `agentDataBackup.ts`（单文件 `openagent-backup` v1，白名单只读、拒链接、校验和、恶意 id 拒绝、默认跳过、覆盖回滚、禁止写入任务目录），12 项测试通过。

[Core 工具权限闸门](status/T38-tool-permission.md)：`OpenAgentToolDispatcher.dispatch` 新增 `authorize` 钩子并修复 abort 监听泄漏；`permissionGuard.ts` 新增 `riskInputFromToolDescriptor` 与 `createCorePermissionGate`；`dispatchCoreTool` 默认走闸门并支持 `setCoreToolApprovalHandler`，审批事件写入 Core 事件总线。新增 `toolPermission.test.ts` 21 项。

实跑（Windows PowerShell 7 + `env-m0.ps1`）：合并回归 19 files / 127 passed（runtime/shared/ipc/core/渲染恢复面板+轮询）；改动 18 个文件 `oxlint` 0 warnings / 0 errors、`oxfmt` 已格式化；`pnpm typecheck:node`、`pnpm typecheck:web` 退出码 0。未跑全仓 lint、全量单测、e2e 与 `electron-vite build`；未提交、推送或发布。
