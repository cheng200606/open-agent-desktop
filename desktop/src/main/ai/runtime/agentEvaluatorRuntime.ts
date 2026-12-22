/**
 * Runs the AgentRuntime against the fixed evaluator suite and evaluates archived
 * generic Agent Tasks from their persisted traces.
 * Used to compare runtime behaviour across changes without external services.
 */
import {
  AgentEvaluator,
  DEFAULT_AGENT_EVAL_SUITE,
  evaluateCaseResult,
  hashEvaluationSuite,
  summarizeEvaluation,
  type AgentEvaluationReport,
  type EvaluationTaskCase
} from '@shared/ai/runtime/agentEvaluator'
import type { AgentTaskEvent, AgentTaskRecord } from '@shared/ai/runtime/agentTask'
import { evaluateTrajectory, trajectoryToEvaluatedRun } from '@shared/ai/runtime/trajectoryEvaluator'

import { AgentRuntime, createStaticPlanner } from './agentRuntime'

export interface DefaultAgentEvaluationOptions {
  /** Label carried in the report for version comparison (defaults to the runtime suite id). */
  readonly label?: string
  /** Injectable clock for deterministic report timestamps. */
  readonly now?: () => string
}

export interface PersistedTaskEvaluationInput {
  readonly task: AgentTaskRecord
  readonly events: readonly AgentTaskEvent[]
}

export interface PersistedTaskEvaluationOptions {
  readonly label?: string
  readonly now?: () => string
}

/**
 * Evaluates archived generic Agent Tasks from their persisted trace instead of
 * caller-reported metrics. Each task is scored against itself: a `COMPLETED`
 * task is expected to succeed; a `FAILED`/`CANCELLED` task is expected not to.
 */
export function evaluatePersistedTasks(
  tasks: readonly PersistedTaskEvaluationInput[],
  options: PersistedTaskEvaluationOptions = {}
): AgentEvaluationReport {
  const summaries = tasks.map(({ task, events }) => evaluateTrajectory(task, events))
  const suite: EvaluationTaskCase[] = summaries.map((summary) => ({
    id: summary.taskId,
    goal: summary.goal,
    expectedSteps: summary.expectedSteps,
    simulate: summary.succeeded ? 'success' : 'fail'
  }))
  const cases = suite.map((testCase, index) => {
    const summary = summaries[index]
    const base = trajectoryToEvaluatedRun(summary)
    const run = { ...base, completedSteps: summary.completedSteps + summary.skippedSteps }
    const result = evaluateCaseResult(testCase, run)
    return {
      ...result,
      planningQuality: summary.planningQuality,
      toolAccuracy: summary.toolSuccessRate
    }
  })
  return {
    ...summarizeEvaluation(cases),
    suiteHash: hashEvaluationSuite(suite),
    ...(options.label ? { label: options.label } : {}),
    evaluatedAt: (options.now ?? (() => new Date().toISOString()))()
  }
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
