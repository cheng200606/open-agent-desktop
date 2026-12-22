/**
 * Runs the AgentRuntime against the fixed evaluator suite.
 * Used to compare runtime behaviour across changes without external services.
 */
import {
  AgentEvaluator,
  DEFAULT_AGENT_EVAL_SUITE,
  type AgentEvaluationReport,
  type EvaluationTaskCase
} from '@shared/ai/runtime/agentEvaluator'

import { AgentRuntime, createStaticPlanner } from './agentRuntime'

export interface DefaultAgentEvaluationOptions {
  /** Label carried in the report for version comparison (defaults to the runtime suite id). */
  readonly label?: string
  /** Injectable clock for deterministic report timestamps. */
  readonly now?: () => string
}

export async function runDefaultAgentEvaluation(
  suite: readonly EvaluationTaskCase[] = DEFAULT_AGENT_EVAL_SUITE,
  options: DefaultAgentEvaluationOptions = {}
): Promise<AgentEvaluationReport> {
  const evaluator = new AgentEvaluator({
    suite,
    label: options.label ?? 'agent-runtime',
    ...(options.now ? { now: options.now } : {}),
    runCase: async (testCase) => {
      const startedAt = Date.now()
      let calls = 0
      const runtime = new AgentRuntime({
        planner: createStaticPlanner(
          Array.from({ length: testCase.expectedSteps }, (_, index) => ({ title: `step ${index + 1}` }))
        ),
        executor: async () => {
          calls += 1
          if (testCase.simulate === 'fail') return { ok: false, summary: 'simulated failure' }
          if (testCase.simulate === 'retry-then-success' && calls === 1) {
            return { ok: false, summary: 'transient failure' }
          }
          return { ok: true }
        },
        maxAttempts: 3
      })
      const result = await runtime.run(testCase.goal)
      return {
        id: testCase.id,
        success: result.succeeded,
        attempts: result.attempts,
        completedSteps: result.task.plan?.steps.filter((step) => step.status === 'completed').length ?? 0,
        latencyMs: Date.now() - startedAt,
        ...(result.task.lastError ? { error: result.task.lastError } : {})
      }
    }
  })
  return evaluator.evaluate()
}
