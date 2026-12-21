# Open Agent Desktop

Windows 优先的个人桌面 Agent：用户选定工作目录并提任务，看到执行进度，审批写入，可随时停止，最终打开经过校验的成果。桌面端以 Cherry Studio 为唯一代码基线（`desktop/` 是 CherryHQ/cherry-studio 的独立 Git 工作副本，分支 `feature/task-workbench`，基线提交 `cf5e95e7`），通过 ACP 接入 Hermes 和 DeepSeek Harness 作为可替换执行器。

当前进度：M0/M1 已完成；M2 的 Hermes 文件任务、写入审批、独立校验、历史回看、重启重新审批、本地插件管理及显式只读任务插件桥已形成内部 v0.1。本地 Qwen 与已获用户授权的 WorkBuddy `deepseek-v4.1-flash` 均通过真实闭环，WorkBuddy 连续三轮与真实重启恢复已验收。真实进程级故障注入、插件桥长时压力和完整视觉/性能走查仍有明确余项。详见 [README.md](README.md)、[handoff/ACCEPTANCE.md](handoff/ACCEPTANCE.md)、[handoff/RELEASE-v0.1.md](handoff/RELEASE-v0.1.md)。

## 目录与边界

| 路径 | 用途 |
|---|---|
| `desktop/` | 产品代码。Cherry Studio 衍生，自有改动提交在 `feature/task-workbench` 分支。先读 [desktop/CLAUDE.md](desktop/CLAUDE.md)（`desktop/AGENTS.md` 只是指向它的单行文件）。 |
| `references/` | 三个上游参考的只读浅克隆（cherry-studio、hermes-agent、deepseek-harness）。仅作对照，不要修改或提交。 |
| `m1/` | M1 测试工具与结果：`run.mjs`（运行单轮 ACP 任务）、`verify.mjs`（独立重算 `results.json`）、`REPORT.md`、`README.md`。 |
| `.m0/`、`.m1/` | 本机运行时、依赖缓存、个人开发数据和测试产物。**不要发布或提交。** |
| 根目录脚本 | `env-m0.ps1`（工具链与隔离环境）、`Start-M0.ps1`（启动桌面）、`Test-M1.ps1`（复测执行器）。 |

## 环境与命令

- 工具链固定为 Node 26.15.1、pnpm 12.6.0，由 `env-m0.ps1` 从 `.m0/` 注入并将工作目录切到 `desktop/`，同时设置 `CS_DEV_PROFILE_ROOT=.m0/profile` 隔离用户数据。不要用系统默认 Node 直接跑 `desktop/` 或 `m1/`。
- 所有脚本用 PowerShell 7 在项目根目录执行。
- 启动桌面：`pwsh -NoProfile -File .\Start-M0.ps1`。已有窗口时不要重复启动；开发服务器仅服务渲染，启动终端需保持运行。
- `Start-M0.ps1` 复用 `.m0` 中已安装的运行时，不重新下载或重编译 Electron。**修改了 `desktop/packages/agent-runtime*` 源码后，启动前必须在已加载环境的 `desktop/` 下执行 `pnpm run build:agent-runtimes`**；`m1/run.mjs` 也是直接导入这些包的 `dist/*.mjs`。
- M1 复测（会把合成任务发到外部网关，先确认）：`./Test-M1.ps1 -Runtime hermes -Provider workbuddy -Case task`；本地对照先在另一终端跑 `./m1/Start-Qwen64.ps1`，再用 `-Provider qwen`；四类用例 `task|deny|cancel|crash`；`node m1/verify.mjs` 校验；结束后 `./m1/close-idle.ps1` 清理残留网关进程。
- `desktop/` 内常规检查：`pnpm check --plan` 查看受影响检查；`pnpm test:main <file>` / `pnpm test:renderer <file>` 或 `pnpm exec vitest run <file>` 做聚焦测试；`pnpm lint`；`pnpm exec oxfmt --write <files>`。其余约定以 `desktop/CLAUDE.md` 为准。
- 本机绝对路径是环境的一部分（Git Bash 在 `D:/ProfessionalSoftware/Git/Git/bin/bash.exe`，Qwen 权重与 llama.cpp 在 `D:/ProfessionalSoftware/Ollama/`），不要硬编到产品代码里。

## 架构与验收硬约束

- 渲染进程只负责展示和收集决定。主进程维护任务 ID、会话 ID、工作区、执行器、事件序号与产物记录。密钥走现有凭据管理，日志只留脱敏摘要。
- 状态机：执行中可进入等待审批或校验；成功必须有校验记录；失败、取消、中断分开显示。重启后先核对磁盘与最后一条事件，再让用户选择继续。只读请求最多自动重试两次，写入结果未知时先查证。
- ACP 只传事件，不能限制外部进程权限。未验证越界路径、符号链接和直接写入限制的执行器不得接触真实工作区。宿主代写时审批绑定目标路径与内容摘要，内容变更后重新审批，拒绝后拦截重复申请。
- 任务插件桥只公开同时声明 `taskCallable: true` 和 `readOnly: true` 的已启用工具；无合格工具不启动桥，调用时重新核对实时允许列表。`readOnly` 是开发者契约而非插件安全沙箱，不得因此放宽文件隔离、写入审批或独立校验。WSL Hermes 的 MCP SDK 缺失必须显式报错。
- 第一版只做文件任务与历史回看；全桌面控制、多 Agent、插件市场、知识库同步不作为首版依赖。
- 运行注册表在 `desktop/src/main/ai/runtime/registry.ts`，Hermes 适配器在 `desktop/packages/agent-runtime-hermes-acp/src/adapter.ts`，DSH 适配器在 `desktop/packages/agent-runtime-deepseek-harness-acp/src/adapter.ts`。核对现有事件与持久化字段，只补缺失部分。
- 当前任务工作台产品路径只走 Hermes，DSH 仅保留代码参考。WorkBuddy `deepseek-v4.1-flash` 已获用户授权并通过真实连续任务与重启验收；本地 Qwen 仍可用于对照。注意 Hermes 对审批的 cancelled 响应会等待 150 秒超时；DSH 在 `workspace-write` 下直接写入，`read-only` 下才申请授权。未验证完整 GUI 与真实工作区隔离前，仅限测试工作区使用。

## 陷阱与禁止事项

- 不要提交 `.m0/`、`.m1/`，也不要修改 `references/`。
- `m1/` 的测试策略（Hermes 只批准精确路径一次、DSH 直接写工作区）只适用于合成测试目录，不要用于真实工作区。
- 许可证：`desktop/` 源自 AGPL-3.0 的 Cherry Studio，`references/` 中另有 MIT 项目。发布前检查许可证、第三方声明、品牌与源码交付要求；若要闭源发行，需先重新评估授权和底座。
- `desktop/` 代码、测试、文档、i18n、迁移、提交规范等细节遵循 `desktop/CLAUDE.md` 及其链接的 `docs/dev/` 指南；修改前先读目标目录及相关父目录的 `README.md`。
