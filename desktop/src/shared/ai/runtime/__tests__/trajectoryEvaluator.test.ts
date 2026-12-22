import { describe, expect, it } from 'vitest'

import type { AgentTaskEvent, AgentTaskRecord } from '../agentTask'
import { evaluateTrajectory, trajectoryToEvaluatedRun } from '../trajectoryEvaluator'

function makeTask(overrides: Partial<AgentTaskRecord> = {}): AgentTaskRecord {
  return {
    id: 'task-1',
    goal: 'summarize inputs',
    state: 'COMPLETED',
    attempt: 0,
    maxAttempts: 3,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:10.000Z',
    plan: {
      id: 'plan-1',
      goal: 'summarize inputs',
      createdAt: '2026-12-22T00:00:00.000Z',
      steps: [
        { id: 'step-1', title: 'read', toolName: 'read_file', status: 'completed' },
        { id: 'step-2', title: 'summarize', status: 'completed' }
      ]
    },
    result: 'final summary',
    ...overrides
  }
}

const EVENTS: AgentTaskEvent[] = [
  { type: 'state.changed', at: '2026-12-22T00:00:01.000Z', from: 'PENDING', to: 'PLANNING' },
  { type: 'plan.updated', at: '2026-12-22T00:00:01.000Z', message: '2 steps' },
  { type: 'state.changed', at: '2026-12-22T00:00:02.000Z', from: 'PLANNING', to: 'RUNNING' },
  { type: 'step.updated', at: '2026-12-22T00:00:02.000Z', stepId: 'step-1', message: 'running' },
  { type: 'step.updated', at: '2026-12-22T00:00:03.000Z', stepId: 'step-1', message: 'completed' },
  { type: 'step.updated', at: '2026-12-22T00:00:03.000Z', stepId: 'step-2', message: 'running' },
  { type: 'step.updated', at: '2026-12-22T00:00:04.000Z', stepId: 'step-2', message: 'completed' },
  { type: 'state.changed', at: '2026-12-22T00:00:05.000Z', from: 'RUNNING', to: 'COMPLETED' }
]

describe('evaluateTrajectory', () => {
  it('derives step, tool and duration evidence from a successful trace', () => {
    const summary = evaluateTrajectory(makeTask(), EVENTS)
    expect(summary.succeeded).toBe(true)
    expect(summary.cancelled).toBe(false)
    expect(summary.completedSteps).toBe(2)
    expect(summary.expectedSteps).toBe(2)
    expect(summary.failedSteps).toBe(0)
    expect(summary.pendingSteps).toBe(0)
    expect(summary.toolCalls).toEqual([
      { stepId: 'step-1', toolName: 'read_file', status: 'called', at: '2026-12-22T00:00:02.000Z' },
      { stepId: 'step-1', toolName: 'read_file', status: 'completed', at: '2026-12-22T00:00:03.000Z' }
    ])
    expect(summary.toolsCalled).toEqual(['read_file'])
    expect(summary.toolSuccessRate).toBe(1)
    expect(summary.planningQuality).toBe(1)
    expect(summary.durationMs).toBe(3000)
    expect(summary.hasFinalResult).toBe(true)
  })

  it('records failed steps, retries and errors without misreporting success', () => {
    const task = makeTask({ state: 'FAILED', lastError: 'boom', result: undefined })
    const events: AgentTaskEvent[] = [
      ...EVENTS.filter((event) => event.to !== 'COMPLETED'),
      { type: 'retry.scheduled', at: '2026-12-22T00:00:04.000Z', attempt: 1, message: 'boom' },
      { type: 'task.error', at: '2026-12-22T00:00:04.000Z', message: 'boom', attempt: 1 },
      { type: 'state.changed', at: '2026-12-22T00:00:05.000Z', from: 'RUNNING', to: 'FAILED', message: 'boom' }
    ]
    const summary = evaluateTrajectory(
      {
        ...task,
        plan: {
          ...task.plan!,
          steps: task.plan!.steps.map((step, index) => ({
            ...step,
            status: index === 0 ? 'completed' : ('failed' as const)
          }))
        }
      },
      events
    )
    expect(summary.succeeded).toBe(false)
    expect(summary.failedSteps).toBe(1)
    expect(summary.retryCount).toBe(1)
    expect(summary.errorCount).toBe(1)
    expect(summary.lastError).toBe('boom')
    expect(summary.hasFinalResult).toBe(false)
    expect(summary.planningQuality).toBe(0.5)
    expect(summary.recoveryRate).toBe(0)
  })

  it('marks cancellation distinctly and keeps recovery score for retried successes', () => {
    const cancelled = evaluateTrajectory(makeTask({ state: 'CANCELLED', attempt: 0 }), [
      { type: 'state.changed', at: '2026-12-22T00:00:01.000Z', from: 'RUNNING', to: 'CANCELLED' }
    ])
    expect(cancelled.cancelled).toBe(true)
    expect(cancelled.succeeded).toBe(false)
    expect(cancelled.recoveryRate).toBe(0)

    const retried = evaluateTrajectory(makeTask({ attempt: 2 }), EVENTS)
    expect(retried.recoveryRate).toBe(1)
    expect(retried.attempts).toBe(2)
  })

  it('counts approval-requested tool events and handles tasks without events', () => {
    const approval = evaluateTrajectory(makeTask(), [
      { type: 'tool.approval.requested', at: '2026-12-22T00:00:01.000Z', toolName: 'write_file', stepId: 'step-3' }
    ])
    expect(approval.toolCalls).toEqual([
      { stepId: 'step-3', toolName: 'write_file', status: 'approval-requested', at: '2026-12-22T00:00:01.000Z' }
    ])

    const noEvents = evaluateTrajectory(makeTask(), [])
    expect(noEvents.completedSteps).toBe(2)
    expect(noEvents.toolCalls).toEqual([])
    expect(noEvents.planningQuality).toBe(1)
    expect(noEvents.durationMs).toBe(10000)
  })

  it('maps to EvaluatedCaseRun with derived tools and latency', () => {
    const run = trajectoryToEvaluatedRun(evaluateTrajectory(makeTask(), EVENTS))
    expect(run).toMatchObject({
      id: 'task-1',
      success: true,
      attempts: 0,
      completedSteps: 2,
      latencyMs: 3000,
      toolsCalled: ['read_file']
    })
  })
})
