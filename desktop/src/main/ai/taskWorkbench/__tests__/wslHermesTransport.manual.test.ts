import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

// oxlint-disable-next-line no-restricted-imports -- The real Hermes acceptance test installs and executes an actual JavaScript plugin.
import { OpenAgentPluginRuntime } from '../../plugins/pluginRuntime'
import { buildTaskPrompt } from '../taskWorkbenchService'
import {
  cleanupOrphanedSandboxes,
  detectWslHermes,
  prepareSandboxWorkDir,
  runIsolationProbe,
  wslExec
} from '../wslHermesSandbox'
import { WslHermesTaskTransport } from '../wslHermesTransport'

const enabled = process.env.RUN_WSL_HERMES_E2E === '1'
const PYTHON = path.resolve(process.cwd(), '..', '.m1', 'h314', 'Scripts', 'python.exe')
const GATEWAY = process.env.WSL_E2E_GATEWAY ?? 'http://127.0.0.1:18541/v1'
const MODEL = process.env.WSL_E2E_MODEL ?? 'qwen2.5-7b'
const GOLDEN = 'a.md: Check invoice 842\na.md: Review quote 317\nb.md: Schedule demo 625'
const PROMPT = buildTaskPrompt({
  userPrompt: '列出所有未完成事项。',
  inputNames: ['a.md', 'b.md'],
  outputName: 'report.md'
})

