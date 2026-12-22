import { describe, expect, it } from 'vitest'

import { AgentRuntime, createStaticPlanner } from '@main/ai/runtime/agentRuntime'

import { createCoreAgentEventObserver, getCoreEventBus, resetCoreBridgeForTest } from '..'

const flush = () => new Promise((resolve) => setTimeout(resolve, 10))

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
    await flush()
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
    await flush()
    const completed = getCoreEventBus().history({ name: 'task.completed' })
    expect(completed).toHaveLength(1)
    const payload = completed[0]?.payload as { readonly taskId?: string } | undefined
    expect(payload?.taskId).toBe(result.task.id)
  })

  it('traces one task: created, started, planned, tool events and completed share its traceId', async () => {
    resetCoreBridgeForTest()
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'read', toolName: 'read_file' }, { title: 'summarize' }]),
      executor: async () => ({ ok: true }),
      onEvent: createCoreAgentEventObserver()
    })
    const result = await runtime.run('traced task')
    await flush()
    const bus = getCoreEventBus()
    const traceId = result.task.id
    expect(bus.history({ name: 'task.created', traceId })).toHaveLength(1)
    expect(bus.history({ name: 'task.started', traceId })).toHaveLength(1)
    expect(bus.history({ name: 'task.planned', traceId })).toHaveLength(1)
    // Only the step declaring a tool maps to tool events; the manual step emits none.
    const called = bus.history({ name: 'tool.called', traceId })
    expect(called).toHaveLength(1)
    expect(called[0]?.payload).toMatchObject({ toolName: 'read_file', taskId: traceId })
    expect(bus.history({ name: 'tool.completed', traceId })).toHaveLength(1)
    expect(bus.history({ name: 'task.completed', traceId })).toHaveLength(1)
    // Every event of the trace is grouped under the task id.
    expect(bus.history({ traceId }).every((event) => event.traceId === traceId)).toBe(true)
  })

  it('maps retries to agent.reflected with the failure summary and attempt', async () => {
    resetCoreBridgeForTest()
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'flaky' }]),
      executor: async ({ attempt }) => ({ ok: attempt > 0, summary: 'transient' }),
      maxAttempts: 3,
      onEvent: createCoreAgentEventObserver()
    })
    const result = await runtime.run('retry task')
    await flush()
    const bus = getCoreEventBus()
    const reflected = bus.history({ name: 'agent.reflected', traceId: result.task.id })
    expect(reflected).toHaveLength(1)
    expect(reflected[0]?.payload).toMatchObject({ taskId: result.task.id, summary: 'transient', attempt: 1 })
  })

  it('maps a cancelled run to task.failed with code CANCELLED', async () => {
    resetCoreBridgeForTest()
    const controller = new AbortController()
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'work' }]),
      signal: controller.signal,
      executor: async () => {
        controller.abort()
        return { ok: true }
      },
      onEvent: createCoreAgentEventObserver({ taskId: 'cancel-task' })
    })
    const result = await runtime.run('cancelled task')
    await flush()
    expect(result.task.state).toBe('CANCELLED')
    expect(result.succeeded).toBe(false)
    const failed = getCoreEventBus().history({ name: 'task.failed' })
    expect(failed).toHaveLength(1)
    expect(failed[0]?.payload).toMatchObject({ code: 'CANCELLED' })
  })

  it('maps a PAUSED transition to task.paused', async () => {
    resetCoreBridgeForTest()
    const observer = createCoreAgentEventObserver({ taskId: 'pause-task' })
    observer({
      type: 'state.changed',
      at: '2026-12-22T00:00:00.000Z',
      from: 'RUNNING',
      to: 'PAUSED',
      message: 'interrupted'
    })
    await flush()
    const paused = getCoreEventBus().history({ name: 'task.paused' })
    expect(paused).toHaveLength(1)
    expect(paused[0]?.payload).toMatchObject({ taskId: 'pause-task', reason: 'interrupted' })
  })
})
