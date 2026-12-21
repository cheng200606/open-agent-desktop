import { describe, expect, it, vi } from 'vitest'

vi.mock('@main/ai/plugins/pluginRuntime', () => ({
  getOpenAgentPluginRuntime: () => ({
    getInfo: async () => ({
      developerMode: true,
      riskNotice: 'risk',
      plugins: [
        {
          id: 'todo-stats',
          name: '待办统计',
          version: '0.1.0',
          kind: 'tool',
          runtime: 'js',
          tools: [],
          triggers: [],
          enabled: true,
          status: 'running',
          installedAt: '2026-12-21T00:00:00.000Z'
        }
      ]
    }),
    setEnabled: async () => undefined,
    setDeveloperMode: async () => undefined
  })
}))

import { openAgentUnifiedPluginsHandlers } from '../openAgentUnifiedPlugins'

describe('openAgentUnifiedPluginsHandlers', () => {
  it('returns unified snapshot with openagent family', async () => {
    const snapshot = await openAgentUnifiedPluginsHandlers['openagent_plugins.unified'](undefined, {
      senderId: null
    })
    expect(snapshot.plugins.map((plugin) => plugin.family)).toContain('openagent')
    expect(snapshot.counts.openagent).toBe(1)
    expect(snapshot.openAgentDeveloperMode).toBe(true)
  })
})
