# OA-015 Runtime Runner 接通与 Node 26 验收记录

日期：2026-12-22  
环境：Windows x64，Node **v26.15.1**（`.m0/node-v26.15.1-win-x64`，已按 `env-m0.ps1` 约定注入 PATH），pnpm 12.6.0（`npx pnpm@12.6.0`）。  
产物日志：`.m0/logs/`（被 `.gitignore` 忽略，不提交）；本文件为可追踪摘要。

## 本轮代码改动

- `desktop/src/main/ai/runtime/runtimeEvaluationRunner.ts`（新建）：把 OA-015 `EvaluationRunner<HarnessCandidate>` 接到真实 `AgentRuntime` + `AgentEvaluator`。Harness 候选通过实际运行配置生效：`retryPolicy` 设置 `maxAttempts`（bounded/retry/backoff → 3，否则 1）、`taskDecomposition` 控制步骤数、`toolSelection` 为第一步挂 `toolName` 参与 tool accuracy；固定套件 `DEFAULT_AGENT_EVAL_SUITE` 由真实 `AgentRuntime` 执行后产出报告。
- `desktop/src/main/ai/runtime/__tests__/runtimeEvaluationRunner.test.ts`（新建，6 passed）：真实运行时报告标签/suiteHash、重试策略提升成功率、工具选择提升 toolAccuracy、Harness 闭环（evaluate → gate → promote + apply）、默认门禁下 averageAttempts 回归被拒绝、Skill 候选经实验门禁晋级。
- `desktop/src/shared/ai/runtime/selfImprovement.ts`：
  - `evaluateCandidate` 新增可选 `baselineCandidate`（未传时沿用原行为），修复基线/候选同为候选变体的问题；`gate` 透传到 `ExperimentTracker.evaluate`。
  - 移除未使用字段 `now`（typecheck 报错 TS6133）。
- `desktop/src/shared/ai/runtime/experimentTracker.ts`：`evaluate(id, input, gate?)` 支持按次门禁覆盖（默认不变）。
- `desktop/src/shared/ai/runtime/agentEvaluator.ts`：`BenchmarkGateOptions` 新增可选 `maxAttemptIncrease`（默认 0，保持原行为）。
- `desktop/src/shared/ai/runtime/skillVersioning.ts`：修复 `rollback` 的 provenance 参数类型（允许可选 `createdAt`，消除 TS2339）。
- `desktop/scripts/oa015-acceptance.ts`（新建）：可复现验收入口（tsx 执行）。

## 可复现验收

```powershell
# 在仓库根目录，使用 Node 26.15.1：
$env:Path = "$PWD\.m0\node-v26.15.1-win-x64;$env:Path"
cd desktop
node node_modules/tsx/dist/cli.mjs scripts/oa015-acceptance.ts
```

实测结果（`.m0/logs/oa015-acceptance.log`）：

```
PASS observe/diagnose: dominant=rate_limited/model failures=1
PASS hypothesize: harness:rate_limited:1 -> Add bounded retry with backoff and clearer transient-failure guidance
PASS experiment recorded: status=evaluated regressions=[]
PASS measured improvement: baseline=0.5 candidate=0.75
PASS promote with approval: status=promoted applied=harness-v2
PASS rollback: status=rolled_back restored=harness-v1
PASS skill promote via experiment gate: skill=v2 experiment=exp-skill-1
PASS skill rollback: skill=v3 experiment=rolled_back
{"passed":8,"failed":0}
```

## 全量门禁日志（Node 26.15.1）

| 检查 | 命令 | 结果 | 日志 |
|---|---|---|---|
| 全量 oxlint | `node node_modules/oxlint/bin/oxlint --deny-warnings` | 0 errors / 1 warning（warning 在未改动 `AgentTaskModelFields.tsx`，既有问题） | `.m0/logs/oxlint-node26.log` |
| node typecheck | `tsrs --noEmit -p tsconfig.node.json --composite false` | exit 0，0 errors | `.m0/logs/typecheck-node.log` |
| web typecheck | `tsrs --noEmit -p tsconfig.web.json --composite false` | exit 0，0 errors | `.m0/logs/typecheck-web.log` |
| e2e typecheck | `tsrs --noEmit -p tsconfig.e2e.json --composite false` | exit 0，0 errors | `.m0/logs/typecheck-e2e.log` |
| 生产构建 | `CHERRY_RELEASE_JS_ONLY=true electron-vite build` | exit 0，`✓ built in 21.40s` | `.m0/logs/build.log` |
| 聚焦测试（shared） | `vitest run --project shared src/shared/ai/runtime src/shared/ai/core` | 11 files / 94 passed | 实跑输出 |
| 聚焦测试（main） | `vitest run --project main src/main/ai/core ...runtimeEvaluationRunner.test.ts agentEvaluatorRuntime.test.ts agentRuntime.test.ts agentRuntimePersistence.test.ts` | 13 files / 75 passed | 实跑输出 |

## 环境前置说明（非产品代码）

- `.m0/` 为本机隔离运行时（已被 `.gitignore` 忽略）：本轮下载了 Node v26.15.1 并解压到 `.m0/node-v26.15.1-win-x64`；`desktop/node_modules` 来自前期 `pnpm install`（该安装因本机缺 MSVC、`better-sqlite3`/`registry-js` 原生编译失败而未完整完成），本轮补构建了缺失的 workspace 包 `dist/`（agent-runtime-*、remote-protocol、remote-transport、gen-ui-protocol、sandbox、aiCore、provider-registry、ai-sdk-provider、system-speech）后 typecheck/build 才全部为 0 错误。
- `CHERRY_RELEASE_JS_ONLY=true` 跳过 `native/terminal-scope` 的 MSVC 原生编译（本机无 Visual Studio Build Tools）。
- `better-sqlite3` 等原生模块未编译成功；本轮验证的 shared/core/runtime 测试与 build 不依赖这些原生模块。

## 未验证 / 残留缺口

- 未做真实 Electron 窗口 E2E、真实 WSL Hermes/网关实测（需要用户授权与外部服务）；`AgentRuntime` 在本闭环中使用确定性 executor 模拟 `simulate` 模式，并未调用真实模型。
- `oxlint --deny-warnings` 全量仍有 1 个既有 warning（`AgentTaskModelFields.tsx` 的 `useMemo` 依赖），未在本轮改动（不属于 OA-015 范围），故全量 lint 未达到 0 warnings。
- Harness `apply`/`rollbackHook` 为回调式，未自动改写真实系统 Prompt/运行配置。
- `desktop/node_modules` 未从零完整安装（原生编译受限），全量 `pnpm run build`（含 `build:agent-runtimes`、utility-process）未在干净环境重跑。
