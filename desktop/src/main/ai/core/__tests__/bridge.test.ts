import { afterEach, describe, expect, it } from 'vitest'

import { makeTaskEvent } from '@shared/ai/taskWorkbench'

import {
  createTaskCoreEventObserver,
  emitConversationCreated,
  emitMessageReceived,
  emitToolApprovalRequested,
  emitToolApprovalResolved,
  emitToolCalled,
  emitToolCompleted,
  emitToolFailed,
  emitPluginLifecycle,
  getCoreCapabilities,
  getCoreEventBus,
  getCoreToolDispatcher,
  resetCoreBridgeForTest
} from '..'

afterEach(() => {
  resetCoreBridgeForTest()
})

describe('OpenAgent Core bridge', () => {
  it('maps persisted task events into core domain events', async () => {
    const observer = createTaskCoreEventObserver()
    observer(
      makeTaskEvent('t1', 1, 'task.created', {
        requestId: 'r1',
        sessionId: 's1',
        workspaceId: 'w1',
        runtime: 'hermes',
        model: 'm',
        inputHashes: []
      }) as never
    )
    observer(makeTaskEvent('t1', 2, 'state.changed', { from: 'preparing', to: 'running' }) as never)
    observer(makeTaskEvent('t1', 3, 'tool.event', { name: 'read_file', status: 'completed', summary: 'ok' }) as never)
    observer(makeTaskEvent('t1', 4, 'state.changed', { from: 'running', to: 'cancelling' }) as never)
    observer(makeTaskEvent('t1', 5, 'state.changed', { from: 'cancelling', to: 'cancelled' }) as never)

    await new Promise((resolve) => setTimeout(resolve, 10))
    const bus = getCoreEventBus()
    expect(bus.history({ name: 'task.created' })).toHaveLength(1)
    expect(bus.history({ name: 'task.started' })).toHaveLength(1)
    const toolCompleted = bus.history({ name: 'tool.completed' })[0] as { payload: { toolName?: string } } | undefined
    expect(toolCompleted?.payload.toolName).toBe('read_file')
    const failed = bus.history({ name: 'task.failed' })[0] as { payload: { code?: string } } | undefined
    expect(failed?.payload.code).toBe('cancelled')
  })

  it('emits plugin lifecycle events', async () => {
    emitPluginLifecycle('plugin.loaded', 'sample', 'tool')
    emitPluginLifecycle('plugin.unloaded', 'sample', 'tool')
    await new Promise((resolve) => setTimeout(resolve, 10))
    const bus = getCoreEventBus()
    const loaded = bus.history({ name: 'plugin.loaded' })[0] as { payload: { pluginId?: string } } | undefined
    expect(loaded?.payload.pluginId).toBe('sample')
    expect(bus.history({ name: 'plugin.unloaded' })).toHaveLength(1)
    expect(getCoreToolDispatcher().list()).toEqual([])
    expect(getCoreCapabilities().list()).toEqual([])
  })
})

describe('OpenAgent Core plugin capability sync', () => {
  it('registers enabled plugin tools and removes them when disabled', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { OpenAgentPluginRuntime } = await import('@main/ai/plugins/pluginRuntime')
    const { dispatchCoreTool, syncPluginCapabilities } = await import('..')

    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-core-bridge-'))
    const sourceParent = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-core-src-'))
    const sourceDir = path.join(sourceParent, 'core-test')
    fs.mkdirSync(sourceDir, { recursive: true })
    fs.writeFileSync(
      path.join(sourceDir, 'openagent-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'core-test',
        name: 'Core Test Plugin',
        version: '0.1.0',
        kind: 'tool',
        runtime: 'js',
        entry: 'index.mjs',
        tools: [
          { name: 'sum', description: 'sum two numbers', readOnly: true, taskCallable: true },
          { name: 'private', description: 'manual invocation only', readOnly: true }
        ]
      })
    )
    fs.writeFileSync(
      path.join(sourceDir, 'index.mjs'),
      `export const tools = { sum: (input) => ({ sum: Number(input?.a ?? 0) + Number(input?.b ?? 0) }) }\n`
    )

    const runtime = new OpenAgentPluginRuntime({ baseDir })
    try {
      await runtime.setDeveloperMode(true)
      await runtime.install(sourceDir)
      await runtime.setEnabled('core-test', true)
      await syncPluginCapabilities(runtime)

      expect(
        getCoreCapabilities()
          .list({ kind: 'plugin' })
          .map((item) => item.id)
      ).toContain('plugin:core-test')
      const toolName = 'openagent_core_test_sum'
      expect(getCoreToolDispatcher().get('openagent_core_test_private')).toBeUndefined()
      expect(
        getCoreToolDispatcher()
          .list()
          .map((item) => item.name)
      ).toContain(toolName)

      const result = await dispatchCoreTool(toolName, { a: 2, b: 5 })
      expect(result.ok).toBe(true)
      expect(result.result).toEqual({ sum: 7 })

      await runtime.setEnabled('core-test', false)
      expect((await dispatchCoreTool(toolName, { a: 1, b: 2 })).ok).toBe(false)
      await syncPluginCapabilities(runtime)
      expect(
        getCoreToolDispatcher()
          .list()
          .map((item) => item.name)
      ).not.toContain(toolName)
      expect(getCoreCapabilities().list({ kind: 'plugin' })).toHaveLength(1)
    } finally {
      await runtime.stopAll()
      fs.rmSync(baseDir, { recursive: true, force: true })
      fs.rmSync(sourceParent, { recursive: true, force: true })
    }
  })
})

