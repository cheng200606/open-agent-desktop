# T38 · Core 工具派发统一权限闸门

2026-12-22，Windows 内部验证版。把 Phase 1 的统一风险模型真正接到 `dispatchCoreTool` 上：每次核心工具派发先经过权限评估，`forbid` 永远拒绝，`auto` 放行，`ask` 交给可选审批处理器，没有处理器时拒绝而不是默认执行。沿用既有 `permissionRiskModel.ts`，不改其判定规则。

## 变更文件

- `desktop/src/shared/ai/core/contracts.ts`：`OpenAgentToolDescriptor` 新增可选 `riskCategory?: string`、`requiresApproval?: boolean`；`OpenAgentToolResult` 新增可选 `denied?: boolean`。
- `desktop/src/shared/ai/core/toolDispatcher.ts`：`dispatch(name, input, options)` 新增可选 `authorize(descriptor, input) => { allow, error?, reason? } | Promise<...>`；拒绝时不调用 handler，返回 `{ ok: false, denied: true, error, durationMs }`；`authorize` 抛错按拒绝处理；修复调用方 `signal` 的 `abort` 监听在派发结束后未移除的问题；未传 `authorize` 时行为与之前一致。
- `desktop/src/shared/ai/core/index.ts`：导出 `OpenAgentToolAuthorizationDecision`、`OpenAgentToolAuthorizer` 类型。
- `desktop/src/main/ai/core/permissionGuard.ts`：保留 `evaluateToolPermission` / `isForbiddenCategory` / `approvalModeFor`；新增 `riskInputFromToolDescriptor(descriptor, input?)` 与 `createCorePermissionGate({ onApproval?, onEvent?, generateApprovalId? })`。
- `desktop/src/main/ai/core/singletons.ts`：`dispatchCoreTool` 默认走权限闸门；新增 `setCoreToolApprovalHandler(handler | undefined)`；审批事件通过 `emitCoreEvent('tool.approval.requested' / 'tool.approval.resolved')` 写入 Core 事件总线（`source: 'permissionGate'`）；`resetCoreForTest()` 同时清空审批处理器。
- `desktop/src/main/ai/core/index.ts`：导出 `setCoreToolApprovalHandler` 及权限闸门类型与函数。
- `desktop/src/main/ai/core/__tests__/toolPermission.test.ts`：新建，21 项 vitest 用例。
- `handoff/status/T38-tool-permission.md`：本状态页。

## 风险输入映射

`riskInputFromToolDescriptor(descriptor, input)`：

- `toolName`：描述符名。
- `source`：`computer-use` / `computer_use`（含 `:` 后缀）→ `computer-use`；`mcp` / `mcp:*` / `mcp-*` → `mcp`；`plugin` / `plugin:*` → `plugin`；其余小写原名。
- `readOnly`：`descriptor.readOnly === true`。
- `category`：`descriptor.riskCategory` 优先（小写）；否则 `descriptor.permission` 若命中已知风险类别（`FORBIDDEN_CATEGORIES` / `HIGH_RISK_CATEGORIES`）则采用。
- `command`：从调用输入的 `command` / `cmd` / `script` 字段提取非空字符串，交给同一套危险命令正则检测。

## 闸门决策

`createCorePermissionGate` 的 `authorize(descriptor, input)`：

1. 基于上述映射调用 `assessToolRisk`。
2. 若判定为 `auto` 但描述符 `requiresApproval === true`，升级为 `ask`（原因 `tool requires explicit approval`）。
3. 若判定为 `auto` 但描述符 `risk` 为 `medium` 或 `high`，升级为 `ask`（并提升 level）。
4. `auto` → 允许；`forbid` → 拒绝，错误信息包含 `blocked by permission policy` 与原因（如 `forbidden category: os-format`），审批处理器不会被调用。
5. `ask` → 没有注册 `onApproval` 时直接拒绝（错误信息包含 `requires user approval` 与 `no approval handler is registered`）；有处理器时发出 `requested` 事件，调用处理器（返回布尔值或 `{ approved, reason? }`），签发 `approvalId`，发出 `resolved` 事件；`approved` 为真放行，否则拒绝（错误信息为 `Tool "<name>" was not approved[: reason]`）。
6. 处理器抛错按拒绝处理；事件观察者抛错被吞掉，不影响决策。

## 真实运行的验证

项目根目录 PowerShell 7：

```powershell
cd "D:\ProfessionalSoftware\Project\Open Agent Desktop"
. .\env-m0.ps1
pnpm exec vitest run src/main/ai/core src/main/ipc/handlers/__tests__/openAgentCore.test.ts src/main/ai/runtime/__tests__/agentRuntimePersistence.test.ts
```

本轮实测结果（格式化后已重跑）：

- `main/ai/core` 全部 8 个测试文件（含新增 `toolPermission.test.ts` 21 项）、`openAgentCore.test.ts`、`agentRuntimePersistence.test.ts` 均通过；合并回归（含 runtime/shared/ipc/渲染恢复面板）19 files / 127 passed。
- `oxlint` 对全部改动文件 0 warnings / 0 errors；`oxfmt` 已格式化。
- `pnpm typecheck:node`、`pnpm typecheck:web`：退出码 0。
- 覆盖场景：`authorize` 拒绝不调用 handler、`authorize` 允许并收到描述符与输入、`authorize` 抛错与缺省错误消息、未传 `authorize` 的兼容路径、未知工具不触发 `authorize`、调用方 `AbortSignal` 监听器清理；描述符来源/类别/命令提取；`readOnly` 自动放行；`forbid` 即使有处理器也拒绝且不询问；`ask` 无处理器拒绝；computer-use 只读仍需审批；`requiresApproval` / `risk: medium|high` 升级；只读工具携带 `git push` 命令被升级为 `ask`；处理器批准/拒绝/抛错与事件成对、`approvalId` 一致；事件观察者抛错不影响结果；单例 `dispatchCoreTool` 的无处理器拒绝、处理器批准、拒绝原因、`forbid` 拒绝以及 `resetCoreBridgeForTest()` 后处理器被清空。

## 行为变化与假设

- `dispatchCoreTool` 现在默认带权限闸门。已声明 `readOnly: true` 且无额外风险声明的工具（如插件只读工具、测试里的 `echo_sum`）无需处理器即可执行；未声明 `readOnly` 的工具在未注册审批处理器时会被拒绝并返回 `denied: true, ok: false`。
- 生产中目前只有已启用插件工具通过 `registerCoreTool` 注册；Hermes/ACP 任务路径不受影响。`localToolRuntime.ts` 的本地工具执行器在测试中注册工具时需要声明 `readOnly: true` 或先调用 `setCoreToolApprovalHandler`（现有测试已声明）。
- 审批处理器是进程级单例回调，未与 Cherry 的 `toolApproval` 持久化流程合并；UI 审批入口留作后续工作。
- `requiresApproval` 仅能加严（把 `auto` 升为 `ask`），不能绕过 `forbid` 或降低风险类别。