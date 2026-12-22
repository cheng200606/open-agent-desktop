# Open Agent Desktop

Windows 优先的个人桌面 Agent：用户选定工作目录并提任务，看到执行进度、审批写入，可随时停止，最终打开经过校验的成果。以 Cherry Studio 为唯一桌面代码基线，通过 ACP 接入 Hermes（当前产品执行器）与 DeepSeek Harness（仅代码参考）。

**接手先读**：[handoff/START.md](handoff/START.md) → [handoff/PROGRESS-v0.2.md](handoff/PROGRESS-v0.2.md) → [handoff/ACCEPTANCE.md](handoff/ACCEPTANCE.md) → [handoff/INDEPENDENCE.md](handoff/INDEPENDENCE.md)；长期路线图见 [docs/ROADMAP-v2.md](docs/ROADMAP-v2.md)（当前战略：Self-improving Autonomous Agent System，任务编号 OA-001…OA-015）与 [docs/ROADMAP.md](docs/ROADMAP.md)（V1.0 历史与 Phase 0–8 工程基础），Phase 0 审计见 [docs/phase0/01-project-audit.md](docs/phase0/01-project-audit.md)。产品代码改动前必读 [desktop/CLAUDE.md](desktop/CLAUDE.md)（`desktop/AGENTS.md` 只是指向它的单行文件；若存在 `desktop/CLAUDE.local.md` 优先）。

当前进度（2026-12-22，T38）：真实 Hermes 文件任务、写入审批、独立校验、历史回看、重启重批、本地插件与只读 MCP 桥已形成内部 v0.1；Phase 0–2 推进到统一 Core/插件门面、通用 Agent Task 状态机与持久化恢复、只读并行子智能体、离线备份、Core 工具权限闸门。本地 Qwen 与已获用户授权的 WorkBuddy 网关模型 `deepseek-v4.1-flash`（仅作 OpenAI 兼容模型测试）均有真实闭环证据。仍限隔离测试目录，未正式发布；严格独立运行检查退出 2（仍依赖外置 WSL Hermes）。详见 [handoff/PROGRESS-v0.2.md](handoff/PROGRESS-v0.2.md)、[handoff/ACCEPTANCE.md](handoff/ACCEPTANCE.md)、[handoff/RELEASE-v0.1.md](handoff/RELEASE-v0.1.md)。

## 目录与边界

| 路径 | 用途 |
|---|---|
| `desktop/` | 产品代码，Cherry Studio 衍生。当前检出由**根仓库 `main` 直接跟踪**（无嵌套 `.git`，无 `feature/task-workbench` 分支）；历史交接文档提及的嵌套独立仓库在新克隆中可能不存在，改前先 `git -C desktop rev-parse --show-toplevel` 核实。 |
| `references/` | 三个上游仓库的 gitlink 子模块（cherry-studio、hermes-agent、deepseek-harness），只读对照；本检出中尚未初始化（目录为空），不要修改、提交或强制更新。 |
| `handoff/` | 交接入口、决策、验收表、进度、T00–T38 状态页与截图证据；`handoff/status/` 按任务记录领用范围与实测结果。 |
| `docs/`、`m1/` | 路线图与 Phase 0 审计；`m1/` 是 M1 测试工具（`run.mjs`、`verify.mjs`、`REPORT.md`、`README.md`）。 |
| `plugins/samples/` | 本地插件示例（JS Worker、CLI JSON-RPC、主题叠加层）。 |
| `.m0/`、`.m1/` | 本机运行时、依赖缓存、个人开发数据和测试产物。**不要发布或提交。** |
| 根目录脚本 | `env-m0.ps1`（工具链与隔离环境）、`Start-M0.ps1`（启动桌面）、`Test-M1.ps1`（复测执行器）、`scripts/*.ps1`（独立化、证据、Hermes 打包/迁移检查）。 |

## 环境与命令

