import { describe, expect, it } from 'vitest'

import {
  attachAgentPlan,
  canRetryAgent,
  canTransitionAgent,
  createAgentTask,
  isAgentTerminal,
  recordAgentAttemptFailure,
  transitionAgentTask,
  updateAgentStep,
  type AgentPlan
} from '../agentTask'

const PLAN: AgentPlan = {
  id: 'plan-1',
  goal: 'summarize',
  createdAt: '2026-12-21T00:00:00.000Z',
  steps: [
    { id: 's1', title: 'read', status: 'pending' },
    { id: 's2', title: 'write', status: 'pending' }
  ]
}

describe('generic Agent Task state machine', () => {
  it('follows the documented transitions and forbids leaving terminal states', () => {
    const task = createAgentTask({ id: 't1', goal: 'do stuff' })
    expect(task.state).toBe('PENDING')
    expect(transitionAgentTask(task, 'PLANNING').record.state).toBe('PLANNING')
    expect(canTransitionAgent('PLANNING', 'RUNNING')).toBe(true)
    expect(canTransitionAgent('RUNNING', 'WAITING_FOR_TOOL')).toBe(true)
    expect(canTransitionAgent('WAITING_FOR_TOOL', 'WAITING_FOR_APPROVAL')).toBe(true)
    expect(canTransitionAgent('WAITING_FOR_APPROVAL', 'RUNNING')).toBe(true)
    expect(canTransitionAgent('RUNNING', 'RETRYING')).toBe(true)
    expect(canTransitionAgent('RETRYING', 'RUNNING')).toBe(true)
    expect(canTransitionAgent('RUNNING', 'PAUSED')).toBe(true)
    expect(canTransitionAgent('PAUSED', 'RUNNING')).toBe(true)
    for (const terminal of ['COMPLETED', 'FAILED', 'CANCELLED'] as const) {
      expect(isAgentTerminal(terminal)).toBe(true)
      expect(transitionAgentTask({ ...task, state: terminal }, 'RUNNING').record.state).toBe(terminal)
    }
  })

  it('attaches a plan, updates step status and emits events', () => {
    const task = attachAgentPlan(createAgentTask({ id: 't1', goal: 'x' }), PLAN)
    expect(task.plan?.steps).toHaveLength(2)
    const updated = updateAgentStep(task, 's1', 'running')
    expect(updated.event).toMatchObject({ type: 'step.updated', stepId: 's1', message: 'running' })
    expect(updated.record.plan?.steps[0]?.status).toBe('running')
    expect(updateAgentStep(updated.record, 'missing', 'completed').record).toBe(updated.record)
  })

  it('counts attempts, records failures and stops retrying at maxAttempts', () => {
    let task = createAgentTask({ id: 't2', goal: 'x', maxAttempts: 2 })
    expect(canRetryAgent(task)).toBe(true)
    task = recordAgentAttemptFailure(task, 'first failure')
    expect(task.attempt).toBe(1)
    expect(task.lastError).toBe('first failure')
    expect(canRetryAgent(task)).toBe(true)
    task = recordAgentAttemptFailure(task, 'second failure')
    expect(task.attempt).toBe(2)
    expect(canRetryAgent(task)).toBe(false)
  })

  it('returns no event for an invalid transition', () => {
    const task = createAgentTask({ id: 't3', goal: 'x' })
    const result = transitionAgentTask(task, 'WAITING_FOR_APPROVAL')
    expect(result.record).toBe(task)
    expect(result.event).toBeUndefined()
  })
})
