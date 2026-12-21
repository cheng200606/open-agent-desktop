import { describe, expect, it } from 'vitest'

import { AgentRuntime, createStaticPlanner } from '@main/ai/runtime/agentRuntime'

import { createCoreAgentEventObserver, getCoreEventBus, resetCoreBridgeForTest } from '..'

describe('AgentRuntime core event bridge', () => {
  it('publishes agent.started, task.planned and task.completed', async () => {
    resetCoreBridgeForTest()
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'step' }]),
      executor: async () => ({ ok: true }),
      onEvent: createCoreAgentEventObserver()
    })
    const result = await runtime.run('hello')
    expect(result.succeeded).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 10))
    const bus = getCoreEventBus()
    expect(bus.history({ name: 'agent.started' })).toHaveLength(1)
    expect(bus.history({ name: 'task.planned' })).toHaveLength(1)
    expect(bus.history({ name: 'task.completed' })).toHaveLength(1)
  })

  it('propagates the actual task id so concurrent tasks are distinguishable', async () => {
    resetCoreBridgeForTest()
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'step' }]),
      executor: async () => ({ ok: true }),
      onEvent: createCoreAgentEventObserver({ taskId: 'fallback-id' })
    })
    const result = await runtime.run('tracked task')
    await new Promise((resolve) => setTimeout(resolve, 10))
    const completed = getCoreEventBus().history({ name: 'task.completed' })
    expect(completed).toHaveLength(1)
    const payload = completed[0]?.payload as { readonly taskId?: string } | undefined
    expect(payload?.taskId).toBe(result.task.id)
  })
})
