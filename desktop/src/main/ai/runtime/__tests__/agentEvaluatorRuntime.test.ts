import { describe, expect, it } from 'vitest'

import { runDefaultAgentEvaluation } from '../agentEvaluatorRuntime'

describe('default AgentRuntime evaluation', () => {
  it('produces a passing fixed suite report', async () => {
    const report = await runDefaultAgentEvaluation()
    expect(report.total).toBe(4)
    expect(report.failed).toBe(0)
    expect(report.passed).toBe(4)
    expect(report.metrics.recoveryRate).toBe(0.5)
  })
})
