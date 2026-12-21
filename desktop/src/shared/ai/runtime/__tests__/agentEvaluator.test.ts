import { describe, expect, it } from 'vitest'

import { AgentEvaluator, DEFAULT_AGENT_EVAL_SUITE, evaluateCaseResult, summarizeEvaluation } from '../agentEvaluator'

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
