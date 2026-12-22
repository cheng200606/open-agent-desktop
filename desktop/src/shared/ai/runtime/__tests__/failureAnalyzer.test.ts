import { describe, expect, it } from 'vitest'

import type { AgentTaskEvent, AgentTaskRecord } from '../agentTask'
import { analyzeFailures, analyzeTaskFailure, analyzeTaskTrace } from '../failureAnalyzer'

function makeTask(overrides: Partial<AgentTaskRecord> = {}): AgentTaskRecord {
  return {
    id: 'task-1',
    goal: 'do work',
    state: 'FAILED',
    attempt: 1,
    maxAttempts: 3,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:05.000Z',
    plan: {
      id: 'plan-1',
      goal: 'do work',
      createdAt: '2026-12-22T00:00:00.000Z',
      steps: [{ id: 'step-1', title: 'read', toolName: 'read_file', status: 'failed' }]
    },
    ...overrides
  }
}

describe('analyzeTaskFailure', () => {
  it('returns undefined for completed tasks', () => {
    expect(analyzeTaskFailure(makeTask({ state: 'COMPLETED' }), [])).toBeUndefined()
  })

  it('classifies an approval denial after a tool approval request', () => {
    const events: AgentTaskEvent[] = [
      { type: 'tool.approval.requested', at: '2026-12-22T00:00:01.000Z', toolName: 'write_file', stepId: 'step-1' },
      { type: 'step.updated', at: '2026-12-22T00:00:02.000Z', stepId: 'step-1', message: 'failed' }
    ]
    const failure = analyzeTaskFailure(makeTask({ lastError: 'Tool "write_file" was not approved' }), events)
    expect(failure).toMatchObject({
      kind: 'approval_denied',
      layer: 'approval',
      failedStepId: 'step-1',
      failedToolName: 'read_file'
    })
  })

  it('maps error categories to failure kinds and layers', () => {
    const cases: [string, string, string][] = [
      ['HTTP 429 rate limit exceeded', 'rate_limited', 'model'],
      ['HTTP 401 unauthorized', 'auth', 'model'],
      ['insufficient quota', 'quota', 'model'],
      ['context length exceeded maximum tokens', 'context_length', 'prompt'],
      ['network connection reset econnreset', 'transient', 'runtime'],
      ['MCP timeout while calling server', 'transient', 'runtime'],
      ['tool foo failed', 'tool_failed', 'tool']
    ]
    for (const [error, kind, layer] of cases) {
      const failure = analyzeTaskFailure(makeTask({ lastError: error }), [])
      expect(failure, error).toMatchObject({ kind, layer })
    }
  })

  it('uses explicit failure events for checkpoint and invalid-plan errors', () => {
    expect(
      analyzeTaskFailure(
        makeTask({ lastError: 'Could not save task checkpoint. Inspect the previous outcome before retrying.' }),
        []
      )
    ).toMatchObject({ kind: 'checkpoint_failed', layer: 'runtime' })
    expect(analyzeTaskFailure(makeTask({ lastError: 'Invalid or duplicate plan steps' }), [])).toMatchObject({
      kind: 'invalid_plan',
      layer: 'prompt'
    })
  })

  it('reports cancelled tasks distinctly and records retry count', () => {
    const events: AgentTaskEvent[] = [
      { type: 'retry.scheduled', at: '2026-12-22T00:00:01.000Z', attempt: 1 },
      { type: 'retry.scheduled', at: '2026-12-22T00:00:02.000Z', attempt: 2 }
    ]
    const cancelled = analyzeTaskFailure(makeTask({ state: 'CANCELLED', lastError: undefined }), events)
    expect(cancelled).toMatchObject({ kind: 'cancelled', layer: 'cancelled', error: 'cancelled', retryCount: 2 })
  })

  it('falls back to unknown when no error text is recorded', () => {
    expect(analyzeTaskFailure(makeTask({ lastError: undefined }), [])).toMatchObject({
      kind: 'unknown',
      layer: 'unknown',
      error: 'task failed without a recorded error'
    })
  })
})

describe('analyzeFailures aggregate', () => {
  it('counts kinds and layers, identifies the dominant failure and recovered retries', () => {
    const inputs = [
      { task: makeTask({ id: 'a', lastError: 'HTTP 429 rate limit exceeded' }), events: [] },
      { task: makeTask({ id: 'b', lastError: 'HTTP 429 rate limit exceeded' }), events: [] },
      { task: makeTask({ id: 'c', lastError: 'context length exceeded maximum tokens' }), events: [] },
      { task: makeTask({ id: 'd', state: 'COMPLETED', attempt: 2 }), events: [] },
      { task: makeTask({ id: 'e', state: 'CANCELLED' }), events: [] }
    ]
    const aggregate = analyzeFailures(inputs)
    expect(aggregate.totalFailures).toBe(4)
    expect(aggregate.describedTotal).toBe(5)
    expect(aggregate.transientRecovered).toBe(1)
    expect(aggregate.byKind[0]).toEqual({ kind: 'rate_limited', count: 2 })
    expect(aggregate.dominantKind).toBe('rate_limited')
    expect(aggregate.dominantLayer).toBe('model')
    expect(aggregate.failures.map((entry) => entry.taskId)).toEqual(['a', 'b', 'c', 'e'])
  })

  it('returns no dominant failure when there are no failures', () => {
    const aggregate = analyzeFailures([{ task: makeTask({ state: 'COMPLETED' }) }])
    expect(aggregate.totalFailures).toBe(0)
    expect(aggregate.dominantKind).toBeUndefined()
    expect(aggregate.dominantLayer).toBeUndefined()
  })

  it('analyzeTaskTrace returns trajectory summary plus failure evidence', () => {
    const trace = analyzeTaskTrace(makeTask({ lastError: 'HTTP 401 unauthorized' }), [
      { type: 'state.changed', at: '2026-12-22T00:00:01.000Z', from: 'RUNNING', to: 'FAILED' }
    ])
    expect(trace.summary.state).toBe('FAILED')
    expect(trace.evidence).toMatchObject({ kind: 'auth', layer: 'model' })
  })
})
