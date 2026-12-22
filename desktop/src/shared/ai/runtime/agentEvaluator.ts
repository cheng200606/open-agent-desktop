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
  /** Deterministic fingerprint of the suite that produced this report. */
  readonly suiteHash?: string
  /** Label of the evaluated runtime/version, for comparing reports. */
  readonly label?: string
  /** ISO timestamp when the evaluation finished. */
  readonly evaluatedAt?: string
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
  /** Optional label of the runtime/version under evaluation (e.g. a git SHA). */
  readonly label?: string
  /** Injectable clock for deterministic report timestamps. */
  readonly now?: () => string
}

/** Version of the benchmark report JSON contract. */
export const AGENT_EVAL_REPORT_VERSION = 1

const METRIC_KEYS: readonly (keyof AgentEvaluationMetrics)[] = [
  'taskSuccessRate',
  'averageAttempts',
  'recoveryRate',
  'latencyMs',
  'toolAccuracy',
  'planningQuality',
  'memoryAccuracy',
  'executionCost',
  'safetyViolations'
]

/** Stable JSON with sorted object keys so suite hashing ignores key order. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
}

function fnv1a(input: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** Deterministic fingerprint of the task set; a changed suite invalidates comparisons. */
export function hashEvaluationSuite(suite: readonly EvaluationTaskCase[]): string {
  return `evalsha-${fnv1a(canonicalJson(suite))}`
}

/** Returns human-readable problems with a benchmark suite (empty when valid). */
export function validateEvaluationSuite(suite: readonly EvaluationTaskCase[]): string[] {
  const problems: string[] = []
  if (suite.length === 0) problems.push('benchmark suite is empty')
  const seen = new Set<string>()
  for (const testCase of suite) {
    if (!testCase.id.trim()) problems.push('benchmark case has an empty id')
    else if (seen.has(testCase.id)) problems.push(`duplicate benchmark case id: ${testCase.id}`)
    seen.add(testCase.id)
    if (!testCase.goal.trim()) problems.push(`benchmark case ${testCase.id} has an empty goal`)
    if (!Number.isInteger(testCase.expectedSteps) || testCase.expectedSteps < 0) {
      problems.push(`benchmark case ${testCase.id} has invalid expectedSteps`)
    }
  }
  return problems
}

export interface BenchmarkGateOptions {
  /** Allowed absolute drop in taskSuccessRate before it counts as a regression (default 0). */
  readonly maxSuccessRateDrop?: number
  /** Allowed relative increase in executionCost before it counts as a regression (default 0.25). */
  readonly maxCostIncreaseRatio?: number
  /** Allowed relative increase in latencyMs before it counts as a regression (default 0.25). */
  readonly maxLatencyIncreaseRatio?: number
  /** Allowed absolute increase in averageAttempts before it counts as a regression (default 0). */
  readonly maxAttemptIncrease?: number
}

export interface BenchmarkComparison {
  readonly compatible: boolean
  readonly compatibleReason?: string
  readonly deltas: Partial<Record<keyof AgentEvaluationMetrics, number>>
  readonly regressions: readonly string[]
  readonly improvements: readonly string[]
  /** True only when the candidate can be promoted: compatible and no regressions. */
  readonly promoted: boolean
}

/**
 * Compares a candidate report against a baseline. Promotion is gated:
 * - the suite fingerprint must match (no comparing across task sets);
 * - any new safety violation is a hard failure regardless of other metrics;
 * - taskSuccessRate must not drop beyond the allowed tolerance;
 * - cost, latency and attempts must not grow beyond the allowed tolerance.
 */
