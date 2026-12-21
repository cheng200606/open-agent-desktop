import { describe, expect, it } from 'vitest'

import { getCoreEventBus, resetCoreBridgeForTest } from '..'
import { emitToolCalled, emitToolCompleted, emitToolFailed } from '..'

describe('MCP / Computer Use tool event mapping', () => {
  it('records mcp and computer-use source metadata on tool events', async () => {
    resetCoreBridgeForTest()
    emitToolCalled({ toolName: 'docs:search', source: 'mcp' })
    emitToolCompleted({ toolName: 'docs:search', source: 'mcp' })
    emitToolCalled({ toolName: 'computer_use:click', source: 'computer-use' })
    emitToolFailed({ toolName: 'computer_use:click', source: 'computer-use', error: 'user stopped' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const bus = getCoreEventBus()
    const called = bus.history({ name: 'tool.called' }).map((event) => (event as { source?: string }).source)
    expect(called).toEqual(['mcp', 'computer-use'])
    expect(bus.history({ name: 'tool.completed' })[0]).toMatchObject({ source: 'mcp' })
    expect(bus.history({ name: 'tool.failed' })[0]).toMatchObject({
      source: 'computer-use',
      payload: { toolName: 'computer_use:click', error: 'user stopped' }
    })
  })
})
