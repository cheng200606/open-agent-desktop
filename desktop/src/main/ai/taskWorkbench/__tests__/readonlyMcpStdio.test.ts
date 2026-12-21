import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { expect, it, vi } from 'vitest'

import { ClientMcpConnection } from '../../mcp/connections/ClientMcpConnection'

const configScript = fileURLToPath(new URL('../../../../../scripts/readonlyMcp/config.mjs', import.meta.url))

it('runs the imported read-only configuration over stdio and recovers after disconnect', async () => {
  const json = execFileSync(process.execPath, [configScript], { encoding: 'utf8' })
  const config = JSON.parse(json).mcpServers['OpenAgent Readonly']
  const diagnostics: string[] = []
  for (const pass of [1, 2]) {
    const connection = new ClientMcpConnection(
      { name: 'desktop-test', version: '1' },
      {
        capabilities: { elicitation: { form: {} }, sampling: {}, roots: {} },
        versionNegotiation: { mode: 'auto', probe: { timeoutMs: 2000, maxRetries: 0 } }
      },
      {
        toolsChanged: vi.fn(),
        promptsChanged: vi.fn(),
        resourcesChanged: vi.fn(),
        resourceUpdated: vi.fn(),
        log: (...event) => diagnostics.push(JSON.stringify(event))
      }
    )
    const transport = new StdioClientTransport({ ...config, stderr: 'pipe' })
    transport.stderr?.on('data', (data) => diagnostics.push(data.toString()))
    const call = (name: string, args = {}) =>
      connection.callTool(name, args, { timeoutMs: 5000, signal: AbortSignal.timeout(5000) })
    try {
      await connection.connect(transport)
      await connection.health()
      expect(await connection.listTools('refresh')).toMatchObject([
        {
          name: 'workbench_ping',
          inputSchema: { additionalProperties: false },
          annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
        }
      ])
      if (pass === 1) {
        const denied = await call('write_file', { token: 'private-field' })
        expect(denied).toMatchObject({ isError: true, content: [{ text: 'mcp_unauthorized' }] })
        const invalid = await call('workbench_ping', { projectId: 'private-field' })
        expect(invalid).toMatchObject({ isError: true, content: [{ text: 'mcp_invalid_arguments' }] })
        expect(JSON.stringify([denied, invalid])).not.toContain('private-field')
      }
      expect(await call('workbench_ping')).toMatchObject({
        content: [{ type: 'text', text: 'OAD-M2-READONLY-MARKER-7F3A' }]
      })
    } finally {
      await connection.close()
    }
    expect(transport.pid).toBeNull()
    await expect(call('workbench_ping')).rejects.toThrow()
  }
  expect(diagnostics.join('')).not.toContain('private-field')
}, 30_000)