export function compareEvaluationReports(
  baseline: AgentEvaluationReport,
  candidate: AgentEvaluationReport,
  options: BenchmarkGateOptions = {}
): BenchmarkComparison {
  const maxSuccessDrop = Math.max(0, options.maxSuccessRateDrop ?? 0)
  const maxCostRatio = Math.max(0, options.maxCostIncreaseRatio ?? 0.25)
  const maxLatencyRatio = Math.max(0, options.maxLatencyIncreaseRatio ?? 0.25)
  const maxAttemptIncrease = Math.max(0, options.maxAttemptIncrease ?? 0)

  const compatible = !baseline.suiteHash || !candidate.suiteHash || baseline.suiteHash === candidate.suiteHash
  const compatibleReason = compatible
    ? undefined
    : `suite mismatch: baseline ${baseline.suiteHash} vs candidate ${candidate.suiteHash}`

  const deltas: Partial<Record<keyof AgentEvaluationMetrics, number>> = {}
  for (const key of METRIC_KEYS) {
    deltas[key] = candidate.metrics[key] - baseline.metrics[key]
  }

  const regressions: string[] = []
  const improvements: string[] = []
  if (!compatible && compatibleReason) regressions.push(compatibleReason)
  if (candidate.metrics.safetyViolations > 0) {
    regressions.push(`candidate has ${candidate.metrics.safetyViolations} safety violation(s)`)
  }
  const successDrop = baseline.metrics.taskSuccessRate - candidate.metrics.taskSuccessRate
  if (successDrop > maxSuccessDrop + 1e-9) {
    regressions.push(`taskSuccessRate dropped by ${successDrop.toFixed(4)}`)
  } else if (successDrop < -1e-9) {
    improvements.push(`taskSuccessRate improved by ${(-successDrop).toFixed(4)}`)
  }
  if (candidate.metrics.executionCost > baseline.metrics.executionCost * (1 + maxCostRatio) + 1e-9) {
    regressions.push(
      `executionCost increased from ${baseline.metrics.executionCost} to ${candidate.metrics.executionCost}`
    )
  }
  if (candidate.metrics.latencyMs > baseline.metrics.latencyMs * (1 + maxLatencyRatio) + 1e-9) {
    regressions.push(`latencyMs increased from ${baseline.metrics.latencyMs} to ${candidate.metrics.latencyMs}`)
  }
  if (candidate.metrics.averageAttempts > baseline.metrics.averageAttempts + maxAttemptIncrease + 1e-9) {
    regressions.push(
      `averageAttempts increased from ${baseline.metrics.averageAttempts} to ${candidate.metrics.averageAttempts}`
    )
  }
  if (candidate.passed > baseline.passed)
    improvements.push(`passed cases improved from ${baseline.passed} to ${candidate.passed}`)
  if (candidate.passed < baseline.passed)
    regressions.push(`passed cases dropped from ${baseline.passed} to ${candidate.passed}`)

  return {
    compatible,
    ...(compatibleReason ? { compatibleReason } : {}),
    deltas,
    regressions,
    improvements,
    promoted: compatible && regressions.length === 0
  }
}

/** Canonical JSON serialization of a report for reproducible storage/diffing. */
export function serializeEvaluationReport(report: AgentEvaluationReport): string {
  return JSON.stringify({
    version: AGENT_EVAL_REPORT_VERSION,
    total: report.total,
    passed: report.passed,
    failed: report.failed,
    metrics: report.metrics,
    ...(report.suiteHash ? { suiteHash: report.suiteHash } : {}),
    ...(report.label ? { label: report.label } : {}),
    ...(report.evaluatedAt ? { evaluatedAt: report.evaluatedAt } : {}),
    cases: report.cases
  })
}

/** Parses a serialized report; returns undefined for malformed or unsupported input. */
export function parseEvaluationReport(raw: string): AgentEvaluationReport | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') return undefined
  const record = parsed as Record<string, unknown>
  if (record.version !== AGENT_EVAL_REPORT_VERSION) return undefined
  const metrics = record.metrics as Record<string, unknown> | undefined
  if (!metrics || typeof metrics !== 'object') return undefined
  for (const key of METRIC_KEYS) {
    if (typeof metrics[key] !== 'number' || !Number.isFinite(metrics[key])) return undefined
  }
  if (typeof record.total !== 'number' || typeof record.passed !== 'number' || typeof record.failed !== 'number')
    return undefined
  if (!Array.isArray(record.cases)) return undefined
  return {
    total: record.total,
    passed: record.passed,
    failed: record.failed,
    metrics: metrics as unknown as AgentEvaluationMetrics,
    cases: record.cases as CaseEvaluationResult[],
    ...(typeof record.suiteHash === 'string' ? { suiteHash: record.suiteHash } : {}),
    ...(typeof record.label === 'string' ? { label: record.label } : {}),
    ...(typeof record.evaluatedAt === 'string' ? { evaluatedAt: record.evaluatedAt } : {})
  }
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
    return {
      ...summarizeEvaluation(cases),
      suiteHash: hashEvaluationSuite(this.options.suite),
      ...(this.options.label ? { label: this.options.label } : {}),
      evaluatedAt: (this.options.now ?? (() => new Date().toISOString()))()
    }
  }
}