describe.skipIf(!enabled)('WSL Hermes integration (manual)', () => {
  it('detects WSL Hermes and passes the bwrap isolation probe', async () => {
    const detected = await detectWslHermes({ wslDistro: 'Ubuntu' })
    console.log('DETECT', detected)
    expect(detected.ok).toBe(true)
    const probe = await runIsolationProbe({ wslDistro: 'Ubuntu', wslWorkspaceRoot: '/opt/openagent/work' })
    console.log('PROBE', JSON.stringify(probe, null, 2))
    expect(probe.ok).toBe(true)
  }, 90_000)

  it('kills orphaned sandbox process trees and removes stale task directories', async () => {
    const root = '/opt/openagent/work'
    const tag = 'task-' + randomUUID().replaceAll('-', '').slice(0, 16)
    const staleDir = root + '/' + tag
    const profileDir = path.resolve(process.cwd(), '..', '.m1', 'orphan-' + tag)
    const inputs = path.join(profileDir, 'inputs')
    fs.mkdirSync(inputs, { recursive: true })
    await prepareSandboxWorkDir({
      wslDistro: 'Ubuntu',
      wslWorkspaceRoot: root,
      tag,
      profileDir,
      windowsInputsDir: inputs,
      hermesConfigJson: '{}'
    })

    // Spawn a tagged shell with a background child so cleanup has to reach the whole process tree.
    const orphan = spawn(
      'wsl.exe',
      [
        '-d',
        'Ubuntu',
        '-u',
        'root',
        '--',
        '/usr/bin/env',
        `OPENAGENT_TASK_TAG=${tag}`,
        '/bin/sh',
        '-c',
        'sleep 300 & wait'
      ],
      { windowsHide: true, stdio: 'ignore' }
    )
    const exited = new Promise<number | null>((resolve) => orphan.once('exit', (code) => resolve(code)))
    await new Promise((resolve) => setTimeout(resolve, 1_200))

    await cleanupOrphanedSandboxes({ wslDistro: 'Ubuntu', wslWorkspaceRoot: root, profileDir })

    const exitCode = await Promise.race([
      exited,
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 6_000))
    ])
    expect(exitCode).not.toBe('timeout')
    if (orphan.exitCode == null) orphan.kill()

    const alive = await wslExec({
      distro: 'Ubuntu',
      args: ['/bin/sh', '-c', `grep -l "OPENAGENT_TASK_TAG=${tag}" /proc/[0-9]*/environ 2>/dev/null`],
      timeoutMs: 10_000
    })
    expect(alive.code).not.toBe(0)
    const remains = await wslExec({ distro: 'Ubuntu', args: ['/usr/bin/test', '-d', staleDir], timeoutMs: 10_000 })
    expect(remains.code).not.toBe(0)
  }, 60_000)

  it('registers and invokes an explicitly read-only plugin tool in a real Hermes session', async () => {
    const root = path.resolve(process.cwd(), '..', '.m1', `wsl-plugin-e2e-${Date.now()}`)
    const staging = path.join(root, 'staging')
    const inputsDir = path.join(staging, 'inputs')
    const source = path.join(root, 'plugin-source')
    fs.mkdirSync(inputsDir, { recursive: true })
    fs.mkdirSync(source, { recursive: true })
    fs.writeFileSync(path.join(inputsDir, 'a.md'), '- [ ] Check invoice 842\n', 'utf8')
    fs.writeFileSync(
      path.join(source, 'openagent-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'acceptance',
        name: 'Hermes acceptance fixture',
        version: '1.0.0',
        kind: 'tool',
        runtime: 'js',
        entry: 'index.mjs',
        tools: [
          {
            name: 'marker',
            description: 'Returns a fixed marker for the Hermes MCP integration check',
            taskCallable: true,
            readOnly: true,
            inputSchema: { type: 'object', properties: {}, additionalProperties: false }
          },
          { name: 'private', description: 'Not exposed to tasks', taskCallable: false, readOnly: true }
        ]
      }),
      'utf8'
    )
    fs.writeFileSync(
      path.join(source, 'index.mjs'),
      `let logger = () => {}
      export function activate({ log }) { logger = log }
      export const tools = {
        marker: () => {
          logger('T17-MCP-CALLED')
          return { marker: 'T17-MCP-PLUGIN-OK' }
        },
        private: () => ({ secret: 'not-visible' })
      }`,
      'utf8'
    )
    const runtime = new OpenAgentPluginRuntime({ baseDir: path.join(root, 'plugin-runtime') })
    await runtime.setDeveloperMode(true)
    await runtime.install(source)
    await runtime.setEnabled('acceptance', true)
    const transport = new WslHermesTaskTransport({
      resolveSettings: () => ({
        gatewayUrl: GATEWAY,
        model: MODEL,
        wslDistro: 'Ubuntu',
        wslWorkspaceRoot: '/opt/openagent/work',
        relayPythonPath: PYTHON,
        apiKey: '',
        apiKeySource: 'none'
      }),
      profileDir: root,
      env: process.env,
      pluginRuntime: runtime
    })
    const session = await transport.startSession({
      runtime: 'hermes',
      model: MODEL,
      cwd: staging,
      projectId: 'wsl-plugin-e2e',
      configVersion: '1',
      outputName: 'report.md'
    })
    const toolEvents: string[] = []
    try {
      await session.sendTurn(
        'This is a tool integration check. Find the available MCP tool whose description says it returns a fixed marker for the Hermes MCP integration check. Use tool_describe first if needed. Call that MCP tool exactly once with an empty object. Do not use file tools and do not create any file. After it returns, reply with only the exact marker value from the result.',
        (event) => {
          if (event.tool) toolEvents.push(event.summary)
          console.log('PLUGIN EVENT', event.kind, event.tool ?? '', event.summary)
        }
      )
      const pluginLogs = await runtime.getLogs('acceptance')
      expect(pluginLogs.lines.filter((line) => line.includes('T17-MCP-CALLED'))).toHaveLength(1)
      expect(toolEvents.some((summary) => summary.includes('openagent_accep'))).toBe(true)
      expect(toolEvents.some((summary) => summary.includes('not-visible'))).toBe(false)
    } finally {
      await session.close()
      await runtime.stopAll()
    }
  }, 180_000)

  it('runs one real Hermes ACP turn in the WSL sandbox through the Python relay', async () => {
    const root = path.resolve(process.cwd(), '..', '.m1', `wsl-e2e-${Date.now()}`)
    const staging = path.join(root, 'staging')
    const inputsDir = path.join(staging, 'inputs')
    fs.mkdirSync(inputsDir, { recursive: true })
    fs.writeFileSync(
      path.join(inputsDir, 'a.md'),
      '# A\n- [ ] Check invoice 842\n- [x] Archive 011\n- [ ] Review quote 317\n',
      'utf8'
    )
    fs.writeFileSync(path.join(inputsDir, 'b.md'), '- [ ] Schedule demo 625\n', 'utf8')

    const events: string[] = []
    const transport = new WslHermesTaskTransport({
      resolveSettings: () => ({
        gatewayUrl: GATEWAY,
        model: MODEL,
        wslDistro: 'Ubuntu',
        wslWorkspaceRoot: '/opt/openagent/work',
        relayPythonPath: PYTHON,
        apiKey: '',
        apiKeySource: 'none'
      }),
      profileDir: root,
      env: process.env
    })
    const session = await transport.startSession({
      runtime: 'hermes',
      model: MODEL,
      cwd: staging,
      projectId: 'wsl-e2e',
      configVersion: '1',
      outputName: 'report.md'
    })
    try {
      const result = await session.sendTurn(PROMPT, (event) => {
        events.push(`${event.kind}: ${event.summary}`)
        console.log('EVENT', event.kind, event.summary, event.tool ?? '')
      })
      console.log('EVENTS\n' + events.join('\n'))
      console.log('DRAFT\n' + JSON.stringify(result.draft))
      expect(result.draft?.trim()).toBe(GOLDEN)
    } finally {
      await session.close()
    }
  }, 180_000)
})
