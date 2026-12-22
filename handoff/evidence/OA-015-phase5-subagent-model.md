# Phase 5 · 只读并行子任务产品接入与真实模型 Harness 验收

日期：2026-12-22  
路线图：[docs/ROADMAP-v2.md](../../docs/ROADMAP-v2.md) Phase 5 / OA-015 真实模型 follow-up  
环境：Node **v26.15.1**（`.m0/node-v26.15.1-win-x64`）+ 已授权的 WorkBuddy 网关 `http://127.0.0.1:8787/v1`（仅合成提示；`deepseek-v4.1-flash`）

## 一、把 subagentManager 接入产品任务流程（只读并行子任务 + 主任务验收）

### 代码

- `desktop/src/main/ai/runtime/subagentTaskRuntime.ts`（新建）：
  - `createSubagentTaskPlanner(items)`：把子智能体条目转为计划步骤（`subagent-<id>`）+ 末尾主任务验收步骤 `main-acceptance`。
  - `createSubagentTaskExecutor(options)`：到达首个子智能体步骤时用 `SubagentManager` 一次性并行执行整批只读子任务（有界并发、单任务超时、取消、只读风险护栏）；每个子步骤取对应结果；`main-acceptance` 步骤运行 `acceptBatch`。
  - `acceptBatch(batch, chat?)`：仅当全部子智能体 `completed` 时主任务通过；否则返回失败与失败子智能体清单（已完成子任务的输出不会被当成整体成功）。可选注入模型做验收摘要；模型失败不阻塞已全部完成的只读工作。
- `desktop/src/main/ai/runtime/agentTaskService.ts`：
  - `AgentTaskRecord.backend` 增加 `subagent`；`AgentTaskStartInput` 增加 `subagentItems`/`maxConcurrency`/`subagentTimeoutMs`；`AgentTaskResumeOptions` 增加 `subagentRunner`（注入用）。
  - `start`/`resume` 支持 `subagent` 后端：未持久化计划时由 `subagentItems` 生成计划；恢复时从持久化计划还原子项（`planItemsFromTask`）；子任务验收可选用模型网关（`gatewayUrl`/`model`，不强制）。
  - `agentTaskStore` 的 `backend` 枚举同步加入 `subagent`；`shared/ipc/schemas/agentTask.ts` 增加 `subagentItems`、`maxConcurrency`、`subagentTimeoutMs` 及 `AgentTaskStartInput` 类型更新。
- `desktop/src/renderer/components/taskWorkbench/AgentTaskRecoveryPanel.tsx`：新任务输入区新增 `subagent` 后端选项与子智能体条目文本域（每行 `标题 | 目标`，`title` 可省略），按 `subagentItems` 校验可提交；`handleStart` 发送 `subagentItems`。
- i18n：18 个 renderer locale 全部新增 `agent_task.subagent` / `agent_task.subagent_hint` / `agent_task.subagent_items`（en/zh-cn/zh-tw 有本地化文案，其余英文回退），保持字典序通过 `scripts/i18n-check.ts`（160334 条翻译校验通过）。

### 测试（实跑，Node 26.15.1）

| 测试 | 结果 |
|---|---|
| `src/main/ai/runtime/__tests__/subagentTask.test.ts`（新建） | **4 passed**：并行只读子任务 + 主任务验收；子任务超时→主任务 FAILED 且不局部验收；无 items 拒绝；持久化与后端记录 |
| `src/main/ai/runtime/__tests__/subagentManager.test.ts`（既有） | 通过（含在下面合并回归） |
| `src/renderer/components/taskWorkbench/__tests__/agentTaskRecoveryPanel.test.tsx` | **11 passed**（新增 subagent 后端解析/提交用例） |
| 合并回归：main（subagentTask/subagentManager/modelHarnessRunner/runtimeEvaluationRunner/agentTaskStoreCrashRecovery/agentTask IPC） | **6 files / 47 passed** |
| shared runtime + core | **11 files / 94 passed** |

## 二、真实模型执行器的 Harness 闭环验收

### 代码

- `desktop/src/main/ai/runtime/modelHarnessRunner.ts`（新建）：
  - `createModelHarnessRunner({ gatewayUrl, model, apiKey?, suite, caseTimeoutMs?, createChat? })`：用真实 `AgentRuntime` + `createModelPlanner` / `createModelStepExecutor` / `createModelReflector` 调 OpenAI 兼容网关（默认 WorkBuddy 网关），Harness 候选通过实际系统提示（retry 指令）与 `maxAttempts` 预算生效；`AgentEvaluator` 产出 8 指标报告与 `suiteHash`。
  - `MODEL_HARNESS_SMALL_SUITE`：2 个合成、低调用量用例。
- `desktop/src/main/ai/runtime/__tests__/modelHarnessRunner.test.ts`（新建，2 passed）：用注入的假 transport 验证真实 planner/executor 流程、Harness 系统提示拼接、retry 候选的 retry 指令与尝试预算。
- `desktop/src/main/ai/runtime/__tests__/modelHarness.manual.test.ts`（新建，gated `RUN_MODEL_HARNESS_ACCEPTANCE=1`）：用 `SelfImprovementEngine` 跑 baseline(fail-fast) vs candidate(bounded retry) 的真实模型评估，记录 ExperimentTracker 实验；未设环境变量时自动 skipped。

### 真实网关验收（实跑）

```
RUN_MODEL_HARNESS_ACCEPTANCE=1 WSL_E2E_GATEWAY=http://127.0.0.1:8787/v1 \
  WSL_E2E_MODEL=deepseek-v4.1-flash CHERRY_RELEASE_JS_ONLY=true \
  npx vitest run --project main src/main/ai/runtime/__tests__/modelHarness.manual.test.ts
→ 1 passed (16.75s)
```

- 仅发送合成提示（“Reply with exactly the word READY.”等），未发送真实用户数据。
- 未设 `RUN_MODEL_HARNESS_ACCEPTANCE` 时：1 skipped（门控生效）。

## 三、全量门禁（Node 26.15.1）

| 检查 | 结果 | 日志 |
|---|---|---|
| `oxlint --deny-warnings` 全量 | 0 errors / 1 warning（既有未改动 `AgentTaskModelFields.tsx`） | `.m0/logs/oxlint-phase5.log` |
| `tsrs` node / web / e2e typecheck | 全部 exit 0，0 errors | 实跑输出 |
| `CHERRY_RELEASE_JS_ONLY=true electron-vite build` | 成功（`✓ built in 20.54s`） | `.m0/logs/build-phase5.log` |
| `scripts/i18n-check.ts` | 通过（160334 条翻译） | 实跑输出 |

## 限制与假设（如实记录）

- 子智能体的默认 runner 为确定性只读摘要器；真实只读工作需由调用方注入 runner（已在 `AgentTaskResumeOptions.subagentRunner` 预留）。`readOnly: true` 是契约标记并经过统一风险模型 `SubagentManager` 检查，**不是安全沙箱**。
- 子智能体只接受只读自动放行的 spec；需要审批/禁止的会被 `SubagentManager` 拒绝并记入结果。
- `modelHarnessRunner` 使用固定小套件（2 个用例）验证真实模型闭环；未做大样本或长时间评测。真实模型的 Harness 提示只作用于系统提示与重试预算，未改写完整运行配置。
- 未跑真实 Electron 窗口 E2E；全量 lint 仍有 1 个既有 warning（未改动文件）。
