import { describe, expect, it } from 'vitest'

import { READONLY_MCP_MARKER, ReadonlyMcpAdapter, ReadonlyMcpError, redactMcpLog, redactMcpText } from '../readonlyMcp'

function makeAdapter() {
  return new ReadonlyMcpAdapter({
    allowedProjects: ['project-a', 'project-b'],
    now: () => '2026-12-20T00:00:00.000Z'
  })
}

describe('read-only MCP test adapter', () => {
  it('returns the fixed marker through the ping tool after connecting', () => {
    const adapter = makeAdapter()
    adapter.connect('project-a')
    const result = adapter.callTool('project-a', 'workbench_ping')
    expect(result).toEqual({ marker: READONLY_MCP_MARKER, readOnly: true })
    expect(adapter.listTools().map((tool) => tool.name)).toEqual(['workbench_ping'])
    expect(adapter.listTools()[0].readOnly).toBe(true)
  })

  it('rejects unauthorized projects and non-allowlisted tools', () => {
    const adapter = makeAdapter()
    expect(() => adapter.connect('project-x')).toThrow(ReadonlyMcpError)
    adapter.connect('project-a')
    const denied = expect.objectContaining({ code: 'mcp_unauthorized', retryable: false })
    expect(() => adapter.callTool('project-a', 'write_file')).toThrow(denied)
    expect(() => adapter.callTool('project-b', 'workbench_ping')).toThrow(denied)
  })

  it('revokes the old session when a project switch fails', () => {
    const adapter = makeAdapter()
    adapter.connect('project-a')
    adapter.resolveContext({ projectId: 'project-a', runtime: 'hermes', model: 'm1' })
    expect(() => adapter.connect('denied')).toThrow(ReadonlyMcpError)
    expect(adapter.isConnected).toBe(false)
    expect(adapter.getContextCount()).toBe(0)
    expect(() => adapter.reconnect()).toThrow(ReadonlyMcpError)
    expect(() => adapter.callTool('project-a', 'workbench_ping')).toThrow(ReadonlyMcpError)
  })

  it('reports a recoverable disconnect and works again after reconnect', () => {
    const adapter = makeAdapter()
    adapter.connect('project-a')
    const context = { projectId: 'project-a', runtime: 'hermes', model: 'm1' }
    const before = adapter.resolveContext(context)
    adapter.disconnect()
    try {
      adapter.callTool('project-a', 'workbench_ping')
      throw new Error('expected disconnect error')
    } catch (error) {
      expect(error).toBeInstanceOf(ReadonlyMcpError)
      const mcpError = error as ReadonlyMcpError
      expect(mcpError.code).toBe('mcp_disconnected')
      expect(mcpError.retryable).toBe(true)
      expect(mcpError.recovery.length).toBeGreaterThan(0)
    }
    adapter.reconnect()
    expect(adapter.resolveContext(context)).not.toBe(before)
    expect(adapter.callTool('project-a', 'workbench_ping')).toEqual({
      marker: READONLY_MCP_MARKER,
      readOnly: true
    })
  })

  it('keeps separators in runtime and model names distinct', () => {
    const adapter = makeAdapter()
    adapter.connect('project-a')
    const first = adapter.resolveContext({ projectId: 'project-a', runtime: 'hermes', model: 'local::m1' })
    const second = adapter.resolveContext({ projectId: 'project-a', runtime: 'hermes::local', model: 'm1' })
    expect(second).not.toBe(first)
    expect(second.model).toBe('m1')
  })

  it('reuses context for the same project/runtime/model only', () => {
    const adapter = makeAdapter()
    adapter.connect('project-a')
    const first = adapter.resolveContext({ projectId: 'project-a', runtime: 'hermes', model: 'deepseek-v4.1-flash' })
    const again = adapter.resolveContext({ projectId: 'project-a', runtime: 'hermes', model: 'deepseek-v4.1-flash' })
    expect(again).toBe(first)
    expect(again.callCount).toBe(2)

    const otherProject = adapter.resolveContext({
      projectId: 'project-b',
      runtime: 'hermes',
      model: 'deepseek-v4.1-flash'
    })
    expect(otherProject).not.toBe(first)
    expect(adapter.getContextCount()).toBe(1)

    const otherModel = adapter.resolveContext({ projectId: 'project-b', runtime: 'hermes', model: 'other-model' })
    expect(otherModel).not.toBe(otherProject)
    expect(adapter.getContextCount()).toBe(1)

    const otherRuntime = adapter.resolveContext({ projectId: 'project-b', runtime: 'dsh', model: 'other-model' })
    expect(otherRuntime).not.toBe(otherModel)
    expect(adapter.getContextCount()).toBe(1)
  })

  it('clears cached context when the connection switches project', () => {
    const adapter = makeAdapter()
    adapter.connect('project-a')
    adapter.resolveContext({ projectId: 'project-a', runtime: 'hermes', model: 'm1' })
    expect(adapter.getContextCount()).toBe(1)
    adapter.connect('project-b')
    expect(adapter.getContextCount()).toBe(0)
  })

  it('redacts credentials from logs and error text', () => {
    const redacted = redactMcpLog({
      authorization: 'Bearer abc.def.ghi',
      nested: { apiKey: 'sk-live-secret-value', note: 'value', token: 'tok-123456789' },
      x: 'y'.repeat(200)
    }) as Record<string, any>
    expect(redacted.authorization).toBe('[REDACTED]')
    expect(redacted.nested.apiKey).toBe('[REDACTED]')
    expect(redacted.nested.token).toBe('[REDACTED]')
    expect(redacted.nested.note).toBe('value')
    expect(redacted.x.length).toBeLessThan(130)

    expect(redactMcpText('Authorization: Bearer sk-abcdef1234567890')).not.toContain('sk-abcdef1234567890')
    expect(redactMcpText('api_key=supersecret token=abc')).not.toContain('supersecret')

    const adapter = makeAdapter()
    adapter.connect('project-a')
    expect(() =>
      adapter.callTool('project-a', 'workbench_ping', { token: 'secret-token-value', query: 'private text' })
    ).toThrow(expect.objectContaining({ code: 'mcp_invalid_arguments' }))
    expect(() => adapter.callTool('private project', 'private tool')).toThrow(ReadonlyMcpError)
    const logs = adapter.getRedactedLogs()
    expect(logs).toHaveLength(2)
    expect(JSON.stringify(logs)).not.toMatch(/secret-token-value|private/)
    expect(logs.every((entry) => entry.projectId && entry.tool)).toBe(true)
  })
})
