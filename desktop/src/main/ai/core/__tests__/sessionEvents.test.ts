import { describe, expect, it, vi } from 'vitest'

const sessionListeners: Array<(event: { sessionId: string; agentId: string | null; workspaceId: string }) => void> = []
const messageListeners: Array<(event: { sessionId: string; messageId: string; role: string }) => void> = []

vi.mock('@application', () => ({
  application: {
    get: (name: string) => {
      if (name === 'PreferenceService') {
        return { get: () => true, subscribeChange: () => () => undefined }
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
vi.mock('@data/services/AgentSessionService', () => ({
  onSessionCreated: (listener: (event: { sessionId: string; agentId: string | null; workspaceId: string }) => void) => {
    sessionListeners.push(listener)
    return { dispose: () => undefined }
  }
}))
vi.mock('@data/services/AgentSessionMessageService', () => ({
  onSessionMessageSaved: (listener: (event: { sessionId: string; messageId: string; role: string }) => void) => {
    messageListeners.push(listener)
    return { dispose: () => undefined }
  }
}))

import { getCoreEventBus, resetCoreBridgeForTest } from '..'
import { OpenAgentCoreService } from '../CoreCapabilityService'

describe('OpenAgentCoreService session and message event bridge', () => {
  it('subscribes data emitters on init and forwards to core bus', async () => {
    resetCoreBridgeForTest()
    const service = new OpenAgentCoreService()
    await (service as unknown as { _doInit: () => Promise<void> })._doInit()
    expect(sessionListeners.length).toBeGreaterThan(0)
    expect(messageListeners.length).toBeGreaterThan(0)

    sessionListeners[sessionListeners.length - 1]?.({ sessionId: 'sess-1', agentId: 'agent-1', workspaceId: 'ws-1' })
    messageListeners[messageListeners.length - 1]?.({ sessionId: 'sess-1', messageId: 'msg-1', role: 'user' })
    await new Promise((resolve) => setTimeout(resolve, 10))

    const bus = getCoreEventBus()
    const created = bus.history({ name: 'conversation.created' })[0] as
      | { payload: { sessionId?: string }; traceId?: string }
      | undefined
    expect(created?.payload.sessionId).toBe('sess-1')
    expect(created?.traceId).toBe('sess-1')
    const message = bus.history({ name: 'message.received' })[0] as
      | { payload: { messageId?: string; role?: string } }
      | undefined
    expect(message?.payload).toMatchObject({ messageId: 'msg-1', role: 'user' })
    await service._doDestroy()
  })
})
