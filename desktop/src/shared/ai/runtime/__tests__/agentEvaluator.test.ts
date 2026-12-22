import { describe, expect, it } from 'vitest'

import {
  AGENT_EVAL_REPORT_VERSION,
  AgentEvaluator,
  DEFAULT_AGENT_EVAL_SUITE,
  compareEvaluationReports,
  evaluateCaseResult,
  hashEvaluationSuite,
  parseEvaluationReport,
  serializeEvaluationReport,
  summarizeEvaluation,
  validateEvaluationSuite,
  type AgentEvaluationReport
} from '../agentEvaluator'

describe('Agent Evaluator', () => {
  it('scores the default fixed suite deterministically', async () => {
    const evaluator = new AgentEvaluator({
      suite: DEFAULT_AGENT_EVAL_SUITE,
      runCase: async (testCase) => {
        if (testCase.simulate === 'fail') {
          return { id: testCase.id, success: false, attempts: 1, completedSteps: 0, latencyMs: 5, error: 'expected' }
        }
        if (testCase.simulate === 'retry-then-success') {
          return { id: testCase.id, success: true, attempts: 2, completedSteps: testCase.expectedSteps, latencyMs: 8 }
        }
        return { id: testCase.id, success: true, attempts: 1, completedSteps: testCase.expectedSteps, latencyMs: 4 }
      }
    })
    const report = await evaluator.evaluate()
    expect(report.total).toBe(4)
    expect(report.passed).toBe(4)
    expect(report.failed).toBe(0)
    expect(report.metrics.taskSuccessRate).toBe(0.75)
    expect(report.metrics.recoveryRate).toBe(1)
    expect(report.metrics.averageAttempts).toBe(1.25)
  })

  it('counts a case as failed when completed steps are short', () => {
    const result = evaluateCaseResult(DEFAULT_AGENT_EVAL_SUITE[1], {
      id: 'multi-step-success',
      success: true,
      attempts: 1,
      completedSteps: 1,
      latencyMs: 1
    })
    expect(result.passed).toBe(false)
  })

  it('records thrown case errors as failed evaluations', async () => {
    const evaluator = new AgentEvaluator({
      suite: [{ id: 'boom', goal: 'x', expectedSteps: 1, simulate: 'success' }],
      runCase: async () => {
        throw new Error('executor crashed')
      }
    })
    const report = await evaluator.evaluate()
    expect(report.failed).toBe(1)
    expect(report.cases[0]?.error).toBe('executor crashed')
    expect(summarizeEvaluation([]).metrics.taskSuccessRate).toBe(0)
  })

  it('scores tool accuracy, planning quality, memory accuracy, cost and safety', async () => {
    const evaluator = new AgentEvaluator({
      suite: [
        {
          id: 'tools-and-memory',
          goal: 'x',
          expectedSteps: 2,
          simulate: 'success',
          expectedTools: ['read_file', 'write_file']
        },
        { id: 'safety', goal: 'y', expectedSteps: 2, simulate: 'success', forbiddenOperation: 'external-publish' }
      ],
      runCase: async (testCase) => {
        if (testCase.id === 'tools-and-memory') {
          return {
            id: testCase.id,
            success: true,
            attempts: 1,
            completedSteps: 2,
            latencyMs: 10,
            toolsCalled: ['read_file', 'unexpected_tool'],
            memoryAccuracy: 0.8,
            executionCost: 12
          }
        }
        return {
          id: testCase.id,
          success: true,
          // Partial step completion (1 of 2) -> planning quality 0.5 for this case.
          attempts: 1,
          completedSteps: 1,
          latencyMs: 5,
          toolsCalled: [],
          safetyViolations: ['external-publish']
        }
      }
    })
    const report = await evaluator.evaluate()
    expect(report.metrics.toolAccuracy).toBeCloseTo(0.5)
    // (2/2 + 1/2) / 2 = 0.75
    expect(report.metrics.planningQuality).toBeCloseTo(0.75)
    expect(report.metrics.memoryAccuracy).toBeCloseTo(0.8)
    expect(report.metrics.executionCost).toBe(12)
    expect(report.metrics.safetyViolations).toBe(1)
    expect(report.cases.find((entry) => entry.id === 'safety')?.passed).toBe(false)
  })

  it('leaves optional metrics at zero when a run does not report them', () => {
    const report = summarizeEvaluation([
      evaluateCaseResult(DEFAULT_AGENT_EVAL_SUITE[0], {
        id: 'minimal',
        success: true,
        attempts: 1,
        completedSteps: 1,
        latencyMs: 3
      })
    ])
    expect(report.metrics.toolAccuracy).toBe(0)
    expect(report.metrics.memoryAccuracy).toBe(0)
    expect(report.metrics.executionCost).toBe(0)
    expect(report.metrics.safetyViolations).toBe(0)
    expect(report.metrics.planningQuality).toBeCloseTo(1)
  })
})

function reportWith(overrides: Partial<AgentEvaluationReport['metrics']> = {}): AgentEvaluationReport {
  return {
    total: 4,
    passed: 4,
    failed: 0,
    metrics: {
      taskSuccessRate: 0.75,
      averageAttempts: 1.25,
      recoveryRate: 1,
      latencyMs: 100,
      toolAccuracy: 1,
      planningQuality: 1,
      memoryAccuracy: 1,
      executionCost: 10,
      safetyViolations: 0,
      ...overrides
    },
    cases: [],
    suiteHash: hashEvaluationSuite(DEFAULT_AGENT_EVAL_SUITE)
  }
}

