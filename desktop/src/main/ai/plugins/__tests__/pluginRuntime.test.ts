import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@application', () => ({ application: { getPath: () => os.tmpdir() } }))

import { loadPluginManifest } from '../manifest'
import { OpenAgentPluginRuntime } from '../pluginRuntime'

const tempDirs: string[] = []
const runtimes: OpenAgentPluginRuntime[] = []

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeRuntime(): OpenAgentPluginRuntime {
  const runtime = new OpenAgentPluginRuntime({
    baseDir: tempDir('oa-plugins-runtime-'),
    now: () => '2026-12-21T00:00:00.000Z'
  })
  runtimes.push(runtime)
  return runtime
}

interface FixtureFile {
  readonly manifest: Record<string, unknown>
  readonly files?: Record<string, string>
}

function writePlugin(name: string, fixture: FixtureFile): string {
  const parent = tempDir('oa-plugins-src-')
  const dir = path.join(parent, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'openagent-plugin.json'), JSON.stringify(fixture.manifest, null, 2), 'utf8')
  for (const [relative, content] of Object.entries(fixture.files ?? {})) {
    const file = path.join(dir, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content, 'utf8')
  }
  return dir
}

const JS_PLUGIN: FixtureFile = {
  manifest: {
    schemaVersion: 1,
    id: 'test-js',
    name: '测试 JS 插件',
    version: '0.1.0',
    description: '单元测试用 JS 插件',
    kind: 'tool',
    runtime: 'js',
    entry: 'index.mjs',
    tools: [{ name: 'sum', description: '两数相加' }],
    triggers: ['task.completed']
  },
  files: {
    'index.mjs': `
export function activate({ registerTool, registerWorkflow, log }) {
  registerTool({ name: 'sum', async handler(input) { return { sum: Number(input?.a ?? 0) + Number(input?.b ?? 0) } } })
  registerWorkflow('task.completed', async (payload) => {
    log('workflow:' + (payload?.taskId ?? 'none'))
    return { ok: true }
  })
}
`
  }
}

