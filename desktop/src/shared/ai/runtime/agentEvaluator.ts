/**
 * Phase 2 Agent Evaluator: fixed task set + normalized metrics.
 *
 * Pure evaluation logic shared by main and tests. Runtime changes are scored
 * against a static suite so improvements can be measured rather than assumed.
 */
export interface EvaluationTaskCase {
  readonly id: string
  readonly goal: string
  readonly expectedSteps: number
  readonly simulate: 'success' | 'retry-then-success' | 'fail'
}

export interface CaseEvaluationResult {
  readonly id: string
  readonly passed: boolean
  readonly success: boolean
  readonly attempts: number
  readonly expectedSteps: number
  readonly actualCompletedSteps: number
  readonly latencyMs: number
  readonly error?: string
}

export interface AgentEvaluationReport {
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly metrics: {
    readonly taskSuccessRate: number
    readonly averageAttempts: number
    readonly recoveryRate: number
    readonly latencyMs: number
  }
  readonly cases: readonly CaseEvaluationResult[]
}

export interface EvaluatedCaseRun {
  readonly id: string
  readonly success: boolean
  readonly attempts: number
  readonly completedSteps: number
  readonly latencyMs: number
  readonly error?: string
}

export interface AgentEvaluatorOptions {
  readonly suite: readonly EvaluationTaskCase[]
  readonly runCase: (testCase: EvaluationTaskCase) => Promise<EvaluatedCaseRun>
}

/**
 * Default fixed suite for the Phase 2 runtime smoke benchmark.
 * Kept deterministic so before/after runtime comparisons are meaningful.
 */
export const DEFAULT_AGENT_EVAL_SUITE: readonly EvaluationTaskCase[] = [
  { id: 'single-step-success', goal: 'Summarize one file', expectedSteps: 1, simulate: 'success' },
  { id: 'multi-step-success', goal: 'Summarize and verify three files', expectedSteps: 3, simulate: 'success' },
  {
    id: 'retry-recovery',
    goal: 'Recover from a transient tool failure',
    expectedSteps: 1,
    simulate: 'retry-then-success'
  },
  { id: 'terminal-failure', goal: 'Fail cleanly when work is invalid', expectedSteps: 1, simulate: 'fail' }
]

export function evaluateCaseResult(testCase: EvaluationTaskCase, run: EvaluatedCaseRun): CaseEvaluationResult {
  const successExpected = testCase.simulate !== 'fail'
  const passed =
    run.success === successExpected &&
    (successExpected ? run.completedSteps >= testCase.expectedSteps : run.completedSteps <= testCase.expectedSteps)
  return {
    id: testCase.id,
    passed,
    success: run.success,
    attempts: run.attempts,
    expectedSteps: testCase.expectedSteps,
    actualCompletedSteps: run.completedSteps,
    latencyMs: run.latencyMs,
    ...(run.error ? { error: run.error } : {})
  }
}

export function summarizeEvaluation(cases: readonly CaseEvaluationResult[]): AgentEvaluationReport {
  const total = cases.length
  const passed = cases.filter((entry) => entry.passed).length
  const successCases = cases.filter((entry) => entry.success)
  const retryCases = cases.filter((entry) => entry.attempts > 1)
  const recovered = retryCases.filter((entry) => entry.success).length
  return {
    total,
    passed,
    failed: total - passed,
    metrics: {
      taskSuccessRate: total === 0 ? 0 : successCases.length / total,
      averageAttempts: total === 0 ? 0 : cases.reduce((sum, entry) => sum + entry.attempts, 0) / total,
      recoveryRate: retryCases.length === 0 ? 0 : recovered / retryCases.length,
      latencyMs: cases.reduce((sum, entry) => sum + entry.latencyMs, 0)
    },
    cases
  }
}

export class AgentEvaluator {
  constructor(private readonly options: AgentEvaluatorOptions) {}

  async evaluate(): Promise<AgentEvaluationReport> {
    const cases: CaseEvaluationResult[] = []
    for (const testCase of this.options.suite) {
      const startedAt = Date.now()
      try {
        const run = await this.options.runCase(testCase)
        cases.push(evaluateCaseResult(testCase, run))
      } catch (error) {
        cases.push(
          evaluateCaseResult(testCase, {
            id: testCase.id,
            success: false,
            attempts: 0,
            completedSteps: 0,
            latencyMs: Date.now() - startedAt,
            error: error instanceof Error ? error.message : String(error)
          })
        )
      }
    }
    return summarizeEvaluation(cases)
  }
}