- 工具链固定为 Node 26.15.1、pnpm 12.6.0，由 `env-m0.ps1` 从 `.m0/` 注入并将工作目录切到 `desktop/`，同时设置 `CS_DEV_PROFILE_ROOT=.m0/profile` 隔离用户数据。不要用系统默认 Node 直接跑 `desktop/` 或 `m1/`。
- 所有脚本用 PowerShell 7 在项目根目录执行。
- 启动桌面：`pwsh -NoProfile -File .\Start-M0.ps1`。已有窗口时不要重复启动；开发服务器仅服务渲染，启动终端需保持运行。
- `Start-M0.ps1` 复用 `.m0` 中已安装的运行时，不重新下载或重编译 Electron。**修改了 `desktop/packages/agent-runtime*` 源码后，启动前必须在已加载环境的 `desktop/` 下执行 `pnpm run build:agent-runtimes`**；`m1/run.mjs` 也是直接导入这些包的 `dist/*.mjs`。
- M1 复测（会把合成任务发到外部网关，先确认）：`./Test-M1.ps1 -Runtime hermes -Provider workbuddy -Case task`；本地对照先在另一终端跑 `./m1/Start-Qwen64.ps1`，再用 `-Provider qwen`；四类用例 `task|deny|cancel|crash`；`node m1/verify.mjs` 校验；结束后 `./m1/close-idle.ps1` 清理残留网关进程。
- `desktop/` 内常规检查：`pnpm check --plan` 查看受影响检查；`pnpm test:main <file>` / `pnpm test:renderer <file>` / `pnpm test:shared <file>` 或 `pnpm exec vitest run <file>` 做聚焦测试；`pnpm lint`（`oxlint --deny-warnings` + 文件名大小写碰撞检查）；`pnpm typecheck:node`、`pnpm typecheck:web`；`pnpm exec oxfmt --write <files>`；全量构建 `pnpm run build`。文档改动用 `pnpm docs:check`。其余约定以 `desktop/CLAUDE.md` 为准。
- 真实环境门控测试默认跳过，仅在明确授权且使用合成数据时启用：`RUN_WSL_SANDBOX_TESTS=1`、`RUN_WSL_HERMES_E2E=1`、`RUN_WSL_HERMES_RESTART_E2E=1`、`WSL_E2E_THREE_ROUNDS=1`、`WSL_E2E_REVOKE_PLUGIN=1`、`RUN_TASK_COMMIT_CRASH_E2E=1`、`RUN_TASK_VISUAL_E2E=1`；用 `WSL_E2E_EVIDENCE_PREFIX` 区分证据。外部网关（WorkBuddy 网关 `http://127.0.0.1:8787/v1`，仅作 OpenAI 兼容模型测试，不是 WorkBuddy Agent；本地 Qwen `http://127.0.0.1:18541/v1`）仅在授权时访问。
- 本机绝对路径是环境的一部分（Git Bash 在 `D:/ProfessionalSoftware/Git/Git/bin/bash.exe`，Qwen 权重与 llama.cpp 在 `D:/ProfessionalSoftware/Ollama/`），不要硬编到产品代码里。

## 架构与验收硬约束

