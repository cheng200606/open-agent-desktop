import { describe, expect, it } from 'vitest'

import {
  AgentEvaluator,
  DEFAULT_AGENT_EVAL_SUITE,
  evaluateCaseResult,
  summarizeEvaluation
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
})
