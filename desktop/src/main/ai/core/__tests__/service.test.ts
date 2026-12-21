import { afterEach, describe, expect, it, vi } from 'vitest'

const listeners: Array<{ key: string; callback: () => void }> = []

vi.mock('@application', () => ({
  application: {
    get: (name: string) => {
      if (name === 'PreferenceService') {
        return {
          get: () => true,
          subscribeChange: (key: string, callback: () => void) => {
            listeners.push({ key, callback })
            return () => undefined
          }
        }
      }
      if (name === 'McpCatalogService') return { listTools: () => [] }
      throw new Error(`unexpected ${name}`)
    }
  }
}))

vi.mock('@data/services/McpServerService', () => ({ mcpServerService: { list: () => ({ items: [] }) } }))
vi.mock('@data/services/ProviderService', () => ({ providerService: { list: () => [] } }))
vi.mock('@data/services/ModelService', () => ({ modelService: { list: () => [] } }))
vi.mock('@main/ai/skills/SkillService', () => ({ skillService: { list: async () => [] } }))
vi.mock('@main/ai/plugins/pluginRuntime', () => ({
  getOpenAgentPluginRuntime: () => ({
    getInfo: async () => ({ developerMode: false, plugins: [] }),
    stopAll: async () => undefined
  })
}))

import { getCoreCapabilities, resetCoreBridgeForTest } from '..'
import { OpenAgentCoreService } from '../CoreCapabilityService'

afterEach(() => {
  resetCoreBridgeForTest()
  listeners.length = 0
})

describe('OpenAgentCoreService', () => {
  it('refreshes capabilities on startup and preference changes', async () => {
    const service = new OpenAgentCoreService()
    await service.refresh('test')
    expect(
      getCoreCapabilities()
        .list()
        .map((item) => item.id)
    ).toContain('computer-use:cherry')
    expect(listeners.map((item) => item.key)).toEqual([])
  })
})
