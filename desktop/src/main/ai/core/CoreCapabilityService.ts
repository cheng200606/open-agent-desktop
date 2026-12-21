/**
 * Lifecycle service that publishes Cherry/OpenAgent capabilities into the
 * unified OpenAgent Core registry after the app is ready, and refreshes them
 * when preferences/services change.
 */
import { application } from '@application'
import { onSessionMessageSaved } from '@data/services/AgentSessionMessageService'
import { onSessionCreated } from '@data/services/AgentSessionService'
import { loggerService } from '@logger'
import { getOpenAgentPluginRuntime } from '@main/ai/plugins/pluginRuntime'
import { BaseService, DependsOn, Injectable, Phase, ServicePhase } from '@main/core/lifecycle'

import { emitConversationCreated, emitMessageReceived, syncPluginCapabilities } from './bridgeImpl'
import { syncCherryCapabilities } from './capabilitySources'

const logger = loggerService.withContext('OpenAgentCore')

@Injectable('OpenAgentCoreService')
@ServicePhase(Phase.WhenReady)
@DependsOn(['PreferenceService', 'IpcApiService'])
export class OpenAgentCoreService extends BaseService {
  protected onReady(): void {
    void this.refresh('startup')
    this.registerDisposable(
      onSessionCreated((event) => {
        try {
          emitConversationCreated({
            sessionId: event.sessionId,
            agentId: event.agentId,
            workspaceId: event.workspaceId
          })
        } catch {
          // Event observers must never break session creation.
        }
      })
    )
    this.registerDisposable(
      onSessionMessageSaved((event) => {
        try {
          emitMessageReceived({ sessionId: event.sessionId, messageId: event.messageId, role: event.role })
        } catch {
          // Event observers must never break message persistence.
        }
      })
    )
    for (const key of ['app.computer_use.agent_control.enabled', 'app.browser.agent_control.enabled'] as const) {
      this.registerDisposable(
        application.get('PreferenceService').subscribeChange(key, () => {
          void this.refresh(`preference:${key}`)
        })
      )
    }
  }

  async refresh(reason: string): Promise<void> {
    try {
      const summary = await syncCherryCapabilities()
      await syncPluginCapabilities(getOpenAgentPluginRuntime())
      try {
        const { syncUnifiedPlugins } = await import('@main/ai/plugins/UnifiedPluginManager')
        await syncUnifiedPlugins(getOpenAgentPluginRuntime())
      } catch {
        // Unified plugin reflection is best-effort during startup/tests.
      }
      logger.debug('Capabilities refreshed', { reason, ...summary })
    } catch (error) {
      logger.warn('Capability refresh failed', { reason, error: (error as Error).message })
    }
  }

  protected async onStop(): Promise<void> {
    await getOpenAgentPluginRuntime()
      .stopAll()
      .catch(() => undefined)
  }
}
