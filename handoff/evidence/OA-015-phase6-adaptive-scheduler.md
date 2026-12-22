# Phase 6 · 自适应调度器（Harness–Skill–Data–Model 算子选择与预算约束）

日期：2026-12-22  
路线图：[docs/ROADMAP-v2.md](../../docs/ROADMAP-v2.md) Phase 6  
环境：Node **v26.15.1**（`.m0/node-v26.15.1-win-x64`）

## 交付

- `desktop/src/shared/ai/runtime/adaptiveScheduler.ts`（新建）：
  - 四种算子 `AdaptiveOperator = 'harness' | 'skill' | 'data' | 'model'`，`OPERATOR_PROFILES` 定义各算子的 API/时间/显存/安全成本。
  - `candidatesFromFailures(aggregate, { dataCoverage?, modelCapabilityGap? })`：把 OA-012 失败分析的 dominant layer/kind 映射到候选算子（prompt/plan→Harness；tool→Skill；runtime/transient→Harness；model/auth/quota→Harness 快速失败；memory→Skill；approval→Harness；未知→低增益 Harness 探针）；数据覆盖率 <0.8 才加入 Data 算子、模型能力缺口 >0.6 才加入 Model 算子并标记 opt-in。
  - `scoreCandidate(candidate, { lambda, epsilon })`：目标函数 `a* = argmax (E[ΔQ] − λ·R) / (C + ε)`。
  - `constraintViolation(candidate, budget)`：硬约束 API 预算、实验时间、显存、安全等级；Model 算子未显式 opt-in 时直接排除。
  - `scheduleNext(candidates, budget, options)`：返回 `{ selected, score, rank, excluded, rationale }`，无可行候选或分数非正时返回 `stop`（不超预算、不自行提权）。
  - `scheduleFromFailures(...)`：诊断+调度一步完成；`spendBudget(budget, operator)`：不可变地扣减资源。
- `desktop/src/shared/ai/runtime/__tests__/adaptiveScheduler.test.ts`（新建，14 passed）：算子映射、数据/模型候选门槛、目标函数与 lambda、四维硬约束、Model opt-in、排名与 stop、预算扣减。
- 修复既有 lint warning：`renderer/utils/naming.ts` 的 `getProviderDisplayName`/`getProviderDisplayNameById` 新增可选 `language` 参数（显式 `i18n.t(labelKey, { lng })`），`AgentTaskModelFields.tsx` 的 `useMemo` 回调传入 `i18n.language`，使 `exhaustive-deps` 依赖可见 → 全量 `oxlint --deny-warnings` 恢复 **0 errors / 0 warnings**（11745 文件）。

## 验收（Node 26.15.1，实跑）

| 检查 | 结果 |
|---|---|
| `vitest run --project shared .../adaptiveScheduler.test.ts` | 14 passed |
| `vitest run --project shared src/shared/ai/runtime src/shared/ai/core` | 12 files / 108 passed |
| `oxlint --deny-warnings` 全量 | 0 errors / 0 warnings（11745 文件） |
| `tsrs` node / web / e2e typecheck | 全部 exit 0，0 errors |
| `CHERRY_RELEASE_JS_ONLY=true electron-vite build` | 成功（17.05s） |

日志：`.m0/logs/oxlint-phase6-final.log`、`.m0/logs/build-phase6.log`（gitignore，不提交）。

## 限制与假设

- 算子收益/风险为确定性估计（来自失败分析与可配置覆盖率/能力缺口输入），不是模型预测；`scheduleNext` 只负责选择，不执行实验（执行仍由 OA-015 `SelfImprovementEngine` 完成）。
- Model 算子（微调）需显式 `allowModelEvolution` opt-in 且满足显存/安全门槛，默认不选；符合“长期阶段 + 不自行提权”要求。
- 未接 IPC/UI 与持久化；未做真实 sandbox/显存探测（budget 由调用方提供）。
- 调度器与 `SelfImprovementEngine` 的自动串联（schedule→evaluate→promote→spendBudget→下一轮）为后续工作，本轮仅交付可独立验收的选择器与预算约束。

## 下一步

- 把 `scheduleNext` 的输出接到 `SelfImprovementEngine.evaluateCandidate`，形成“按预算连续多轮优化”的驱动循环（含停止条件）。
- Phase 7：Computer Use / 仿真 / 高级环境交互仍待实现；真实 Electron 窗口 E2E 与正式安装包验证仍未完成。
