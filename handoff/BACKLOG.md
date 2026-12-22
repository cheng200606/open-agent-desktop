# 开发排期与任务清单

建议 3 名开发 Agent 加 1 名集成负责人，可按依赖单人串行。估算合计 29–44 人日，按三条开发线预留 4–5 周，包含联调缓冲，非交付承诺。每周以验收结果决定是否进入下一阶段。隔离方案若需新增系统组件，第 1 周单独重估。

## 协作规则

集成负责人维护公共契约、注册入口、迁移、版本清单和本表。其余人只改下表职责目录及相邻测试。新目录是建议位置，先遵循现有分层。并发前每人新建 handoff/status/任务ID.md，写明负责人、基线、占用路径、开始时间和预期产物。跨会话由集成负责人确认无重叠。共享文件通过集成任务合并。每项交付记录实际命令、退出码、证据相对路径、未测范围、回退方式和下一依赖。负责人复核后才将任务标为通过。不得多人同时重装依赖、启动同一端口或占用同一测试配置。

## M2 待领取任务

| ID / 负责人 | 前置 / 人日 | 可写范围与交付 | 验收 |
|---|---|---|---|
| T00 集成 | 无 / 1–2 | 根目录启动与诊断脚本、环境说明。查工具链和端口、子仓库、模型可用性，重跑 M0，区分缺依赖与服务不可用 | A00 |
| T01 集成 | T00 / 2–3 | desktop/src/shared 中的任务契约、主进程公共接口与功能开关。提交状态转移表、事件样例和离线回放桩，冻结字段 | A01 |
| T02 运行时 | T01 / 3–4 | src/main/ai/runtime/acp 下新桥接模块。Hermes 模型预检、进程租约、会话、工具事件、取消与回收。复用现有 adapter | A02、A06 |
| T03 文件与验证 | T01 / 3–5 | src/main 下独立 workspace 模块。先完成隔离验证原型及威胁清单，再做暂存、路径检查与只读输入。不可行时报告阻塞 | A03 |
| T04 界面 | T01 / 3–4 | src/renderer 下工作台组件。使用回放桩实现任务入口、进度、停止、错误、审批预览、产物链接和键盘操作 | A04、A06 |
| T05 集成 | T01 / 3–4 | src/main/data 及迁移、现有 IPC 注册点。事件落盘、历史查询、幂等与恢复，维护兼容测试 | A01、A07 |
| T06 文件与验证 | T01 / 2–3 | 独立 Markdown 校验模块和测试夹具。解析来源、顺序和重复项，返回可定位差异；拒绝未支持格式 | A05 |
| T07 集成 | T02、T04、T05、T06 / 2–3 | 主进程任务编排、registry 和开关。只在合成目录联通 GUI → ACP → 草稿 → 核验，最多一次修正 | A02、A04、A05，M2a 演示 |
| T08 文件与验证 | T03、T05、T06 / 3–5 | workspace 模块。审批凭证、变更冲突、同目录提交与回读、故障注入；不直接改公共迁移 | A03、A07、A08 |
| T09 运行时 | T02 / 2–3 | 只读 MCP 测试服务和连接适配、缓存失效、诊断脱敏；DSH 保留实验入口 | A09 |
| T10 界面与测试 | T07、T08、T09 / 3–5 | tests/e2e/smoke 与独立测试夹具。覆盖真实窗口、拒绝、恢复、回归和连续三轮；发现缺陷交回原负责人 | A00–A10 |
| T11 集成 | T10 / 2–3 | 汇总证据、复算、回滚演练、更新根 README 和版本记录，决定是否放行 M2b | A10 |

以上均为 P0，DSH 真实网关适配和性能优化不阻塞首版。建议第 1 周交 T00、T01 并启动 T03 风险验证，第 2 周并行 T02–T06，第 3 周 T07–T09，第 4 周 T10、T11，第 5 周仅用于未通过项。T07 可在合成数据上推进，T03 未过不得宣称真实工作区可用。

**2026-12-20 状态更新**：T00–T10 已完成/复核（T10 完成正式 Electron 集成与真实窗口回放冒烟，见 `handoff/status/T10.md`）；T11 完成证据汇总、独立复算、文档与放行决定（见 `handoff/status/T11.md`）。