describe('OpenAgent Core session and approval events', () => {
  it('emits conversation.created and message.received', async () => {
    emitConversationCreated({ sessionId: 's-1', agentId: 'a-1', workspaceId: 'w-1' })
    emitMessageReceived({ sessionId: 's-1', messageId: 'm-1', role: 'user' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const bus = getCoreEventBus()
    const created = bus.history({ name: 'conversation.created' })[0] as
      | { traceId?: string; payload: { sessionId?: string; workspaceId?: string } }
      | undefined
    expect(created?.payload.sessionId).toBe('s-1')
    expect(created?.payload.workspaceId).toBe('w-1')
    expect(created?.traceId).toBe('s-1')
    const message = bus.history({ name: 'message.received' })[0] as
      | { payload: { messageId?: string; role?: string } }
      | undefined
    expect(message?.payload).toMatchObject({ messageId: 'm-1', role: 'user' })
  })

  it('emits tool approval request and resolution events', async () => {
    emitToolApprovalRequested({ approvalId: 'ap-1', toolName: 'bash', sessionId: 's-2', callId: 'c-1' })
    emitToolApprovalResolved({
      approvalId: 'ap-1',
      toolName: 'bash',
      sessionId: 's-2',
      approved: false,
      reason: 'nope'
    })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const bus = getCoreEventBus()
    const requested = bus.history({ name: 'tool.approval.requested' })[0] as
      | { payload: { approvalId?: string; toolName?: string; sessionId?: string } }
      | undefined
    expect(requested?.payload).toMatchObject({ approvalId: 'ap-1', toolName: 'bash', sessionId: 's-2' })
    const resolved = bus.history({ name: 'tool.approval.resolved' })[0] as
      | { payload: { approved?: boolean; reason?: string } }
      | undefined
    expect(resolved?.payload).toMatchObject({ approved: false, reason: 'nope' })
  })
})

describe('OpenAgent Core tool events', () => {
  it('emits called/completed/failed with source metadata', async () => {
    emitToolCalled({ toolName: 'srv:search', source: 'mcp' })
    emitToolCompleted({ toolName: 'srv:search', source: 'mcp' })
    emitToolFailed({ toolName: 'computer_use:click', source: 'computer-use', error: 'denied' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const bus = getCoreEventBus()
    const called = bus.history({ name: 'tool.called' })[0] as
      | { source?: string; payload: { toolName?: string } }
      | undefined
    expect(called?.payload.toolName).toBe('srv:search')
    expect(called?.source).toBe('mcp')
    const completed = bus.history({ name: 'tool.completed' })[0] as
      | { source?: string; payload: { toolName?: string } }
      | undefined
    expect(completed?.payload.toolName).toBe('srv:search')
    const failed = bus.history({ name: 'tool.failed' })[0] as
      | { source?: string; payload: { toolName?: string; error?: string } }
      | undefined
    expect(failed?.payload).toMatchObject({ toolName: 'computer_use:click', error: 'denied' })
    expect(failed?.source).toBe('computer-use')
  })
})
