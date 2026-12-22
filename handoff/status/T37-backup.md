# T37 · AgentRuntime 数据备份 / 校验 / 还原（离线单文件）

2026-12-22，Windows 内部验证版。补齐 Phase 2 持久化数据的数据安全闭环：把 `<tasksDir>/<taskId>/{task.json,events.jsonl}` 打包成一个可校验的离线 JSON 备份，并在需要时安全还原到目标目录。本轮只交付可单测的主进程模块，不新增 IPC/UI/CLI 入口，也不改动既有任务存储逻辑。

## 变更文件

- `desktop/src/main/ai/runtime/agentDataBackup.ts`：新建。导出 `AGENT_BACKUP_FORMAT`（`openagent-backup`）、`AGENT_BACKUP_VERSION`（`1`）、`isSafeAgentTaskId`、`createAgentDataBackup`、`verifyAgentDataBackup`、`restoreAgentDataBackup` 及全部结果类型。
- `desktop/src/main/ai/runtime/__tests__/agentDataBackup.test.ts`：新建，12 项 vitest 用例。
- `handoff/status/T37-backup.md`：本状态页。

未修改 `agentTaskStore.ts` 或其它既有文件。

## 备份格式（v1）

```json
{
  "format": "openagent-backup",
  "version": 1,
  "createdAt": "2026-12-22T08:00:00.000Z",
  "appVersion": "0.1.0",
  "tasks": [{ "id": "task-a", "task": { "...": "AgentTaskRecord" }, "eventsText": "...jsonl..." }],
  "manifest": { "taskCount": 2, "fileCount": 3, "sha256": "<64 hex>" }
}
```

- `sha256` 对规范化任务载荷 `tasks.map(({id, task, eventsText}) => ({id, task, eventsText: eventsText ?? null}))` 的 JSON 计算；任一字节改动都会导致校验失败。
- `fileCount` 按每任务 1 个 `task.json` + 存在 `events.jsonl` 时再加 1 统计。

## 公开 API 与行为

### `createAgentDataBackup({ tasksDir, destinationFile, now?, appVersion? })`

- 仅白名单读取每个任务目录下的 `task.json` 与可选 `events.jsonl`；只接受单链接普通文件（`lstat` 后拒绝符号链接 / junction / 硬链接 `nlink !== 1` / 非文件）。
- 跳过并报告：非法任务 id、非普通目录项、缺失或损坏 JSON、`id` 与目录名不一致或不符合快照契约的 `task.json`、以及含链接文件的 `events.jsonl`（原因写入返回值的 `skipped`）。
- 目标路径解析符号链接后再做包含判断，备份文件不允许写进 `tasksDir`（含其子目录），否则抛错。
- 临时文件 + `rename` 原子写出，`mode 0o600`。
- 返回 `{ destinationFile, taskCount, fileCount, sha256, skipped: [{id, reason}] }`。

### `verifyAgentDataBackup(filePath)`

- 永不抛错，返回 `{ ok, errors, summary? }`。校验：可读普通文件、合法 JSON、`format`/`version`、`createdAt` 字符串、`tasks` 数组、每个任务 id 安全且唯一、任务对象符合快照契约、`eventsText` 为字符串、`manifest` 的 `sha256`/`taskCount`/`fileCount` 与内容一致。

### `restoreAgentDataBackup({ backupFile, tasksDir, existing?: 'skip' | 'overwrite', dryRun? })`

- 默认 `existing: 'skip'`：已存在的任务目录原样保留并记入 `skipped`。
- 校验失败时直接返回 `ok: false`、`restored: []`，不创建目标目录、不写任何文件。
- 任务 id 再次做白名单校验，并校验目标路径不越出 `tasksDir`；目标是符号链接/junction/非目录时该项 `failed`。
- `overwrite` 模式写入前检查既有 `task.json`/`events.jsonl` 是否为单链接普通文件；若备份中该任务没有 `eventsText`，会删除旧 `events.jsonl`，避免过期日志残留。
- 写入采用临时文件 + `rename`；某项失败时回滚该任务目录（新建目录整体移除；覆盖场景恢复旧 `task.json` / 旧 `events.jsonl`），不留下 `.tmp` 文件。
- `dryRun: true` 时只计算 `restored/skipped/failed`，不落盘（`tasksDir` 不存在也不会创建）。
- 返回 `{ ok, dryRun, restored, skipped, failed: [{id, error}], errors }`。

## 真实运行的验证

项目根目录 PowerShell 7：

```powershell
cd "D:\ProfessionalSoftware\Project\Open Agent Desktop"
. .\env-m0.ps1
pnpm exec oxfmt --write src/main/ai/runtime/agentDataBackup.ts src/main/ai/runtime/__tests__/agentDataBackup.test.ts
pnpm exec vitest run src/main/ai/runtime/__tests__/agentDataBackup.test.ts
pnpm exec oxlint src/main/ai/runtime/agentDataBackup.ts src/main/ai/runtime/__tests__/agentDataBackup.test.ts
```

本轮实测结果：

- `agentDataBackup.test.ts`：`12 passed (12)`，约 0.2s。
- `oxlint`：0 warnings / 0 errors；`oxfmt` 已格式化。
- `pnpm typecheck:node`、`pnpm typecheck:web`：退出码 0（全量包含本文件）。
- 覆盖场景：往返（含 `events.jsonl` 与无日志任务）、损坏/缺失/错 id/非法目录名跳过报告、目标在 `tasksDir` 内被拒、硬链接任务文件不跟随、缺失/目录/非法 JSON、篡改校验和、错误 format/version、计数不一致、含 `../evil`/`CON` 的恶意 id 被拒且不落盘、默认跳过既有任务、`dryRun` 不写盘、`overwrite` 覆盖并清理过期 events、拒绝覆盖硬链接目标、模拟第二次 `rename` 失败后旧文件完整回滚且无 `.tmp` 残留。

## 限制与假设

- 未接入 IPC / UI / 定时自动备份；目前是库级能力，调用方式由后续任务或手工脚本决定。
- 未实现加密与压缩；备份文件含完整任务目标与结果文本，应与任务数据同等保护。
- 回滚测试通过 `vi.mock('node:fs')` 注入一次 `renameSync` 失败来触发；未做真实断电/磁盘满实验。
- `restore` 在 `tasksDir` 不存在且非 `dryRun` 时会自动创建该目录；若 `tasksDir` 存在但是符号链接或非目录则直接失败。