**2026-12-21 状态更新（DECISIONS.md 排期）**：T12（配置向导/检测/测试连接/一键安装入口）、T13（WSL+bwrap 探针、孤儿进程树与目录清理实测）、T14（真实 Electron + 真实 Hermes 本地网关拒绝/批准/校验/历史、重启换新批准并提示、开关关闭只读历史）已完成，见 `handoff/status/T12.md`、`T13.md`、`T14.md`。T15 已获用户授权并完成 WorkBuddy 网关模型真实 GUI 连续三轮与真实重启重批，见 `handoff/status/T15.md`。

**2026-12-21 P1 状态更新与内部 v0.1**：T16 已完成（插件契约、JS Worker / CLI JSON-RPC 双轨、默认关闭、崩溃隔离、示例与单测）；T17 完成既定核心范围（工作流 `task.completed`、UI 沙箱 bridge、主题叠加层、侧边栏动态入口，以及显式只读任务工具的每任务 MCP 桥；真实 JS 插件已经 WSL/Hermes + WorkBuddy 网关模型调用验收）；T18 已完成（插件管理页、本地安装/卸载、启停、日志、真实 Electron E2E 与截图）；T21 部分完成（共 5 个主题样例，含液态玻璃、柔光粒子、复古颗粒、科幻光标，真实 E2E 验证 aurora 与 scifi-cursor，未逐个人工走查/性能基线）；T22 完成（任务工作台产品路径只用 Hermes，DSH 仅保留代码参考）。T19/T20 的会话内任务入口、右侧审阅区和 OpenAgent 启动页标题已实现，完整品牌视觉、图标、token/组件记录和多主题/窄窗/性能走查未完成。内部 v0.1 交付说明见 `handoff/RELEASE-v0.1.md`。

**2026-12-21 增量复核**：A09 已由真实 stdio + 真实 Electron 桌面聊天工具链验收通过，不再列为“未注册 stdio server”；脚本化模型只负责请求工具，实际调用由应用对真实子进程执行。本轮另修复任务流重复 React key、乱序事件提示语义和 Windows 暂存清理 EPERM 对已提交结果的误报，详见 `handoff/status/T14b.md`。

**2026-12-21 最终打磨**：修复 no-op/重复事件导致轮询永久停止，补齐混合乱序、重复事件、React `act(...)`、短哈希可访问性及持久 EPERM 回归；真实纠正路径遵循 Hermes「既有文件先完整读取、再整文件覆盖」约束。组件目录按现行规范迁移为 `src/renderer/components/taskWorkbench`，页面统一走 barrel。全量 lint 0 errors / 0 warnings，三组 typecheck、最终构建、主进程 118 项、共享 9 项、渲染 93 项及确定性 Electron 回放均通过；最终构建真实 Hermes 双轮（2.1m）与真实重启重批（1.2m）再次通过。剩余边界仍是 A06/A07 进程级注入余项、插件桥长时并发与完整 GUI 停用专项，以及 T19–T21 完整视觉/性能走查，不因本轮回归而扩张为已完成。

**2026-12-21 T15/T17 收尾**：真实 JS 插件经 Windows 宿主、WSL stdio MCP shim、Hermes ACP 和 WorkBuddy 网关模型完成真实发现与调用；主进程聚焦 40 项、真实 WSL 隔离 5 项、完整真实手工验收 4 项通过。真实 Electron + WorkBuddy 网关模型连续三轮（严格证据模式 1.2m）与真实重启重批（51.1s）通过，独立截图不再覆盖本地证据。测试新增可选第三轮、证据前缀与严格截图模式；文档以 T15/T17 状态页为准。

**2026-12-21 A06 完成**：真实 WorkBuddy 网关模型 + WSL/Hermes 下，建会中、工具执行中、待审批停止均为 `cancelled` 且无残留进程、提交或迟到事件；真实强杀 3 个受控进程后为 `failed/process_exited`，输入不变。2 passed / 55.13s，证据为 `handoff/evidence/T15-A06-process.json`。A07 提交中崩溃恢复及 T19–T21 视觉/性能矩阵继续保留为未完成项。

## 后续储备（M2 验收后再领）

