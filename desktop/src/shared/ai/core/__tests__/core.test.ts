import { describe, expect, it } from 'vitest'

import {
  InMemoryCapabilityRegistry,
  OpenAgentEventBus,
  OpenAgentToolDispatcher,
  type OpenAgentEvent,
  type OpenAgentToolDescriptor,
  type OpenAgentToolHandler
} from '..'
import { CORE_OPENAGENT_EVENT_NAMES, createCoreEvent } from '..'

function waitFor(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('OpenAgent Core event bus', () => {
  it('delivers events to matching subscribers in priority order and isolates listener errors', async () => {
    const bus = new OpenAgentEventBus()
    const order: string[] = []
    const errors: Error[] = []

    bus.subscribe(
      'task.created',
      () => {
        order.push('low')
      },
      { priority: 1 }
    )
    bus.subscribe(
      'task.created',
      () => {
        order.push('high')
        throw new Error('listener failed')
      },
      { priority: 10 }
    )
    bus.subscribe(
      'task.created',
      () => {
        order.push('mid')
      },
      { priority: 5 }
    )

    const emitted = bus.emit(createCoreEvent('task.created', { taskId: 't1' }, { traceId: 'trace-1' }), {
      onError: (error) => errors.push(error)
    })

    expect(emitted.id).toBeTruthy()
    expect(errors).toHaveLength(1)
    expect(errors[0]?.message).toBe('listener failed')
    expect(order).toEqual(['high', 'mid', 'low'])

    await waitFor(20)
    const history = bus.history({ name: 'task.created', traceId: 'trace-1' })
    expect(history).toHaveLength(1)
    expect(history[0]?.payload).toEqual({ taskId: 't1' })
  })

  it('supports filtering, async listeners, unsubscribe and replay', async () => {
    const bus = new OpenAgentEventBus({ maxHistory: 10 })
    const seen: string[] = []
    const unsubscribe = bus.subscribe(
      'tool.called',
      async (event) => {
        await waitFor(5)
        seen.push(String(event.payload.toolName))
      },
      { filter: (event) => event.payload.toolName !== 'ignored' }
    )

    const first = bus.emit(createCoreEvent('tool.called', { toolName: 'ok' }))
    bus.emit(createCoreEvent('tool.called', { toolName: 'ignored' }))
    unsubscribe.dispose()
    bus.emit(createCoreEvent('tool.called', { toolName: 'after' }))
    await waitFor(20)

    expect(seen).toEqual(['ok'])
    const called = bus.history({ name: 'tool.called' })
    expect(called.map((event) => (event as OpenAgentEvent<'tool.called'>).payload.toolName)).toEqual([
      'ok',
      'ignored',
      'after'
    ])

    const replayed: OpenAgentEvent[] = []
    bus.replay({ sinceId: first.id, name: 'tool.called' }, (event) => replayed.push(event))
    expect(replayed.map((event) => (event as OpenAgentEvent<'tool.called'>).payload.toolName)).toEqual([
      'ignored',
      'after'
    ])
  })

  it('caps history and exposes typed core event names', () => {
    const bus = new OpenAgentEventBus({ maxHistory: 2 })
    bus.emit(createCoreEvent('task.created', { taskId: 't1' }))
    bus.emit(createCoreEvent('task.started', { taskId: 't1' }))
    bus.emit(createCoreEvent('task.completed', { taskId: 't1' }))
    expect(bus.history()).toHaveLength(2)
    expect(CORE_OPENAGENT_EVENT_NAMES).toContain('conversation.created')
    expect(CORE_OPENAGENT_EVENT_NAMES).toContain('plugin.loaded')
  })
})

describe('OpenAgent capability registry', () => {
  it('registers, queries, deduplicates and unregisters capabilities', () => {
    const registry = new InMemoryCapabilityRegistry()
    registry.register({
      id: 'tool:todo-stats.count_todos',
      kind: 'tool',
      name: 'count_todos',
      description: '统计待办',
      source: 'plugin:todo-stats',
      readOnly: true,
      enabled: true
    })
    registry.register({
      id: 'memory:workspace',
      kind: 'memory',
      name: '项目记忆',
      source: 'taskWorkbench',
      enabled: false
    })
    registry.register({
      id: 'computer-use:cherry',
      kind: 'computer-use',
      name: 'Cherry Computer Use',
      source: 'cherry',
      enabled: true
    })

    expect(registry.list()).toHaveLength(3)
    expect(registry.list({ kind: 'tool' })).toHaveLength(1)
    expect(registry.list({ enabledOnly: true }).map((item) => item.id)).toEqual([
      'tool:todo-stats.count_todos',
      'computer-use:cherry'
    ])
    expect(registry.list({ text: '待办' })).toHaveLength(1)

    expect(() => registry.register({ id: 'tool:todo-stats.count_todos', kind: 'tool', name: 'duplicate' })).toThrow(
      /already registered/i
    )

    expect(registry.unregister('tool:todo-stats.count_todos')).toBe(true)
    expect(registry.list({ kind: 'tool' })).toHaveLength(0)
  })
})

describe('OpenAgent tool dispatcher', () => {
  it('dispatches registered tools, bounds timeouts and reports failures', async () => {
    const dispatcher = new OpenAgentToolDispatcher()
    const descriptor: OpenAgentToolDescriptor = {
      name: 'echo',
      description: 'echo input',
      readOnly: true,
      risk: 'low'
    }
    const handler: OpenAgentToolHandler = (input) => ({ echoed: input })
    dispatcher.register(descriptor, handler)
    dispatcher.register({ name: 'slow', description: 'slow tool', timeoutMs: 20 }, async () => {
      await waitFor(100)
      return { done: true }
    })
    dispatcher.register({ name: 'boom', description: 'throws', timeoutMs: 500 }, () => {
      throw new Error('boom failed')
    })

    expect(dispatcher.list().map((item) => item.name)).toEqual(['echo', 'slow', 'boom'])
    const ok = await dispatcher.dispatch('echo', { a: 1 })
    expect(ok.ok).toBe(true)
    expect(ok.result).toEqual({ echoed: { a: 1 } })
    expect(typeof ok.durationMs).toBe('number')

    const timeout = await dispatcher.dispatch('slow', {})
    expect(timeout.ok).toBe(false)
    expect(timeout.error).toMatch(/timed out/i)

    const failed = await dispatcher.dispatch('boom', {})
    expect(failed.ok).toBe(false)
    expect(failed.error).toContain('boom failed')

    const missing = await dispatcher.dispatch('missing', {})
    expect(missing.ok).toBe(false)
    expect(missing.error).toMatch(/not registered/i)
  })
})
