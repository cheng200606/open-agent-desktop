# T10 验收证据摘要（本机实测）

日期：2026-12-20（UTC+8）
环境：Windows / Node 26.15.1 / pnpm 12.6.0（`env-m0.ps1` 注入）；`desktop/` 分支 `feature/task-workbench` @ `cf5e95e7`（未提交）

## 实际命令与退出码

| 命令（项目根目录，`. .\env-m0.ps1`） | 退出码 | 结果 |
|---|---|---|
| `pnpm exec electron-vite build` | 0 | 生成 `routeTree.gen.ts` 与 `out/main`、`out/preload`、`out/renderer` |
| `pnpm typecheck:node` | 0 | 无错误 |
| `pnpm typecheck:web` | 0 | 无错误 |
| `pnpm exec oxfmt --write <本次改动文件>` | 0 | 40 files formatted |
| `pnpm test:main src/main/ai/taskWorkbench src/main/ai/runtime/acp/__tests__/taskAcpBridge.test.ts` | 0 | 7 files / 93 tests passed |
| `pnpm test:shared src/shared/ai/__tests__/taskWorkbench.test.ts` | 0 | 1 file / 9 tests passed |
| `pnpm test:renderer src/renderer/components/task-workbench src/renderer/components/app/__tests__/Sidebar.test.tsx src/renderer/pages/launchpad/__tests__/LaunchpadPage.test.tsx src/renderer/components/layout/__tests__/TabIcon.test.tsx` | 0 | 5 files / 116 tests passed |
| `pnpm exec playwright test tests/e2e/smoke/taskWorkbench.test.ts --reporter=line` | 0 | 1 passed (20.2s) |

说明：`pnpm exec playwright test` 通过 `tests/e2e/smoke/fixtures/electron.fixture.ts` 启动**真实 Electron 窗口**，使用临时隔离配置目录（`CS_DEV_PROFILE_ROOT` 由 fixture 创建），测试顶层设置 `CS_TASK_WORKBENCH_REPLAY=1`。

## 真实 Electron 冒烟覆盖（`tests/e2e/smoke/taskWorkbench.test.ts`）

1. 全新隔离配置通过 onboarding（英文界面），经侧边栏/启动台打开 `Task Workbench`。
2. 页面显示 `tw-info-banner[data-mode="replay"]`，文案明确为「合成回放模式」。
3. 填写临时工作目录（由测试 `mkdtemp` 创建，含 `a.md`/`b.md`），点击「扫描目录」，摘要显示 `a.md、b.md`。
4. 第一轮任务：进入 `awaitingApproval`，审批对话框显示预览内容；批准前真实目录**无** `report.md`；点击「拒绝写入」→ 状态变为 `rejected`，真实目录仍无 `report.md`。
5. 第二轮任务：进入 `awaitingApproval`，点击「批准写入」→ 状态 `succeeded`，显示 `task-artifact` 与 `artifact-name=report.md`；真实目录 `report.md` 内容逐字节等于黄金三行：
   ```
   a.md: Check invoice 842
   a.md: Review quote 317
   b.md: Schedule demo 625
   ```
   `a.md`/`b.md` 内容与哈希不变。
6. 历史列表保留两条记录（`rejected`、`succeeded`），点击旧记录可回看状态。

截图证据：`handoff/evidence/T10-approval.png`、`handoff/evidence/T10-succeeded.png`。

## 关键实现修正（本轮测试发现）

- 真实运行时创建 `TaskWorkbench\staging` 父目录（`fs.mkdirSync(..., { recursive: true })`）；否则编排器在 `isolation_unverified` 检查时因 staging 父目录不存在而报错。
- `ReplayTaskTransport` 从暂存工作区的 `inputs/` 子目录读取输入（`stageWorkspace` 把只读副本放在 `<staging>/inputs/`），而不是暂存根目录；首次失败表现为「已生成 0 条未完成事项 / 报告未通过校验」。

## 明确边界（不得当作真实验收）

- 该冒烟任务使用的是**进程内确定性回放替身**（`ReplayTaskTransport` + `syntheticTransport: true`），没有调用真实 WorkBuddy 网关、Hermes 或 DSH 进程，没有网络请求。
- 真实执行器文件系统隔离（`confinesToDirectory` / `blocksLinks` / `blocksDirectWrites`）**未验证**，因此真实目录任务在 `taskWorkbenchRuntime.ts` 中默认保持关闭（`mode: 'disabled'`）。
- 未运行真实 stdio MCP server；未跑真实网关连续三轮。