import { afterEach, describe, expect, it, vi } from 'vitest'

const coreEvents: Array<{ event: string; pluginId: string; kind?: string }> = []

vi.mock('@main/ai/core', () => ({
  emitPluginLifecycle: (event: 'plugin.loaded' | 'plugin.unloaded', pluginId: string, kind?: string) => {
    coreEvents.push({ event, pluginId, ...(kind ? { kind } : {}) })
  },
  getCoreCapabilities: () => ({ byKind: () => [] }),
  registerCoreCapability: () => undefined,
  unregisterCoreCapability: () => undefined
}))

import type { PluginDescriptorSummary } from '@cherrystudio/plugin-sdk'
import type { OpenAgentPluginsInfo, OpenAgentPluginView } from '@shared/ai/openAgentPlugins'

import {
  summarizeUnifiedPlugins,
  toCherryDescriptor,
  toOpenAgentDescriptor,
  UnifiedPluginManager,
  type CherryCatalogLike,
  type CherryPluginSource
} from '../UnifiedPluginManager'

const cherrySummary: PluginDescriptorSummary = {
  id: 'builtin.vcs',
  version: '0.0.1',
  builtin: true,
  installState: 'installed-enabled',
  runtimeState: 'active',
  generation: 2
}

const cherryCatalog: CherryCatalogLike = {
  id: 'builtin.vcs',
  version: '0.0.1',
  builtin: true,
  display: { displayName: 'Builtin VCS', shortDescription: 'Version control' }
}

function openAgentView(overrides: Partial<OpenAgentPluginView> = {}): OpenAgentPluginView {
  return {
    id: 'todo-stats',
    name: '待办统计',
    version: '0.1.0',
    description: '统计待办',
    kind: 'tool',
    runtime: 'js',
    tools: [{ name: 'count_todos', description: 'count', readOnly: true, taskCallable: true }],
    triggers: ['task.completed'],
    enabled: true,
    status: 'running',
    installedAt: '2026-12-21T00:00:00.000Z',
    ...overrides
  }
}

function openAgentInfo(overrides: Partial<OpenAgentPluginsInfo> = {}): OpenAgentPluginsInfo {
  return {
    developerMode: true,
    riskNotice: 'risk',
    plugins: [openAgentView()],
    ...overrides
  }
}

afterEach(() => {
  coreEvents.length = 0
})

describe('unified plugin descriptors', () => {
  it('maps Cherry summaries into unified descriptors', () => {
    expect(toCherryDescriptor(cherrySummary, cherryCatalog)).toMatchObject({
      id: 'builtin.vcs',
      family: 'cherry',
      name: 'Builtin VCS',
      kind: 'cherry-builtin',
      state: 'enabled',
      builtin: true
    })
    expect(
      toCherryDescriptor({ ...cherrySummary, installState: 'installed-disabled', runtimeState: 'dormant' }).state
    ).toBe('disabled')
    expect(
      toCherryDescriptor({ ...cherrySummary, installState: 'installed-enabled', runtimeState: 'faulted' }).state
    ).toBe('faulted')
  })

  it('maps OpenAgent views with developer-mode gating', () => {
    expect(toOpenAgentDescriptor(openAgentView(), true)).toMatchObject({
      id: 'todo-stats',
      family: 'openagent',
      kind: 'tool-js',
      state: 'enabled',
      tools: ['count_todos'],
      triggers: ['task.completed']
    })
    expect(toOpenAgentDescriptor(openAgentView(), false).state).toBe('disabled')
    expect(toOpenAgentDescriptor(openAgentView({ kind: 'theme', status: 'running' }), true).kind).toBe('theme')
  })

  it('summarizes both families and counts enabled plugins', () => {
    const snapshot = summarizeUnifiedPlugins([cherrySummary], openAgentInfo(), [cherryCatalog])
    expect(snapshot.counts).toEqual({ total: 2, cherry: 1, openagent: 1, enabled: 2 })
    expect(snapshot.openAgentDeveloperMode).toBe(true)
    expect(snapshot.plugins.map((plugin) => plugin.family)).toEqual(['cherry', 'openagent'])
  })
})

