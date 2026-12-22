# Open Agent Desktop 开发交接

先读[九阶段进度与证据](PROGRESS-v0.2.md)、[产品共识](DECISIONS.md)、[验收用例](ACCEPTANCE.md)和[独立化审计](INDEPENDENCE.md)。T00–T22 的历史分工保留在[排期](BACKLOG.md)。当前长期战略见 [docs/ROADMAP-v2.md](../docs/ROADMAP-v2.md)（Self-improving Autonomous Agent System，OA-001…OA-015），V1.0 工程路线见 [docs/ROADMAP.md](../docs/ROADMAP.md)，Phase 0 现场审计交付物见 [docs/phase0/](../docs/phase0/01-project-audit.md)。最新验证见 [T34 任务恢复与迁移演练](status/T34.md) 与 [PROGRESS-v0.2](PROGRESS-v0.2.md) T36–T38 增量。真实任务仍依赖另装的 WSL Hermes，下一优先项是独立部署、统一权限与模型配置。

## 可直接用于新会话的任务说明

> 你在 Open Agent Desktop 项目中负责后续开发。先读 handoff/START.md 及其链接，核对当前 Git 状态和任务记录。没有明确指定任务时，执行首个依赖已完成且无人负责的 P0 任务。先在独立状态文件记录领用范围，再实现、测试和更新证据。保留用户改动，遵守适用的仓库指令，禁止修改 references 或个人运行时配置。不要默认启用真实目录写入，不要绕过模型渠道限制。遇到外部服务不可用，继续完成离线用例并标出受阻项。交付时说明文件、测试结果、已知限制和下一项可领任务。不得把规划、模拟测试或 CLI 成功写成桌面端验收通过。

## 接手前核对

- 根目录为本机 D 盘的 Open Agent Desktop。根仓库 main 跟踪 desktop 文件。本机 desktop 还有独立仓库 feature/task-workbench，基线 cf5e95e778ad85e64a24fc514be0e234f12cf267，仅有 upstream。新克隆可能没有这个嵌套仓库。先读根 AGENTS.md。产品改动按其要求在 desktop 的 feature/task-workbench 分支管理，根文档与工具在根仓库管理。交付时核对两层 diff，勿在根目录批量暂存重复的产品文件。别重克隆覆盖 desktop，别删 .git、重置、提交到上游或自动推送。是否提交按任务授权执行。
- 交接时 README.md 有修改且 m1/REPORT.md 尚未跟踪。保留这些变动。references 是 Git 子模块路径，已有本机浅克隆，不运行强制更新。先查 desktop/AGENTS.md、CLAUDE.md、目标目录及父级 README。文档间以最新实际代码、用户决定和可复验证据为准。
- [M1 报告](../m1/REPORT.md)及[复测说明](../m1/README.md)。[脱敏基线](baseline.json)来自本机 27 条结果，含探测、故障注入和重测，不能直接算成功率。原始 .m0、.m1 和 m1/results.json 被忽略。换机器需重建依赖，不能假设有 WorkBuddy、模型权重或绝对路径对应的软件。
- M0 曾通过 Electron 启动和模拟流式聊天。M1 调用了 Cherry 编译后的 ACP 层与真实 CLI。尚未完成正式 GUI 端到端集成、系统级文件隔离、跨进程恢复、真实工作区放行。无需重复逆向桌面软件。

~~~powershell
# 在项目根目录执行，只读检查
git status -sb
git -C desktop rev-parse --show-toplevel
git -C desktop status -sb
git ls-files -s desktop/package.json
Get-Content desktop/CLAUDE.md
Test-Path .m0/node-v26.15.1-win-x64/node.exe
Test-Path .m1/h314/Scripts/hermes.exe
Test-Path .m1/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js
~~~

~~~powershell
# 本机已有 M0 环境时，在独立 PowerShell 7 终端执行。点加载会切到 desktop
. ./env-m0.ps1
node -v
pnpm -v
pnpm check --plan
pnpm test:main src/main/ai/runtime/acp/__tests__/acpPermissionPolicy.test.ts
pnpm test:renderer src/renderer/components/composer/variants/__tests__/PermissionRequestComposer.test.tsx
# 修改运行时包后重新构建
pnpm run build:agent-runtimes
~~~

在根目录另开终端运行 pwsh -NoProfile -File ./Start-M0.ps1。当前脚本复用 .m0/profile。自动测试另建临时 CS_DEV_PROFILE_ROOT，勿与日常窗口并发使用同一配置。Node 26.15.1、pnpm 12.6.0、Electron 45.8.2。个人系统 Node 24 不适用。真实网关复测会向上游发送请求，仅在任务明确授权且使用合成数据时运行。当前文档列出的检查命令是接手步骤，并非本次新跑的测试。