const CLI_PLUGIN: FixtureFile = {
  manifest: {
    schemaVersion: 1,
    id: 'test-cli',
    name: '测试 CLI 插件',
    version: '0.1.0',
    kind: 'tool',
    runtime: 'cli',
    entry: 'cli.mjs',
    tools: [{ name: 'echo', description: '回声' }]
  },
  files: {
    'cli.mjs': `
import readline from 'node:readline'
const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\\n')
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: {} })
  else if (msg.method === 'tools/list') send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo' }] } })
  else if (msg.method === 'tools/call') send({ jsonrpc: '2.0', id: msg.id, result: { echo: msg.params?.arguments?.text ?? null } })
  else if (msg.method === 'shutdown') { send({ jsonrpc: '2.0', id: msg.id, result: {} }); process.exit(0) }
  else send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'unsupported' } })
})
`
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) {
    await runtime.stopAll().catch(() => undefined)
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('OpenAgentPluginRuntime', () => {
  it('defaults to developer mode off: no plugins load and install is refused', async () => {
    const runtime = makeRuntime()
    const info = await runtime.getInfo()
    expect(info.developerMode).toBe(false)
    expect(info.plugins).toEqual([])
    expect(info.riskNotice).toContain('没有安全沙箱')

    const source = writePlugin('test-js', JS_PLUGIN)
    await expect(runtime.install(source)).rejects.toThrow('开发者模式')
    expect((await runtime.getInfo()).plugins).toEqual([])
  })

  it('installs, enables, invokes a JS tool and fires task.completed workflows', async () => {
    const runtime = makeRuntime()
    const source = writePlugin('test-js', JS_PLUGIN)
    await runtime.setDeveloperMode(true)
    let info = await runtime.install(source)
    expect(info.plugins).toHaveLength(1)
    expect(info.plugins[0]).toMatchObject({
      id: 'test-js',
      enabled: false,
      status: 'stopped',
      kind: 'tool',
      runtime: 'js'
    })

    info = await runtime.setEnabled('test-js', true)
    expect(info.plugins[0]).toMatchObject({ enabled: true, status: 'running' })

    const result = await runtime.invokeTool('test-js', 'sum', { a: 2, b: 3 })
    expect(result).toEqual({ ok: true, result: { sum: 5 } })
    expect(await runtime.invokeTool('test-js', 'missing', {})).toMatchObject({ ok: false })

    await runtime.emitWorkflow('task.completed', { taskId: 'task-123' })
    const logs = await runtime.getLogs('test-js')
    expect(logs.lines.some((line) => line.includes('workflow:task-123'))).toBe(true)
    expect(logs.lines.some((line) => line.includes('已处理工作流事件 task.completed'))).toBe(true)

    info = await runtime.setEnabled('test-js', false)
    expect(info.plugins[0]).toMatchObject({ enabled: false, status: 'stopped' })
    expect(await runtime.invokeTool('test-js', 'sum', { a: 1, b: 1 })).toMatchObject({ ok: false, error: '插件未启用' })
  })

  it('exposes only explicitly read-only task tools and revokes them with the plugin', async () => {
    const runtime = makeRuntime()
    const source = writePlugin('task-js', {
      manifest: {
        ...JS_PLUGIN.manifest,
        id: 'task-js',
        tools: [
          {
            name: 'sum',
            description: 'Read-only addition',
            taskCallable: true,
            readOnly: true,
            inputSchema: {
              type: 'object',
              properties: { a: { type: 'number' }, b: { type: 'number' } },
              required: ['a', 'b'],
              additionalProperties: false
            }
          },
          { name: 'private', description: 'Not exposed to tasks' }
        ]
      },
      files: {
        'index.mjs': `
export const tools = {
  sum: (input) => ({ sum: Number(input.a) + Number(input.b) }),
  private: () => ({ secret: 'must-not-be-listed' })
}
`
      }
    })
    await runtime.setDeveloperMode(true)
    await runtime.install(source)
    await runtime.setEnabled('task-js', true)

    const exposed = await runtime.listTaskTools()
    expect(exposed).toHaveLength(1)
    expect(exposed[0]).toMatchObject({
      name: 'openagent_task_js_sum',
      pluginId: 'task-js',
      toolName: 'sum'
    })
    expect(JSON.stringify(exposed)).not.toContain('must-not-be-listed')
    expect(await runtime.invokeTaskTool('openagent_task_js_sum', { a: 20, b: 22 })).toEqual({
      ok: true,
      result: { sum: 42 }
    })
    expect(await runtime.invokeTaskTool('openagent_task_js_private', {})).toMatchObject({ ok: false })

    await runtime.setEnabled('task-js', false)
    expect(await runtime.listTaskTools()).toEqual([])
    expect(await runtime.invokeTaskTool('openagent_task_js_sum', { a: 1, b: 2 })).toMatchObject({ ok: false })
  })

  it('rejects task exposure without an explicit read-only contract', () => {
    const source = writePlugin('unsafe-task-js', {
      ...JS_PLUGIN,
      manifest: {
        ...JS_PLUGIN.manifest,
        id: 'unsafe-task-js',
        tools: [{ name: 'sum', description: 'Missing read-only contract', taskCallable: true }]
      }
    })
    expect(() => loadPluginManifest(source)).toThrow('readOnly')
  })

  it('runs CLI plugins over newline-delimited JSON-RPC and stops them cleanly', async () => {
    const runtime = makeRuntime()
    const source = writePlugin('test-cli', CLI_PLUGIN)
    await runtime.setDeveloperMode(true)
    await runtime.install(source)
    const info = await runtime.setEnabled('test-cli', true)
    expect(info.plugins[0]).toMatchObject({ enabled: true, status: 'running', runtime: 'cli' })

    const result = await runtime.invokeTool('test-cli', 'echo', { text: 'hello' })
    expect(result).toEqual({ ok: true, result: { echo: 'hello' } })

    const disabled = await runtime.setEnabled('test-cli', false)
    expect(disabled.plugins[0]).toMatchObject({ enabled: false, status: 'stopped' })
    expect(await runtime.invokeTool('test-cli', 'echo', { text: 'x' })).toMatchObject({ ok: false })
  })

  it('turning developer mode off stops every plugin and clears enabled flags', async () => {
    const runtime = makeRuntime()
    await runtime.setDeveloperMode(true)
    await runtime.install(writePlugin('test-js', JS_PLUGIN))
    await runtime.setEnabled('test-js', true)
    expect((await runtime.invokeTool('test-js', 'sum', { a: 1, b: 1 })).ok).toBe(true)

    const info = await runtime.setDeveloperMode(false)
    expect(info.developerMode).toBe(false)
    expect(info.plugins[0]).toMatchObject({ enabled: false, status: 'stopped' })
    expect(await runtime.invokeTool('test-js', 'sum', { a: 1, b: 1 })).toMatchObject({ ok: false })

    const reenabled = await runtime.setDeveloperMode(true)
    expect(reenabled.plugins[0]).toMatchObject({ enabled: false, status: 'stopped' })
  })

  it('isolates a crashing JS plugin and reports crashed without breaking the runtime', async () => {
    const runtime = makeRuntime()
    await runtime.setDeveloperMode(true)
    await runtime.install(
      writePlugin('crash-js', {
        manifest: {
          schemaVersion: 1,
          id: 'crash-js',
          name: '崩溃插件',
          version: '0.1.0',
          kind: 'tool',
          runtime: 'js',
          entry: 'index.mjs',
          tools: [{ name: 'boom', description: '退出进程' }]
        },
        files: {
          'index.mjs': `export function activate({ registerTool }) { registerTool({ name: 'boom', handler() { process.exit(1) } }) }`
        }
      })
    )
    await runtime.setEnabled('crash-js', true)
    const result = await runtime.invokeTool('crash-js', 'boom', {})
    expect(result.ok).toBe(false)
    await waitFor(() => {
      const record = runtime as unknown as { records: Map<string, { status: string }> }
      return record.records.get('crash-js')?.status === 'crashed'
    })
    const info = await runtime.getInfo()
    expect(info.plugins.find((plugin) => plugin.id === 'crash-js')).toMatchObject({ status: 'crashed' })
    expect(info.plugins.find((plugin) => plugin.id === 'crash-js')?.lastError).toContain('退出')
  })

  it('rejects invalid manifests, traversal entries and uninstall removes files', async () => {
    const runtime = makeRuntime()
    await runtime.setDeveloperMode(true)

    const badEntry = writePlugin('bad-entry', {
      manifest: { ...JS_PLUGIN.manifest, id: 'bad-entry', entry: '../outside.mjs' }
    })
    expect(() => loadPluginManifest(badEntry)).toThrow('越出')

    const badTrigger = writePlugin('bad-trigger', {
      manifest: { ...JS_PLUGIN.manifest, id: 'bad-trigger', triggers: ['evil.event'] }
    })
    expect(() => loadPluginManifest(badTrigger)).toThrow('不支持的工作流触发事件')

    const missing = writePlugin('missing-json', { manifest: JS_PLUGIN.manifest, files: { 'index.mjs': '' } })
    fs.rmSync(path.join(missing, 'openagent-plugin.json'))
    expect(() => loadPluginManifest(missing)).toThrow('缺少插件清单')

    const good = writePlugin('good-js', { ...JS_PLUGIN, manifest: { ...JS_PLUGIN.manifest, id: 'good-js' } })
    await runtime.install(good)
    await runtime.setEnabled('good-js', true)
    const info = await runtime.uninstall('good-js')
    expect(info.plugins).toEqual([])
    await expect(runtime.getLogs('good-js')).rejects.toThrow('插件不存在')
  })

  it('serves UI/theme HTML only while enabled and developer mode is on', async () => {
    const runtime = makeRuntime()
    await runtime.setDeveloperMode(true)
    await runtime.install(
      writePlugin('test-ui', {
        manifest: {
          schemaVersion: 1,
          id: 'test-ui',
          name: '测试界面',
          version: '0.1.0',
          kind: 'ui',
          ui: { title: '测试面板', file: 'ui/panel.html' }
        },
        files: { 'ui/panel.html': '<!doctype html><p id="ok">panel</p>' }
      })
    )
    await expect(runtime.getUiHtml('test-ui')).rejects.toThrow('未启用')
    await runtime.setEnabled('test-ui', true)
    const bundle = await runtime.getUiHtml('test-ui')
    expect(bundle).toMatchObject({ pluginId: 'test-ui', title: '测试面板' })
    expect(bundle.html).toContain('panel')

    const off = await runtime.setDeveloperMode(false)
    expect(off.plugins.find((plugin) => plugin.id === 'test-ui')).toMatchObject({ enabled: false, status: 'stopped' })
    await expect(runtime.getUiHtml('test-ui')).rejects.toThrow('开发者模式')
  })

  it('accepts every bundled sample plugin and exercises both runtimes plus UI/theme HTML', async () => {
    const samplesRoot = path.resolve(process.cwd(), '..', 'plugins', 'samples')
    expect(fs.existsSync(samplesRoot)).toBe(true)
    const runtime = makeRuntime()
    await runtime.setDeveloperMode(true)
    for (const id of [
      'todo-stats',
      'cli-word-count',
      'notes-panel',
      'aurora-theme',
      'liquid-glass-theme',
      'soft-particles-theme',
      'retro-grain-theme',
      'scifi-cursor-theme'
    ]) {
      await runtime.install(path.join(samplesRoot, id))
    }

    await runtime.setEnabled('todo-stats', true)
    expect(await runtime.invokeTool('todo-stats', 'count_todos', { text: '- [ ] a\n- [x] b\n- [ ] c' })).toEqual({
      ok: true,
      result: { open: 2, done: 1, total: 3 }
    })
    await runtime.emitWorkflow('task.completed', { taskId: 'sample-task' })
    expect((await runtime.getLogs('todo-stats')).lines.some((line) => line.includes('sample-task'))).toBe(true)

    await runtime.setEnabled('cli-word-count', true)
    const cliResult = await runtime.invokeTool('cli-word-count', 'word_count', { text: 'hi\n世界' })
    expect(cliResult.ok).toBe(true)
    expect((cliResult.result as { structuredContent: unknown }).structuredContent).toEqual({ characters: 5, lines: 2 })

    await runtime.setEnabled('notes-panel', true)
    expect((await runtime.getUiHtml('notes-panel')).html).toContain('openagent-plugin-ui')

    await runtime.setEnabled('aurora-theme', true)
    expect((await runtime.getUiHtml('aurora-theme')).html).toContain('canvas')

    for (const [id, marker] of [
      ['liquid-glass-theme', 'drift'],
      ['soft-particles-theme', 'particles'],
      ['retro-grain-theme', 'grainShift'],
      ['scifi-cursor-theme', 'openagent-theme-host']
    ] as const) {
      await runtime.setEnabled(id, true)
      expect((await runtime.getUiHtml(id)).html).toContain(marker)
      await runtime.setEnabled(id, false)
    }
  })
})
