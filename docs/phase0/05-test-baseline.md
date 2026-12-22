# OpenAgent Phase 0 测试基线报告

日期：2026-12-21  
环境：Windows 10.0.26300 x64，Git Bash；项目根目录 `D:\ProfessionalSoftware\Project\Open Agent Desktop`；工具链来自 `.m0`：Node `v26.15.1`、pnpm `12.6.0`；`CS_DEV_PROFILE_ROOT=.m0/profile`；通过 `node .m0/package/bin/pnpm.mjs` 调用（等价于 `env-m0.ps1` 的环境变量注入）。  
重要限制：
- 当前机器没有 PowerShell 7，只有 Windows PowerShell `5.1.26100.9818`，因此根目录 `* .ps1` 脚本（带 `#requires -Version 7.0`）未能直接运行；静态扫描已用 Git grep 等价复现，结论单列。
- 本轮未启动 Electron 窗口、未调用本地 Qwen、未向 WorkBuddy 外部网关发送请求。
- `desktop/` 工作树有 60 项未提交改动（51 modified + 9 untracked），以下结果对应**当前工作树**，不是干净 HEAD。

## 1. 本轮实际执行的命令与结果

| # | 范围 | 命令 | 结果 | 退出码 |
|---|---|---|---|---|
| 1 | 主进程聚焦（taskWorkbench + plugins + ACP 桥） | `node .m0/package/bin/pnpm.mjs test:main src/main/ai/taskWorkbench src/main/ai/plugins src/main/ai/runtime/acp/__tests__/taskAcpBridge.test.ts` | 11 test files passed / 3 skipped；142 tests passed / 11 skipped | 0 |
| 2 | 渲染层聚焦（taskWorkbench + 插件页） | `... pnpm.mjs test:renderer src/renderer/components/taskWorkbench src/renderer/pages/plugins/__tests__/OpenAgentPluginsPage.test.tsx` | 6 files / 67 tests passed | 0 |
| 3 | 共享契约 | `... pnpm.mjs exec vitest run --project shared src/shared/ai/__tests__/taskWorkbench.test.ts` | 1 file / 9 tests passed | 0 |
| 4 | 示例单文件 | `... pnpm.mjs test:main src/main/ai/taskWorkbench/__tests__/reportValidator.test.ts` | 28 tests passed | 0 |
| 5 | 全量 lint | `... pnpm.mjs exec oxlint --deny-warnings` | 11650 files，Found 0 warnings and 0 errors；附带 `@shadcn/lint` 提示（非错误） | 0 |
| 6 | Node 类型检查 | `... pnpm.mjs typecheck:node` | 无错误 | 0 |
| 7 | Web 类型检查 | `... pnpm.mjs typecheck:web` | 无错误 | 0 |
| 8 | E2E 类型检查 | `... pnpm.mjs typecheck:e2e` | 无错误 | 0 |
| 9 | 生产构建 | `... pnpm.mjs exec electron-vite build` | 成功（rolldown 统计输出正常） | 0 |
| 10 | 独立化默认静态扫描（等价） | `git grep --no-index --exclude-standard -I -i -l -E '<reference path regex>' -- Start-M0.ps1 env-m0.ps1 plugins` + `desktop`（排除 `*.md`） | 根目录无命中；desktop 无命中（`referencePathHits=[]`） | 无命中（按脚本应退出 0；grep 空结果返回 1） |
| 11 | 独立化严格扫描（等价） | `git grep ... '/opt/openagent/hermes-(src|site)|acp_adapter[.]entry' -- 'src/main/ai/taskWorkbench/*.ts' ':!__tests__'` | 命中 `src/main/ai/taskWorkbench/wslHermesSandbox.ts`、`src/main/ai/taskWorkbench/wslHermesTransport.ts` | 有命中（按脚本应退出 2） |
| 12 | M1 独立校验器 | `node m1/verify.mjs` | 输出 27 条历史结果表；退出 0 | 0 |

说明：`pnpm.mjs exec oxlint` 需要从 `desktop/` 目录执行；直接 `node .../pnpm.mjs oxlint` 会报模块不存在（已纠正）。`desktop` 全量 lint 耗时约 70–88 秒；`electron-vite build` 约 21 秒（不含类型检查）。

## 2. 测试覆盖范围说明

### 2.1 主进程聚焦测试包含

- `taskWorkbenchService.test.ts`（33 tests）：编排、纠正、审批、恢复等。
- `commitGate.test.ts`（21 tests）：候选/输入/目标变化、旧批准重放、并发、磁盘满、临时文件。
- `taskEventStore.test.ts`（14 tests）：幂等、缺号、乱序、终态、重建。
- `reportValidator.test.ts`（28 tests）：漏行/重复/来源错/已完成/无来源/多复选框/乱序/空报告/额外文件/输入变化/中文文件名等。
- `workspaceIsolation.test.ts`（9 tests）、`workspaceMemory.test.ts`（4 tests）、`readonlyMcp.test.ts`（8 tests）、`readonlyMcpStdio.test.ts`（1 test）、`taskPluginBridge.test.ts`（3 tests）。
- `plugins/__tests__/pluginRuntime.test.ts`（10 tests）：样例插件、Worker/CLI、UI/theme。
- `runtime/acp/__tests__/taskAcpBridge.test.ts`（11 tests）。
- 跳过：`wslHermesSandbox.test.ts`（5，条件启用真实 WSL）、`wslHermesTransport.manual.test.ts`（4）、`taskWorkbench.process.manual.test.ts`（2）。

### 2.2 渲染层聚焦测试包含

