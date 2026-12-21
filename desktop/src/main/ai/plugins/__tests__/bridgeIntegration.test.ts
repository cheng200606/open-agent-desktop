import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { getCoreCapabilities, resetCoreBridgeForTest, syncPluginCapabilities } from '@main/ai/core'

import { OpenAgentPluginRuntime } from '../pluginRuntime'
import { UnifiedPluginManager, type CherryPluginSource } from '../UnifiedPluginManager'

const dirs: string[] = []
const runtimes: OpenAgentPluginRuntime[] = []

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.stopAll().catch(() => undefined)
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  resetCoreBridgeForTest()
})

describe('UnifiedPluginManager + core capability bridge', () => {
  it('keeps cherry and openagent plugin capabilities distinct and removes stale entries', async () => {
    const runtime = new OpenAgentPluginRuntime({ baseDir: tempDir('oa-unified-') })
    runtimes.push(runtime)
    const sourceParent = tempDir('oa-unified-src-')
    const sourceDir = path.join(sourceParent, 'demo-plugin')
    fs.mkdirSync(sourceDir, { recursive: true })
    fs.writeFileSync(
      path.join(sourceDir, 'openagent-plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'demo-plugin',
        name: 'Demo Plugin',
        version: '0.1.0',
        kind: 'tool',
        runtime: 'js',
        entry: 'index.mjs',
        tools: [{ name: 'ping', description: 'ping' }]
      })
    )
    fs.writeFileSync(
      path.join(sourceDir, 'index.mjs'),
      `export const tools = { ping: () => ({ pong: true }) }\n`
    )

    await runtime.setDeveloperMode(true)
    await runtime.install(sourceDir)
    await runtime.setEnabled('demo-plugin', true)
    await syncPluginCapabilities(runtime)

    const cherry: CherryPluginSource = {
      listPlugins: () => [
        {
          id: 'builtin.vcs',
          version: '0.0.1',
          builtin: true,
          installState: 'installed-enabled',
          runtimeState: 'active',
          generation: 1
        }
      ],
      listCatalog: async () => []
    }
    const manager = new UnifiedPluginManager({ cherry, openAgent: runtime })
    const snapshot = await manager.reflectToCore()
    expect(snapshot.counts).toMatchObject({ cherry: 1, openagent: 1, enabled: 2 })

    const capabilities = getCoreCapabilities().list({ kind: 'plugin' })
    const ids = capabilities.map((item) => item.id)
    expect(ids).toContain('plugin:demo-plugin')
    expect(ids).toContain('plugin:cherry:builtin.vcs')
    expect(ids).not.toContain('plugin:demo-plugin:unified')
    expect(capabilities.find((item) => item.id === 'plugin:cherry:builtin.vcs')?.source).toBe('cherry-plugins')
  })
})