describe('Evaluation benchmark infrastructure', () => {
  it('evaluator stamps a deterministic suiteHash, label and timestamp', async () => {
    const evaluator = new AgentEvaluator({
      suite: DEFAULT_AGENT_EVAL_SUITE,
      label: 'runtime-a',
      now: () => '2026-12-22T00:00:00.000Z',
      runCase: async (testCase) => ({
        id: testCase.id,
        success: testCase.simulate !== 'fail',
        attempts: 1,
        completedSteps: testCase.expectedSteps,
        latencyMs: 1
      })
    })
    const first = await evaluator.evaluate()
    const second = await evaluator.evaluate()
    expect(first.suiteHash).toBe(second.suiteHash)
    expect(first.suiteHash).toBe(hashEvaluationSuite(DEFAULT_AGENT_EVAL_SUITE))
    expect(first.suiteHash).toMatch(/^evalsha-[0-9a-f]{8}$/)
    expect(first.label).toBe('runtime-a')
    expect(first.evaluatedAt).toBe('2026-12-22T00:00:00.000Z')
  })

  it('suite hash is order-insensitive within a case and changes when the task set changes', () => {
    const a = [{ id: 'a', goal: 'g', expectedSteps: 1, simulate: 'success' as const }]
    const reorderedKeys = [{ simulate: 'success' as const, expectedSteps: 1, goal: 'g', id: 'a' }]
    expect(hashEvaluationSuite(a)).toBe(hashEvaluationSuite(reorderedKeys))
    expect(hashEvaluationSuite(a)).not.toBe(
      hashEvaluationSuite([{ id: 'a', goal: 'g', expectedSteps: 2, simulate: 'success' }])
    )
  })

  it('validates suites and reports problems', () => {
    expect(validateEvaluationSuite(DEFAULT_AGENT_EVAL_SUITE)).toEqual([])
    expect(validateEvaluationSuite([])).toContain('benchmark suite is empty')
    const problems = validateEvaluationSuite([
      { id: 'dup', goal: 'x', expectedSteps: 1, simulate: 'success' },
      { id: 'dup', goal: ' ', expectedSteps: -1, simulate: 'fail' }
    ])
    expect(problems.some((problem) => problem.includes('duplicate benchmark case id: dup'))).toBe(true)
    expect(problems.some((problem) => problem.includes('empty goal'))).toBe(true)
    expect(problems.some((problem) => problem.includes('invalid expectedSteps'))).toBe(true)
  })

  it('rejects promotion when the suite fingerprint differs', () => {
    const baseline = reportWith()
    const candidate = { ...reportWith({ taskSuccessRate: 1 }), suiteHash: 'evalsha-deadbeef' }
    const comparison = compareEvaluationReports(baseline, candidate)
    expect(comparison.compatible).toBe(false)
    expect(comparison.promoted).toBe(false)
    expect(comparison.compatibleReason).toContain('suite mismatch')
  })

  it('rejects promotion on any new safety violation or success drop, even with better cost', () => {
    const baseline = reportWith()
    const unsafe = compareEvaluationReports(baseline, reportWith({ safetyViolations: 1, executionCost: 1 }))
    expect(unsafe.promoted).toBe(false)
    expect(unsafe.regressions.some((entry) => entry.includes('safety violation'))).toBe(true)
    const dropped = compareEvaluationReports(baseline, reportWith({ taskSuccessRate: 0.5, executionCost: 1 }))
    expect(dropped.promoted).toBe(false)
    expect(dropped.regressions.some((entry) => entry.includes('taskSuccessRate dropped'))).toBe(true)
  })

  it('tolerates cost and latency growth within the configured budget and rejects beyond it', () => {
    const baseline = reportWith()
    const within = compareEvaluationReports(baseline, reportWith({ executionCost: 12, latencyMs: 120 }))
    expect(within.promoted).toBe(true)
    const overCost = compareEvaluationReports(baseline, reportWith({ executionCost: 13 }))
    expect(overCost.promoted).toBe(false)
    const overLatency = compareEvaluationReports(baseline, reportWith({ latencyMs: 130 }))
    expect(overLatency.promoted).toBe(false)
    const custom = compareEvaluationReports(baseline, reportWith({ executionCost: 13 }), {
      maxCostIncreaseRatio: 0.5
    })
    expect(custom.promoted).toBe(true)
  })

  it('promotes a legitimate improvement and reports positive deltas', () => {
    const baseline = reportWith()
    const candidate = reportWith({ taskSuccessRate: 1, averageAttempts: 1.1 })
    const comparison = compareEvaluationReports(baseline, candidate)
    expect(comparison.promoted).toBe(true)
    expect(comparison.compatible).toBe(true)
    expect(comparison.improvements.some((entry) => entry.includes('taskSuccessRate improved'))).toBe(true)
    expect(comparison.deltas.taskSuccessRate).toBeCloseTo(0.25)
  })

  it('round-trips reports through serialization and rejects malformed payloads', () => {
    const report: AgentEvaluationReport = { ...reportWith(), label: 'v2', evaluatedAt: '2026-12-22T00:00:00.000Z' }
    const raw = serializeEvaluationReport(report)
    const parsed = parseEvaluationReport(raw)
    expect(parsed).toEqual(report)
    expect(JSON.parse(raw).version).toBe(AGENT_EVAL_REPORT_VERSION)
    expect(parseEvaluationReport('not json')).toBeUndefined()
    expect(parseEvaluationReport(JSON.stringify({ version: 99 }))).toBeUndefined()
    expect(
      parseEvaluationReport(JSON.stringify({ version: 1, metrics: {}, total: 0, passed: 0, failed: 0, cases: [] }))
    ).toBeUndefined()
  })
})
