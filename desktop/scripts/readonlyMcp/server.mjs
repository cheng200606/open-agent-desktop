import { Server } from '@modelcontextprotocol/server'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'

import { ReadonlyMcpAdapter, ReadonlyMcpError } from '../../src/main/ai/taskWorkbench/readonlyMcp.ts'

// No filesystem, credential, or project selection capability is exposed to the caller.
const projectId = 'synthetic'

function createServer() {
  const adapter = new ReadonlyMcpAdapter({ allowedProjects: [projectId] })
  adapter.connect(projectId)
  const server = new Server({ name: 'openagent-readonly', version: '1.0.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler('tools/list', async () => ({
    tools: adapter.listTools().map(({ name, description, readOnly }) => ({
      name,
      description,
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    }))
  }))
  server.setRequestHandler('tools/call', async ({ params }) => {
    try {
      const result = adapter.callTool(projectId, params.name, params.arguments)
      return { content: [{ type: 'text', text: result.marker }] }
    } catch (error) {
      const text = error instanceof ReadonlyMcpError ? error.code : 'mcp_unavailable'
      return { content: [{ type: 'text', text }], isError: true }
    }
  })
  return server
}

serveStdio(createServer, {
  transport: new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 65536 })
})
