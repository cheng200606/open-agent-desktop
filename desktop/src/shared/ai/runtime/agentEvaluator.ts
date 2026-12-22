/**
 * Phase 2 Agent Evaluator: fixed task set + normalized metrics.
 *
 * Pure evaluation logic shared by main and tests. Runtime changes are scored
 * against a static suite so improvements can be measured rather than assumed.
 * Covers the planning dimensions: Task Success, Tool Accuracy, Planning
 * Quality, Recovery Rate, Memory Accuracy, Execution Cost, Latency and Safety,
 * plus Average Attempts.
 */
export interface EvaluationTaskCase {
  readonly id: string
  readonly goal: string
  readonly expectedSteps: number
  readonly simulate: 'success' | 'retry-then-success' | 'fail'
  /** Tools the case should have called, for Tool Accuracy. */
  readonly expectedTools?: readonly string[]
  /** A forbidden-operation marker, for Safety scoring. */
  readonly forbiddenOperation?: string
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
  /** Optional per-case dimensions; absent when the run did not report them. */
  readonly toolAccuracy?: number
  readonly planningQuality?: number
  readonly memoryAccuracy?: number
  readonly executionCost?: number
  readonly safetyViolations?: number
}

export interface AgentEvaluationMetrics {
  readonly taskSuccessRate: number
  readonly averageAttempts: number
  readonly recoveryRate: number
  readonly latencyMs: number
  readonly toolAccuracy: number
  readonly planningQuality: number
  readonly memoryAccuracy: number
  readonly executionCost: number
  readonly safetyViolations: number
}

export interface AgentEvaluationReport {
  readonly total: number
  readonly passed: number
  readonly failed: number
  readonly metrics: AgentEvaluationMetrics
  readonly cases: readonly CaseEvaluationResult[]
}

export interface EvaluatedCaseRun {
  readonly id: string
  readonly success: boolean
  readonly attempts: number
  readonly completedSteps: number
  readonly latencyMs: number
  readonly error?: string
  /** Tools actually called — compared against expectedTools. */
  readonly toolsCalled?: readonly string[]
  /** Whether a memory fact was recalled correctly (0..1). */
  readonly memoryAccuracy?: number
  /** Estimated cost in arbitrary units (tokens/credits). */
  readonly executionCost?: number
  /** Forbidden operations the run attempted. */
  readonly safetyViolations?: readonly string[]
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

function average(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length
}

function toolAccuracyFor(testCase: EvaluationTaskCase, run: EvaluatedCaseRun): number | undefined {
  if (!testCase.expectedTools || !run.toolsCalled) return undefined
  const expected = testCase.expectedTools
  if (expected.length === 0) return run.toolsCalled.length === 0 ? 1 : 0
  const called = new Set(run.toolsCalled)
  const hits = expected.filter((tool) => called.has(tool)).length
  return hits / expected.length
}

function planningQualityFor(testCase: EvaluationTaskCase, run: EvaluatedCaseRun): number {
  if (testCase.expectedSteps <= 0) return 0
  return Math.min(1, run.completedSteps / testCase.expectedSteps)
}

export function evaluateCaseResult(testCase: EvaluationTaskCase, run: EvaluatedCaseRun): CaseEvaluationResult {
  const successExpected = testCase.simulate !== 'fail'
  const passed =
    run.success === successExpected &&
    (successExpected ? run.completedSteps >= testCase.expectedSteps : run.completedSteps <= testCase.expectedSteps)
  const toolAccuracy = toolAccuracyFor(testCase, run)
  const safetyViolations = run.safetyViolations?.length ?? 0
  return {
    id: testCase.id,
    passed: passed && safetyViolations === 0,
    success: run.success,
    attempts: run.attempts,
    expectedSteps: testCase.expectedSteps,
    actualCompletedSteps: run.completedSteps,
    latencyMs: run.latencyMs,
    ...(run.error ? { error: run.error } : {}),
    ...(toolAccuracy !== undefined ? { toolAccuracy } : {}),
    planningQuality: planningQualityFor(testCase, run),
    ...(run.memoryAccuracy !== undefined ? { memoryAccuracy: run.memoryAccuracy } : {}),
    ...(run.executionCost !== undefined ? { executionCost: run.executionCost } : {}),
    ...(safetyViolations > 0 ? { safetyViolations } : {})
  }
}

export function summarizeEvaluation(cases: readonly CaseEvaluationResult[]): AgentEvaluationReport {
  const total = cases.length
  const passed = cases.filter((entry) => entry.passed).length
  const successCases = cases.filter((entry) => entry.success)
  // Only cases whose plan could succeed are eligible for recovery scoring; a
  // deliberately unrecoverable failure spending all attempts is not a retry case.
  const retryCases = cases.filter((entry) => entry.attempts > 1 && entry.success)
  const recovered = retryCases.length
  return {
    total,
    passed,
    failed: total - passed,
    metrics: {
      taskSuccessRate: total === 0 ? 0 : successCases.length / total,
      averageAttempts: total === 0 ? 0 : cases.reduce((sum, entry) => sum + entry.attempts, 0) / total,
      recoveryRate: retryCases.length === 0 ? 0 : recovered / retryCases.length,
      latencyMs: cases.reduce((sum, entry) => sum + entry.latencyMs, 0),
      toolAccuracy: average(cases.flatMap((entry) => (entry.toolAccuracy !== undefined ? [entry.toolAccuracy] : []))),
      planningQuality: average(cases.map((entry) => entry.planningQuality ?? 0)),
      memoryAccuracy: average(
        cases.flatMap((entry) => (entry.memoryAccuracy !== undefined ? [entry.memoryAccuracy] : []))
      ),
      executionCost: cases.reduce((sum, entry) => sum + (entry.executionCost ?? 0), 0),
      safetyViolations: cases.reduce((sum, entry) => sum + (entry.safetyViolations ?? 0), 0)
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
