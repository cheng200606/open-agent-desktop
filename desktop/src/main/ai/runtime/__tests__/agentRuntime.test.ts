import { describe, expect, it } from 'vitest'

import { AgentRuntime, createStaticPlanner, type AgentPlanner } from '../agentRuntime'

const okExecutor = async () => ({ ok: true })

describe('AgentRuntime (Phase 2 minimal loop)', () => {
  it('plans, executes all steps and completes', async () => {
    const events: string[] = []
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'read' }, { title: 'write' }]),
      executor: okExecutor,
      onEvent: (event) => events.push(event.type)
    })
    const result = await runtime.run('summarize files')
    expect(result.succeeded).toBe(true)
    expect(result.task.state).toBe('COMPLETED')
    expect(result.task.plan?.steps.map((step) => step.status)).toEqual(['completed', 'completed'])
    expect(events).toContain('plan.updated')
    expect(events).toContain('state.changed')
  })

  it('retries a failed step up to maxAttempts and then fails', async () => {
    const attempts: number[] = []
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'flaky' }]),
      executor: async ({ attempt }) => {
        attempts.push(attempt)
        return { ok: false, summary: 'boom' }
      },
      maxAttempts: 2
    })
    const result = await runtime.run('do flaky')
    expect(result.succeeded).toBe(false)
    expect(result.task.state).toBe('FAILED')
    expect(result.task.attempt).toBe(2)
    expect(result.task.lastError).toBe('boom')
    expect(attempts.length).toBeGreaterThanOrEqual(2)
    expect(result.events.some((event) => event.type === 'retry.scheduled')).toBe(true)
  })

  it('succeeds on a later retry after an initial failure', async () => {
    let calls = 0
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'work' }]),
      executor: async () => {
        calls += 1
        return calls === 1 ? { ok: false, summary: 'first failed' } : { ok: true }
      },
      maxAttempts: 3
    })
    const result = await runtime.run('retry me')
    expect(result.succeeded).toBe(true)
    expect(result.task.state).toBe('COMPLETED')
    expect(calls).toBe(2)
  })

  it('respects reflector decision to stop retrying', async () => {
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'x' }]),
      executor: async () => ({ ok: false, summary: 'fatal' }),
      reflector: () => ({ shouldRetry: false, note: 'not recoverable' })
    })
    const result = await runtime.run('stop early')
    expect(result.succeeded).toBe(false)
    expect(result.task.state).toBe('FAILED')
    expect(result.task.attempt).toBe(1)
  })

  it('fails cleanly when planner throws', async () => {
    const failingPlanner: AgentPlanner = () => {
      throw new Error('planner crashed')
    }
    const runtime = new AgentRuntime({
      planner: failingPlanner,
      executor: okExecutor,
      maxAttempts: 1
    })
    const result = await runtime.run('bad plan')
    expect(result.succeeded).toBe(false)
    expect(result.task.state).toBe('FAILED')
    expect(result.task.lastError).toBe('planner crashed')
  })
})
