import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

// oxlint-disable-next-line no-restricted-imports -- This integration test must execute the real JavaScript plugin Worker runtime.
import { OpenAgentPluginRuntime } from '../../plugins/pluginRuntime'
import { startTaskPluginBridge, type TaskPluginBridgeHandle } from '../taskPluginBridge'

const LOCAL_PYTHON = path.resolve(process.cwd(), '..', '.m1', 'h314', 'Scripts', 'python.exe')
const PYTHON = fs.existsSync(LOCAL_PYTHON) ? LOCAL_PYTHON : process.platform === 'win32' ? 'python' : 'python3'
const available = fs.existsSync(LOCAL_PYTHON) || process.platform !== 'win32'
const tempDirs: string[] = []
const runtimes: OpenAgentPluginRuntime[] = []
const bridges: TaskPluginBridgeHandle[] = []
const children: ChildProcessWithoutNullStreams[] = []

class McpGuest {
  private nextId = 1
  private buffer = ''
  private readonly pending = new Map<number, { resolve: (value: any) => void; timer: NodeJS.Timeout }>()

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      this.buffer += chunk
      const lines = this.buffer.split(/\r?\n/)
      this.buffer = lines.pop() ?? ''
      for (const line of lines) {
        if (!line) continue
        const message = JSON.parse(line)
        const pending = this.pending.get(message.id)
        if (!pending) continue
        this.pending.delete(message.id)
        clearTimeout(pending.timer)
        pending.resolve(message)
      }
    })
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`MCP request timed out: ${method}`))
      }, 8_000)
      this.pending.set(id, { resolve, timer })
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }
}

afterEach(async () => {
  for (const bridge of bridges.splice(0)) await bridge.close().catch(() => undefined)
  for (const child of children.splice(0)) {
    if (child.exitCode == null) child.kill()
  }
  for (const runtime of runtimes.splice(0)) await runtime.stopAll().catch(() => undefined)
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(!available)('task plugin MCP bridge', () => {
  it('discovers and invokes a real opt-in plugin, then revokes access immediately', async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-task-plugin-runtime-'))
    const sourceParent = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-task-plugin-source-'))
    tempDirs.push(baseDir, sourceParent)
    const source = path.join(sourceParent, 'bridge-js')
    fs.mkdirSync(source)
    fs.writeFileSync(
      path.join(source, 'openagent-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'bridge-js',
        name: 'Bridge fixture',
        version: '1.0.0',
        kind: 'tool',
        runtime: 'js',
        entry: 'index.mjs',
        tools: [
          {
            name: 'sum',
            description: 'Adds two numbers without external effects',
            taskCallable: true,
            readOnly: true,
            inputSchema: {
              type: 'object',
              properties: { a: { type: 'number' }, b: { type: 'number' } },
              required: ['a', 'b'],
              additionalProperties: false
            }
          },
          { name: 'private', description: 'Not exposed', taskCallable: false, readOnly: true }
        ]
      }),
      'utf8'
    )
    fs.writeFileSync(
      path.join(source, 'index.mjs'),
      `export const tools = {
        sum: (input) => ({ sum: Number(input.a) + Number(input.b) }),
        private: () => ({ secret: 'not-visible' })
      }`,
      'utf8'
    )
    const runtime = new OpenAgentPluginRuntime({ baseDir })
    runtimes.push(runtime)
    await runtime.setDeveloperMode(true)
    await runtime.install(source)
    await runtime.setEnabled('bridge-js', true)

    const bridge = await startTaskPluginBridge({ runtime, pythonPath: PYTHON, listenHost: '127.0.0.1' })
    expect(bridge).not.toBeNull()
    bridges.push(bridge!)
    expect(bridge!.toolCount).toBe(1)
    const bridgeUrl = bridge!.mcpServer.env[0].value
    const child = spawn(PYTHON, ['-I', '-S', '-u', '-c', bridge!.mcpServer.args.at(-1)!], {
      env: { ...process.env, OPENAGENT_PLUGIN_BRIDGE_URL: bridgeUrl },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    children.push(child)
    const guest = new McpGuest(child)

    expect((await guest.request('initialize', { protocolVersion: '2025-03-26' })).result).toMatchObject({
      protocolVersion: '2025-03-26',
      serverInfo: { name: 'openagent-task-plugins' }
    })
    const listed = await guest.request('tools/list')
    expect(listed.result.tools).toHaveLength(1)
    expect(listed.result.tools[0]).toMatchObject({
      name: 'openagent_bridge_js_sum',
      annotations: { readOnlyHint: true, destructiveHint: false }
    })
    expect(JSON.stringify(listed)).not.toContain('private')

    const called = await guest.request('tools/call', {
      name: 'openagent_bridge_js_sum',
      arguments: { a: 19, b: 23 }
    })
    expect(called.result).toMatchObject({
      structuredContent: { sum: 42 },
      content: [{ type: 'text', text: '{"sum":42}' }]
    })

    const unknown = await guest.request('tools/call', {
      name: 'openagent_bridge_js_private',
      arguments: {}
    })
    expect(unknown.result.isError).toBe(true)
    expect(JSON.stringify(unknown)).not.toContain('not-visible')

    const denied = await fetch(new URL(bridgeUrl).origin + '/p/invalid/list', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    })
    expect(denied.status).toBe(404)

    await runtime.setEnabled('bridge-js', false)
    const revoked = await guest.request('tools/call', {
      name: 'openagent_bridge_js_sum',
      arguments: { a: 1, b: 2 }
    })
    expect(revoked.result.isError).toBe(true)

    await bridge!.close()
    const offline = await guest.request('tools/list')
    expect(offline.error).toMatchObject({ code: -32603, message: 'plugin_bridge_unavailable' })
  }, 30_000)

  it('leaves MCP disabled when no tool has explicitly opted into tasks', async () => {
    const runtime = { listTaskTools: async () => [], invokeTaskTool: async () => ({ ok: false as const }) }
    await expect(startTaskPluginBridge({ runtime, pythonPath: PYTHON, listenHost: '127.0.0.1' })).resolves.toBeNull()
  })
})
