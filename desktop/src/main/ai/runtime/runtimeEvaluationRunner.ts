/**
 * Wires the OA-015 Self-Improvement `EvaluationRunner` to the real Phase 2
 * `AgentRuntime` + `AgentEvaluator` (OA-011), without any external services.
 *
 * A Harness candidate changes the runtime configuration that is actually
 * executed:
 * - `taskDecomposition` sets the planner step titles/count (`"N steps"` hint);
 * - `retryPolicy` sets the runtime `maxAttempts` budget (bounded/retry => 3, else 1);
 * - `toolSelection` can attach a `toolName` to the first step so tool-accuracy
 *   metrics observe a real runtime step.
 * Both baseline and candidate run the same fixed suite through a real
 * `AgentRuntime`, so the comparison is based on executed behaviour.
 */
import { AgentEvaluator, type AgentEvaluationReport, type EvaluationTaskCase } from '@shared/ai/runtime/agentEvaluator'
import type { AgentPlan, AgentStep } from '@shared/ai/runtime/agentTask'
import type { EvaluationRunInput, EvaluationRunner, HarnessCandidate } from '@shared/ai/runtime/selfImprovement'

import { AgentRuntime } from './agentRuntime'

export interface RuntimeHarnessRunnerOptions {
  readonly suite: readonly EvaluationTaskCase[]
  readonly now?: () => string
  /** Injected per-case executor; defaults to the deterministic simulated executor. */
  readonly executor?: (input: {
    readonly testCase: EvaluationTaskCase
    readonly candidate: HarnessCandidate
    readonly attempt: number
    readonly callIndex: number
  }) => { readonly ok: boolean; readonly summary?: string }
}

function maxAttemptsFor(candidate: HarnessCandidate): number {
  return /bounded|retry|backoff/i.test(candidate.state.retryPolicy) ? 3 : 1
}

function planStepsFor(candidate: HarnessCandidate, testCase: EvaluationTaskCase): Omit<AgentStep, 'status' | 'id'>[] {
  const explicitCount = Number.parseInt(/^\s*(\d+)\s*steps?/i.exec(candidate.state.taskDecomposition)?.[1] ?? '', 10)
  const stepCount = Number.isFinite(explicitCount) ? explicitCount : Math.max(1, testCase.expectedSteps)
  const wantsTool = /tool|precondition|verify/i.test(candidate.state.toolSelection)
  return Array.from({ length: stepCount }, (_, index) => ({
    title: `${candidate.state.taskDecomposition || 'step'} ${index + 1}`,
    ...(wantsTool && index === 0 && testCase.expectedTools?.[0] ? { toolName: testCase.expectedTools[0] } : {})
  }))
}

function makePlan(candidate: HarnessCandidate, testCase: EvaluationTaskCase): AgentPlan {
  return {
    id: `plan-${testCase.id}`,
    goal: testCase.goal,
    createdAt: new Date().toISOString(),
    steps: planStepsFor(candidate, testCase).map((step, index) => ({
      ...step,
      id: `step-${index + 1}`,
      status: 'pending' as const
    }))
  }
}

/**
 * Deterministic default executor mirroring the evaluator suite's `simulate`
 * modes; a Harness retry policy turns one transient failure into a recovery.
 */
function defaultExecutor(input: {
  readonly testCase: EvaluationTaskCase
  readonly candidate: HarnessCandidate
  readonly attempt: number
  readonly callIndex: number
}): { readonly ok: boolean; readonly summary?: string } {
  const { testCase, callIndex } = input
  if (testCase.simulate === 'fail') return { ok: false, summary: 'simulated failure' }
  if (testCase.simulate === 'retry-then-success' && callIndex === 0) {
    return { ok: false, summary: 'transient failure' }
  }
  return { ok: true }
}

/**
 * Creates a runner that executes the evaluator suite through a real
 * `AgentRuntime` configured by the candidate Harness state.
 */
export function createRuntimeHarnessRunner<T extends HarnessCandidate = HarnessCandidate>(
  options: RuntimeHarnessRunnerOptions
): EvaluationRunner<T> {
  return {
    async run(input: EvaluationRunInput<T>): Promise<AgentEvaluationReport> {
      const candidate = input.variant
      const evaluator = new AgentEvaluator({
        suite: options.suite,
        label: input.label,
        ...(options.now ? { now: options.now } : {}),
        runCase: async (testCase) => {
          const startedAt = Date.now()
          let callIndex = 0
          const runtime = new AgentRuntime({
            planner: () => makePlan(candidate, testCase),
            executor: async ({ attempt }) => {
              const outcome = (options.executor ?? defaultExecutor)({
                testCase,
                candidate,
                attempt,
                callIndex
              })
              callIndex += 1
              return outcome
            },
            maxAttempts: maxAttemptsFor(candidate)
          })
          const result = await runtime.run(testCase.goal)
          const completedSteps = result.task.plan?.steps.filter((step) => step.status === 'completed').length ?? 0
          const toolsCalled = result.task.plan?.steps.flatMap((step) => (step.toolName ? [step.toolName] : [])) ?? []
          return {
            id: testCase.id,
            success: result.succeeded,
            attempts: result.attempts,
            completedSteps,
            latencyMs: Date.now() - startedAt,
            ...(result.task.lastError ? { error: result.task.lastError } : {}),
            toolsCalled
          }
        }
      })
      return evaluator.evaluate()
    }
  }
}