describe('UnifiedPluginManager', () => {
  it('reflects both families into the core registry without dropping the other family', async () => {
    const cherry: CherryPluginSource = {
      listPlugins: () => [cherrySummary],
      listCatalog: async () => [cherryCatalog]
    }
    const openAgent = {
      getInfo: vi.fn(async () => openAgentInfo()),
      setEnabled: vi.fn(async () => openAgentInfo()),
      setDeveloperMode: vi.fn(async () => openAgentInfo())
    }
    const manager = new UnifiedPluginManager({ cherry, openAgent: openAgent as never })
    const snapshot = await manager.snapshot()
    expect(snapshot.plugins).toHaveLength(2)
    expect(snapshot.counts.enabled).toBe(2)
  })

  it('emits lifecycle events for OpenAgent toggle and delegates setEnabled', async () => {
    const openAgent = {
      getInfo: vi.fn(async () =>
        openAgentInfo({ developerMode: true, plugins: [openAgentView({ enabled: false, status: 'stopped' })] })
      ),
      setEnabled: vi.fn(async () => undefined),
      setDeveloperMode: vi.fn(async () => undefined)
    }
    const manager = new UnifiedPluginManager({ openAgent: openAgent as never })
    await manager.setOpenAgentEnabled('todo-stats', true)
    expect(openAgent.setEnabled).toHaveBeenCalledWith('todo-stats', true)
    expect(coreEvents.map((entry) => entry.event)).toEqual(['plugin.loaded'])
    await manager.setOpenAgentEnabled('todo-stats', false)
    expect(coreEvents.map((entry) => entry.event)).toEqual(['plugin.loaded', 'plugin.unloaded'])
  })

  it('throws clearly when no Cherry backend is available for Cherry toggling', async () => {
    const manager = new UnifiedPluginManager({ openAgent: { getInfo: async () => openAgentInfo() } as never })
    await expect(manager.setCherryEnabled('builtin.vcs', false)).rejects.toThrow('Cherry PluginManagerService')
  })
})

describe('UnifiedPluginManager install/uninstall', () => {
  it('routes install and uninstall to the correct backend and emits lifecycle', async () => {
    const install = vi.fn(async () => undefined)
    const uninstall = vi.fn(async () => undefined)
    const openAgent = {
      getInfo: vi.fn(async () => openAgentInfo()),
      install: vi.fn(async () => undefined),
      uninstall: vi.fn(async () => undefined),
      setEnabled: vi.fn(async () => undefined),
      setDeveloperMode: vi.fn(async () => undefined)
    }
    const cherry: CherryPluginSource = {
      listPlugins: () => [cherrySummary],
      listCatalog: async () => [cherryCatalog],
      installPackageDirect: install,
      uninstall
    }
    const manager = new UnifiedPluginManager({ cherry, openAgent: openAgent as never })
    await manager.install({ family: 'cherry', kind: 'local_dir', target: '/tmp/pkg' })
    expect(install).toHaveBeenCalledWith({ kind: 'local_dir', target: '/tmp/pkg' })
    await manager.install({ family: 'openagent', target: '/tmp/oa' })
    expect(openAgent.install).toHaveBeenCalledWith('/tmp/oa')
    await manager.uninstall({ family: 'cherry', id: 'builtin.vcs' })
    expect(uninstall).toHaveBeenCalledWith('builtin.vcs')
    await manager.uninstall({ family: 'openagent', id: 'todo-stats' })
    expect(openAgent.uninstall).toHaveBeenCalledWith('todo-stats')
    expect(coreEvents.map((e) => e.event)).toEqual(['plugin.unloaded', 'plugin.unloaded'])
  })

  it('throws clearly when a backend does not support install/uninstall', async () => {
    const openAgent = { getInfo: vi.fn(async () => openAgentInfo()) }
    const manager = new UnifiedPluginManager({ openAgent: openAgent as never })
    await expect(manager.install({ family: 'cherry', target: '/tmp' })).rejects.toThrow('installPackageDirect')
    await expect(manager.uninstall({ family: 'cherry', id: 'x' })).rejects.toThrow('uninstall')
  })
})