- `taskWorkbench.test.tsx`（25）、`taskWorkbenchChatLayout.test.tsx`（19）、`taskWorkbenchInteractions.test.tsx`（14）、`taskWorkspacePolling.test.tsx`（1）、`WorkspaceMemoryDialog.test.tsx`（2）、`OpenAgentPluginsPage.test.tsx`（6）。

### 2.3 共享层

- `src/shared/ai/__tests__/taskWorkbench.test.ts`（9 tests）：状态机/reducer/事件应用。

## 3. 既有历史测试/证据（本轮未复跑）

以下为项目文档与证据目录记录的历史验证，本轮仅确认文件存在/可解析，不重新计算为“本轮通过”：

| 项 | 历史记录 | 证据 |
|---|---|---|
| v0.2 增量聚焦套件 | 398 项聚焦测试（含 WSL 条件） | `handoff/PROGRESS-v0.2.md` |
| 真实 WSL/Hermes 集成 | 4 项通过（WorkBuddy 网关模型），真实进程控制 2 项通过 | `handoff/PROGRESS-v0.2.md`、`handoff/evidence/T15-A06-process.json` |
| 真实 Electron + WorkBuddy 网关模型连续三轮 | 1 passed（1.2m） | `handoff/status/T15.md`、`handoff/evidence/T15-workbuddy-*.png` |
| 真实重启重批 | 1 passed（51.1s / 1.2m 等不同记录） | `handoff/status/T25.md`、`handoff/evidence/T25-wb-restart-*.png` |
| 真实提交点崩溃恢复 | 9 项 Electron 场景（2.9 分钟） | `handoff/evidence/T15-A07-*-post-crash.json`、`T25-review.png` |
| 插件桥压力 | 13 项通过，6 并发 × 1000 轮，115.49s | `handoff/PROGRESS-v0.2.md`、`.m0/bridge-soak2.log` |
| 主题性能 | 5 个主题各 60 帧，阈值 fps≥30、P95<100ms | `handoff/evidence/T15-T21-performance.json` |
| 历史构建回归 | 主进程 118 passed / 8 skipped；共享 9；渲染 93；真实 Hermes 双轮 2.1m；真实重启 1.2m | `handoff/ACCEPTANCE.md` |
| M1 27 条结果 | pass 5 / no-write 4 / fail 8 / failure 8 / timeout 2；含探测与故障注入，不可当作成功率 | `handoff/baseline.json`、`m1/results.json`、`node m1/verify.mjs` 输出 |

**证据文件可解析性（本轮验证）**：
- `T15-A06-process.json`：4 个 case（stop_during_session_creation/stop_during_tool_execution/stop_while_awaiting_approval 均为 `cancelled`；real_process_kill 为 `failed/process_exited`），`remainingProcesses=0`、`reportWritten=false`。
- `T15-A07-after_intent/temp_written/before_rename/after_rename-post-crash.json` 存在。
- `T15-T21-performance.json` 含 5 个主题（aurora/liquid-glass/soft-particles/retro-grain/scifi-cursor），存在。

## 4. 本轮未覆盖/受阻

| 类别 | 内容 | 原因 |
|---|---|---|
| 真实闭环 | 真实 Electron GUI、真实 WSL Hermes、本地 Qwen、WorkBuddy 网关 | 本轮为审计基线，不启动窗口、不访问外部服务；历史证据不能替代本轮复跑 |
| 全量单测 | `pnpm test`（3242 个测试文件） | 时间/成本超出 Phase 0 审计范围；未运行不能声称全量通过 |
| Electron E2E | `tests/e2e/smoke/*`（含 taskWorkbench/plugins/readonlyMcp/disabled/real/visual/commitCrash） | 需要 Electron 显示环境与测试配置；本轮未执行 |
| PowerShell 脚本 | `scripts/Test-Independence.ps1`、`scripts/Test-WorkbenchEvidence.ps1` | 脚本要求 PowerShell 7.0；当前系统只有 5.1。已用 Git grep 复现独立化静态扫描；证据校验未跑 |
| WSL 真实测试 | `wslHermesSandbox.test.ts`、`wslHermesTransport.manual.test.ts`、`taskWorkbench.process.manual.test.ts` | 条件启用且需要 WSL 环境；测试中被 skipped |
| 上游参考项目测试 | Cherry 3580、Hermes 9777、DSH 2692 个测试文件 | 未运行；仅核对结构/许可证/版本 |
| 干净独立部署 | 无外置 Hermes / 无 `.m0` 缓存的全新机器 | 历史有 `.m0/standalone-01` 离线构建回放记录，但非本轮，且严格独立检查仍失败 |
| 覆盖统计 | 本轮未采集 vitest coverage / 生产构建包体 / 内存基线 | 不在本轮执行范围；仅有历史主题性能采样 |

## 5. 基线判定

- **可复现的通过项**：主进程聚焦、渲染层聚焦、共享契约、全量 lint 0/0、三组 typecheck 0、生产构建 0、独立化默认静态扫描无引用命中、M1 verify.mjs 0。
- **可复现的失败/未通过项**：独立化严格扫描仍命中 `wslHermesSandbox.ts`/`wslHermesTransport.ts`（外置 Hermes 路径）；PowerShell 脚本因版本无法执行（环境阻塞）。
- **不能宣称**：全量测试通过、真实 Electron/WSL/网关通过、独立部署通过、正式发布就绪。
- 后续每轮应至少运行：受影响聚焦测试 + 三组 typecheck + lint（变更范围）+ build；涉及真实执行器/UI 的改动另外运行对应 Electron/WSL 测试并记录证据，不能以回放替代真实验收。