- 渲染进程只负责展示和收集决定。主进程维护任务 ID、会话 ID、工作区、执行器、事件序号与产物记录。密钥走现有凭据管理，日志只留脱敏摘要。
- 状态机：执行中可进入等待审批或校验；成功必须有校验记录；失败、取消、中断分开显示。重启后先核对磁盘与最后一条事件，再让用户选择继续。只读请求最多自动重试两次，写入结果未知时先查证。
- ACP 只传事件，不能限制外部进程权限。未验证越界路径、符号链接和直接写入限制的执行器不得接触真实工作区。宿主代写时审批绑定目标路径与内容摘要，内容变更后重新审批，拒绝后拦截重复申请。
- 任务插件桥只公开同时声明 `taskCallable: true` 和 `readOnly: true` 的已启用工具；无合格工具不启动桥，调用时重新核对实时允许列表。`readOnly` 是开发者契约而非插件安全沙箱，不得因此放宽文件隔离、写入审批或独立校验。WSL Hermes 的 MCP SDK 缺失必须显式报错。
- 第一版只做文件任务与历史回看；全桌面控制、多 Agent、插件市场、知识库同步不作为首版依赖。
- 运行注册表在 `desktop/src/main/ai/runtime/registry.ts`，Hermes 适配器在 `desktop/packages/agent-runtime-hermes-acp/src/adapter.ts`，DSH 适配器在 `desktop/packages/agent-runtime-deepseek-harness-acp/src/adapter.ts`。核对现有事件与持久化字段，只补缺失部分。
- 当前任务工作台产品路径只走 Hermes（WSL + bwrap 边界探针通过后开放真实目录），DSH 仅保留代码参考。WorkBuddy 网关的 `deepseek-v4.1-flash` 仅作测试模型（不是 WorkBuddy Agent），已获用户授权并通过真实连续任务与重启验收；本地 Qwen 仍可用于对照。注意 Hermes 对审批的 cancelled 响应会等待 150 秒超时；DSH 在 `workspace-write` 下直接写入，`read-only` 下才申请授权。未验证完整 GUI 与真实工作区隔离前，仅限测试工作区使用。
- Phase 0–2 新增边界：统一 Core 契约在 `desktop/src/shared/ai/core/` 与 `desktop/src/main/ai/core/`（`UnifiedPluginManager`、能力注册、事件总线、`OpenAgentToolDispatcher` 的 `authorize` 权限闸门）；通用 Agent Task 在 `desktop/src/shared/ai/runtime/agentTaskStore.ts` 与 `desktop/src/main/ai/runtime/`（`AgentRuntime`、`DesktopAgentTaskService`、`agentDataBackup.ts`、`subagentManager.ts`）。快照记录 1-based `eventSeq`，`commit` 先追加事件再写快照并镜像 `task.json.bak`；仅对账路径回退，轮询 `list()` 永不回退。备份与子智能体均为只读护栏，未接入产品流程前不得放宽审批或隔离。
- 已有上游能力（Computer Use、Browser、MCP、知识库、部分 Memory/Skills、DI/事件）优先统一接口与收编，不要重复造轮子。
- Roadmap V2（`docs/ROADMAP-v2.md`）的自我进化闭环必须是 `Observe → Diagnose → Hypothesize → Experiment → Evaluate → Promote/Reject → Rollback`：Agent 不能自评通过；Evaluator 不能被被评估 Agent 控制；所有改进要版本化、隔离实验、独立评估、可回滚，并按 L0–L3 权限分级审批。OA-015 Self-Improvement MVP 不得先于 OA-011–OA-014 开发；先做 Harness/Skill 演化，模型微调属长期阶段。

## 陷阱与禁止事项

- 不要提交 `.m0/`、`.m1/`（已在 `.gitignore`），也不要修改 `references/`；`m1/results.json` 被忽略。
- `m1/` 的测试策略（Hermes 只批准精确路径一次、DSH 直接写工作区）只适用于合成测试目录，不要用于真实工作区。不要把回放（`CS_TASK_WORKBENCH_REPLAY=1`）或 CLI 成功写成桌面端验收通过。
- 既有 Windows 符号链接 EPERM / 路径分隔符测试失败属于已知边界（例如 `sandboxPolicy`、`sandboxAdapters`、`connections.test.ts`）；遇到时先与基线对照，勿误判为本轮回归。
- 许可证：`desktop/` 源自 AGPL-3.0 的 Cherry Studio，`references/` 中另有 MIT 项目。发布前检查许可证、第三方声明、品牌与源码交付要求；若要闭源发行，需先重新评估授权和底座。
- `desktop/` 代码、测试、文档、i18n、迁移、提交规范等细节遵循 `desktop/CLAUDE.md` 及其链接的 `docs/dev/` 指南；修改前先读目标目录及相关父目录的 `README.md`。改动源码运行 `pnpm change:scope --base <verified-ref>` 与 `pnpm docs:affected --base <verified-ref>`；中文用户可见文案需同步 `en-us.json` 并 `pnpm i18n:sync`。
