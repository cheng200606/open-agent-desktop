import { describe, expect, it } from 'vitest'

import type { AgentTaskEvent, AgentTaskRecord } from '@shared/ai/runtime/agentTask'

import { evaluatePersistedTasks, runDefaultAgentEvaluation } from '../agentEvaluatorRuntime'

function task(id: string, state: AgentTaskRecord['state'], overrides: Partial<AgentTaskRecord> = {}): AgentTaskRecord {
  return {
    id,
    goal: `goal ${id}`,
    state,
    attempt: 0,
    maxAttempts: 3,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:05.000Z',
    plan: {
      id: `plan-${id}`,
      goal: `goal ${id}`,
      createdAt: '2026-12-22T00:00:00.000Z',
      steps: [
        { id: 'step-1', title: 'work', toolName: 'read_file', status: state === 'COMPLETED' ? 'completed' : 'failed' }
      ]
    },
    ...overrides
  }
}

const completedEvents: AgentTaskEvent[] = [
  { type: 'state.changed', at: '2026-12-22T00:00:01.000Z', from: 'PENDING', to: 'PLANNING' },
  { type: 'state.changed', at: '2026-12-22T00:00:02.000Z', from: 'PLANNING', to: 'RUNNING' },
  { type: 'step.updated', at: '2026-12-22T00:00:02.000Z', stepId: 'step-1', message: 'running' },
  { type: 'step.updated', at: '2026-12-22T00:00:03.000Z', stepId: 'step-1', message: 'completed' },
  { type: 'state.changed', at: '2026-12-22T00:00:04.000Z', from: 'RUNNING', to: 'COMPLETED' }
]

describe('default AgentRuntime evaluation', () => {
  it('produces a passing fixed suite report', async () => {
    const report = await runDefaultAgentEvaluation()
    expect(report.total).toBe(4)
    expect(report.failed).toBe(0)
    expect(report.passed).toBe(4)
    // Only the retry-recovery case retries and succeeds; recovery rate is 1.
    // Deliberately unrecoverable failures are excluded from the denominator.
    expect(report.metrics.recoveryRate).toBe(1)
    expect(report.suiteHash).toMatch(/^evalsha-[0-9a-f]{8}$/)
    expect(report.label).toBe('agent-runtime')
    expect(report.evaluatedAt).toBeTruthy()
  })

  it('evaluates persisted tasks from their traces, not caller-reported metrics', () => {
    const report = evaluatePersistedTasks(
      [
        { task: task('done', 'COMPLETED'), events: completedEvents },
        { task: task('failed', 'FAILED', { lastError: 'boom' }), events: [] }
      ],
      { label: 'archived', now: () => '2026-12-22T00:00:00.000Z' }
    )
    expect(report.total).toBe(2)
    // The completed task passes; the failed task is expected to fail and so also "passes" its case.
    expect(report.passed).toBe(2)
    expect(report.cases.find((entry) => entry.id === 'done')?.success).toBe(true)
    expect(report.cases.find((entry) => entry.id === 'done')?.toolAccuracy).toBe(1)
    expect(report.cases.find((entry) => entry.id === 'done')?.planningQuality).toBe(1)
    expect(report.cases.find((entry) => entry.id === 'failed')?.success).toBe(false)
    expect(report.metrics.taskSuccessRate).toBe(0.5)
    expect(report.metrics.toolAccuracy).toBe(0.5)
    expect(report.label).toBe('archived')
    expect(report.evaluatedAt).toBe('2026-12-22T00:00:00.000Z')
    expect(report.suiteHash).toMatch(/^evalsha-[0-9a-f]{8}$/)
  })

  it('treats a cancelled task as a non-success case', () => {
    const report = evaluatePersistedTasks([{ task: task('cancelled', 'CANCELLED'), events: [] }])
    expect(report.cases[0]?.success).toBe(false)
    expect(report.metrics.taskSuccessRate).toBe(0)
  })
})
