# T36 · Phase 5 只读并行子智能体管理器（最小闭环）

2026-12-22，Windows 内部验证版。为多智能体阶段补齐第一个基础模块：只读并行子智能体管理器。全部为新建文件，不改动任何既有代码，不接入现有任务流程。

## 变更文件

- `desktop/src/shared/ai/runtime/subagent.ts`：纯 TS 契约与纯函数（无 Electron/Node 依赖）。定义 `SubagentStatus`、`SubagentRiskMetadata`、`SubagentSpec`、`SubagentResult`、`SubagentCounts`、`SubagentBatchStatus`、`SubagentBatchResult`，以及 `countSubagentResults(results)` 和 `aggregateSubagentResults(results)`。摘要按输入顺序逐项一行 `[status] id (title): detail`，失败/超时/取消/拒绝始终按真实状态标注，不会写成成功。
- `desktop/src/main/ai/runtime/subagentManager.ts`：`SubagentManager` 编排类。构造注入 `runner({spec, signal}) => Promise<{ok, summary?, error?}>`、`maxConcurrency`（默认 3，最小 1）、`defaultTimeoutMs`（默认 60000，0 表示禁用）、`now`、`generateBatchId`、`onEvent`。
- `desktop/src/main/ai/runtime/__tests__/subagentManager.test.ts`：15 项 vitest 用例。
- `handoff/status/T36-subagents.md`：本状态页。

## 公开 API

- `new SubagentManager(options)`；`runBatch(specs, { signal? }) => Promise<SubagentBatchResult>`；`cancelBatch(batchId) => boolean`。
- `runBatch` 先校验：批次至少 1 项、`id` 去空白后非空且唯一、`goal` 去空白后非空；不合法直接抛错且不调用 runner。输入顺序保留。
- 并发：`min(maxConcurrency, specs.length)` 个 worker 从队列取任务，结果按输入索引写回，因此返回顺序与输入一致。
- 隔离：每个子任务独立 `AbortController` 与独立定时器；超时只中止自己并标记 `timeout`；runner 抛错或返回 `ok:false` 只标记该项 `failed` 并保留 `error`；观察者抛错被吞掉，不影响结果。
- 取消：外部 `signal` 中止或 `cancelBatch(id)` 命中活动批次后，进行中的子任务立即结算为 `cancelled` 并中止其 signal，队列中未开始的标记 `cancelled`（`Batch cancelled before start`），不再启动新任务，批次状态为 `cancelled`；批次结束后从活动表移除，再次 `cancelBatch` 返回 `false`。
- 批次状态：外部中止/取消 → `cancelled`；全部 `completed` → `completed`；没有任何 `completed`（全部失败/超时/拒绝）→ `failed`；其余 → `partial`。
- 只读护栏：用 `@shared/ai/permissionRiskModel` 的 `assessToolRisk({category, toolName, source, readOnly})` 评估 spec 声明的风险元数据，仅 `level === 'low' && approval === 'auto'` 放行；`ask` 与 `forbid` 直接标记 `rejected` 且不调用 runner。这是策略/契约层检查，不是安全沙箱，真实隔离仍取决于 runner 及其可用的工具。
- 清理：每个任务结算时清定时器、移除批次 signal 监听；runBatch 结束移除外部 signal 监听与活动批次记录。
- 事件：`batch.started`、`subagent.started`、`subagent.settled`、`batch.completed`。

## 真实运行的验证

项目根目录 PowerShell 7：

~~~powershell
cd "D:\ProfessionalSoftware\Project\Open Agent Desktop"
. .\env-m0.ps1
pnpm exec oxfmt --write src/shared/ai/runtime/subagent.ts src/main/ai/runtime/subagentManager.ts src/main/ai/runtime/__tests__/subagentManager.test.ts
pnpm exec vitest run src/main/ai/runtime/__tests__/subagentManager.test.ts
pnpm exec oxlint src/shared/ai/runtime/subagent.ts src/main/ai/runtime/subagentManager.ts src/main/ai/runtime/__tests__/subagentManager.test.ts
~~~

结果：oxfmt 完成 3 个文件；vitest `15 passed (15)`，耗时约 0.6s；oxlint 0 warnings / 0 errors。覆盖：并发上限且确实并行、乱序完成仍按输入顺序、超时隔离与 signal 中止、默认超时、外部取消（进行中 + 未开始 + 预先中止）、失败/抛错隔离与 partial、全部失败 failed、forbid 与 ask 拒绝且 runner 未调用、重复 id / 空 goal / 空批次报错、无效与活动 cancelBatch、观察者抛错不影响结果、定时器与监听在结算后清理、聚合摘要确定性。未运行全仓 lint / typecheck（由主控统一执行）。

## 限制与假设

- 未接入产品流程、IPC、UI 或持久化；只是可单测的编排基础模块。
- 只读判断依赖 spec 自报的 `category/toolName/source/readOnly`，不验证 runner 实际是否只读；调用方或未来的 runner 适配层需保证真实只读。
- runner 忽略 abort signal 时，管理器会立即结算 `timeout`/`cancelled` 且不等待其结束，但无法强制终止后台仍在运行的 runner（ACP 只传事件，不能限制外部进程权限）。
- 未开始即被取消的任务不写 `startedAt`，也不触发 `subagent.started`。
- 批次没有任何 `completed` 时一律记 `failed`（包括全部 `rejected` 或全部 `timeout`）；外部中止优先记 `cancelled`。