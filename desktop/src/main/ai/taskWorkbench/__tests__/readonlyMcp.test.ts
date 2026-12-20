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
    try {
      adapter.callTool('project-a', 'write_file')
    } catch (error) {
      expect(error).toBeInstanceOf(ReadonlyMcpError)
      expect((error as ReadonlyMcpError).code).toBe('mcp_unauthorized')
    }
    try {
      adapter.callTool('project-b', 'workbench_ping')
    } catch (error) {
      expect((error as ReadonlyMcpError).code).toBe('mcp_unauthorized')
    }
  })

  it('reports a recoverable disconnect and works again after reconnect', () => {
    const adapter = makeAdapter()
    adapter.connect('project-a')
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
    expect(adapter.callTool('project-a', 'workbench_ping')).toEqual({
      marker: READONLY_MCP_MARKER,
      readOnly: true
    })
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
    adapter.callTool('project-a', 'workbench_ping', { token: 'secret-token-value', query: 'status' })
    const logs = adapter.getRedactedLogs()
    expect(JSON.stringify(logs)).not.toContain('secret-token-value')
    expect(logs.every((entry) => entry.projectId && entry.tool)).toBe(true)
  })
})
