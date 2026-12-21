import { afterEach, describe, expect, it } from 'vitest'

import { emitCoreEvent, registerCoreCapability, registerCoreTool, resetCoreBridgeForTest } from '@main/ai/core'

import { openAgentCoreHandlers } from '../openAgentCore'

afterEach(() => {
  resetCoreBridgeForTest()
})

describe('openAgentCoreHandlers', () => {
  it('returns registered capabilities, tools and recent events', async () => {
    registerCoreCapability({ id: 'tool:x', kind: 'tool', name: 'x', enabled: true })
    registerCoreTool({ name: 'echo_core', description: 'echo' }, (input) => input)
    emitCoreEvent('task.created', { taskId: 't-core' })
    emitCoreEvent('tool.called', { toolName: 'echo_core' })

    const info = await openAgentCoreHandlers['openagent_core.info'](undefined, { senderId: null })
    expect(info.capabilities.map((item) => item.id)).toContain('tool:x')
    expect(info.toolNames).toContain('echo_core')
    expect(info.eventCount).toBeGreaterThanOrEqual(2)

    const page = await openAgentCoreHandlers['openagent_core.events'](
      { name: 'task.created', limit: 10 },
      { senderId: null }
    )
    expect(page.events).toHaveLength(1)
    expect(page.events[0]?.name).toBe('task.created')
  })
})
