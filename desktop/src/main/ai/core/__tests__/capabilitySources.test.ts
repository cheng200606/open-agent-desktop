import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@application', () => ({
  application: {
    get: (name: string) => {
      if (name === 'PreferenceService') {
        return {
          get: (key: string) => {
            if (key === 'app.computer_use.agent_control.enabled') return false
            if (key === 'app.browser.agent_control.enabled') return true
            return undefined
          }
        }
      }
      if (name === 'McpCatalogService') {
        return {
          listTools: (serverId: string) =>
            serverId === 'srv-1' ? [{ name: 'search_pages', description: 'Search pages' }] : []
        }
      }
      throw new Error(`unexpected service ${name}`)
    }
  }
}))

vi.mock('@data/services/McpServerService', () => ({
  mcpServerService: {
    list: () => ({
      items: [{ id: 'srv-1', name: 'Docs MCP', isActive: true, type: 'stdio', description: 'local docs' }]
    })
  }
}))

vi.mock('@data/services/ProviderService', () => ({
  providerService: {
    list: () => [{ id: 'openai', name: 'OpenAI', isEnabled: true }]
  }
}))

vi.mock('@data/services/ModelService', () => ({
  modelService: {
    list: () => [{ id: 'gpt-4.1', name: 'GPT 4.1' }]
  }
}))

vi.mock('@main/ai/skills/SkillService', () => ({
  skillService: {
    list: async () => [
      {
        id: 'skill-1',
        name: 'Todo Review',
        folderName: 'todo-review',
        source: 'builtin',
        contentHash: 'abc',
        isGlobalEnabled: true,
        isEnabled: true,
        version: '1.0.0'
      }
    ]
  }
}))

import { getCoreCapabilities, resetCoreBridgeForTest, syncCherryCapabilities } from '..'

afterEach(() => {
  resetCoreBridgeForTest()
})

describe('syncCherryCapabilities', () => {
  it('aggregates models, mcp tools, skills and system capabilities with preference gating', async () => {
    const summary = await syncCherryCapabilities()
    expect(summary).toMatchObject({ models: 2, mcp: 2, skills: 1, system: 2, total: 7 })

    const capabilities = getCoreCapabilities().list()
    expect(capabilities.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        'model:openai',
        'model:openai:gpt-4.1',
        'mcp:srv-1',
        'mcp:srv-1:search_pages',
        'skill:skill-1',
        'computer-use:cherry',
        'browser:cherry'
      ])
    )
    expect(getCoreCapabilities().get('computer-use:cherry')?.enabled).toBe(false)
    expect(getCoreCapabilities().get('browser:cherry')?.enabled).toBe(true)
    expect(getCoreCapabilities().get('skill:skill-1')?.enabled).toBe(true)
  })

  it('replaces previous Cherry-sourced entries on resync without duplicates', async () => {
    await syncCherryCapabilities()
    await syncCherryCapabilities()
    expect(
      getCoreCapabilities()
        .list()
        .filter((item) => item.id === 'model:openai')
    ).toHaveLength(1)
    expect(getCoreCapabilities().list()).toHaveLength(7)
  })
})