- M3-1 运行时负责人。用受支持的 DSH 模型渠道复测三轮与权限矩阵，补齐上下文和工具能力发现。新增任务可切换，存量任务保持原绑定。
- M3-2 数据负责人。按项目保存用户确认的记忆，提供来源、编辑、删除、关闭入口。在两个项目放置互斥标记，检查隔离与删除后检索。
- M3-3 集成负责人。长任务摘要保留目标、限制、证据与待办；断点恢复前核对工具副作用。强制压缩及两次重启后无重复提交。
- M4-1 自动化负责人。先做本地测试页填写、接管和停止，再做白名单 Windows 应用。任何真实外发均需单次明确授权。
- M4-2 编排负责人。两个子任务只读分析不同输入，由主任务合并、验证和提交。注入一个超时，其他结果保留，不写半成品。

**2026-12-21 Phase 0 审计**：按《OpenAgent 独立化与能力融合开发规划》完成现场审计与基线建立，交付物见 [docs/phase0/](../docs/phase0/01-project-audit.md)，长期总路线图见 [docs/ROADMAP.md](../docs/ROADMAP.md)。本轮实跑聚焦主进程 142 passed / 11 skipped、渲染 67 passed、共享 9 passed、lint 0/0、三组 typecheck 0、electron-vite build 成功；严格独立扫描仍命中 `wslHermesSandbox.ts`/`wslHermesTransport.ts`。未运行全量单测、真实 Electron/WSL/网关与 PowerShell 7 脚本（本机仅 pwsh 5.1）。审计确认 Cherry 基线已有 Computer Use、Browser、MCP、知识库、部分 Memory/Skills 与 DI/事件基础，后续 Phase 1 先统一接口与收编，不重复造轮子。未提交、推送或发布。

**2026-12-21 Phase 1 T29/T30/T31；Phase 2 T32**：OpenAgent Core 统一契约与桥接（[T29](status/T29.md)）；插件双轨统一门面、统一描述符与只读 IPC，事件总线扩展到会话与工具审批（[T30](status/T30.md)）；[T31](status/T31.md) 补齐统一插件安装/卸载、统一权限/风险模型、MCP/Computer Use 事件与 Phase 2 通用 Agent Runtime/Evaluator 最小闭环；[T32](status/T32.md) 接入本地工具执行器、任务持久化/恢复与 Hermes ACP 适配器。

## v0.1 后续开发进展

[九阶段进度与证据](PROGRESS-v0.2.md)更新 A06/A07、T17、T19–T25、T28 的实测范围。原排期与版本说明保留作历史记录。

**2026-12-21 Phase 2 T33**：Agent Task 恢复 IPC/UI（`agent_task.*` + `AgentTaskRecoveryPanel`）与真实 WSL Hermes 闭环已验证（`agentRuntimeHermes.manual.test.ts` 1 passed，WorkBuddy 网关模型合成输入）；Windows 符号链接/路径测试失败已修复或隔离（[T33](status/T33.md)）。下一轮优先：真实模型 Planner/检查点续跑、Phase 3 工作台 UI 整合、Phase 4 Memory/Skills。

**2026-12-22 Roadmap V2 战略升级**：长期路线升级为 Self-improving Autonomous Agent System（[docs/ROADMAP-v2.md](../docs/ROADMAP-v2.md)），首批任务编号 OA-001…OA-015（拟建 GitHub Issues），与 T00–T38 的对应与当前落点见 V2 §9–§10。桌面技术栈保持 Electron + TypeScript；OA-015 不得先于 OA-011–OA-014 开发。详见 [docs/OpenAgent-开发交接.md](../docs/OpenAgent-开发交接.md) 与 V2 文档。

**2026-12-22 Phase 2/5 增量 T36–T38**：只读并行子智能体管理器（[T36](status/T36-subagents.md)，15 passed）；`AgentTaskStore` 事件序号 `eventSeq` + `commit` + 重放修复 + `task.json.bak` 回退（8 项新测试，`agentRuntimePersistence` 11 项回归通过）；离线备份/校验/还原 `agentDataBackup.ts`（[T37](status/T37-backup.md)，12 passed）；Core 工具派发统一权限闸门与 `setCoreToolApprovalHandler`（[T38](status/T38-tool-permission.md)，21 passed）。合并回归 19 files / 127 passed，改动文件 oxlint 0/0，三组 typecheck 中 node/web 通过。仍未完成：P0 独立部署（WSL 硬编码路径，严格独立检查退出 2）、统一权限/模型配置的 UI 入口与旧任务元数据迁移、P1 界面语言统一、插件桥长时压力与完整视觉/性能走查、备份/还原与子智能体的产品接入。未提交、推送或发布。
