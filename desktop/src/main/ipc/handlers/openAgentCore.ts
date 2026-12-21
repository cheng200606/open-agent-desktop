import { application } from '@application'
import {
  getCoreCapabilities,
  getCoreEventBus,
  getCoreToolDispatcher,
  syncCherryCapabilities,
  syncPluginCapabilities
} from '@main/ai/core'
import { getOpenAgentPluginRuntime } from '@main/ai/plugins/pluginRuntime'
import type { OpenAgentCoreInfo, openAgentCoreRequestSchemas } from '@shared/ipc/schemas/openAgentCore'
import type { IpcHandlersFor } from '@shared/ipc/types'

async function syncCapabilities(): Promise<void> {
  await syncCherryCapabilities().catch(() => undefined)
  try {
    if (application.getExisting('PreferenceService')) {
      await syncPluginCapabilities(getOpenAgentPluginRuntime()).catch(() => undefined)
    }
  } catch {
    // Plugin sync is best-effort during early boot/tests.
  }
}

export const openAgentCoreHandlers: IpcHandlersFor<typeof openAgentCoreRequestSchemas> = {
  'openagent_core.info': async (): Promise<OpenAgentCoreInfo> => {
    await syncCapabilities()
    return {
      capabilities: getCoreCapabilities().list(),
      eventCount: getCoreEventBus().count(),
      toolNames: getCoreToolDispatcher()
        .list()
        .map((tool) => tool.name)
    }
  },
  'openagent_core.refresh': async (): Promise<OpenAgentCoreInfo> => {
    await syncCapabilities()
    return {
      capabilities: getCoreCapabilities().list(),
      eventCount: getCoreEventBus().count(),
      toolNames: getCoreToolDispatcher()
        .list()
        .map((tool) => tool.name)
    }
  },
  'openagent_core.events': async (input) => {
    const filter = input ?? {}
    const events = getCoreEventBus().history({
      ...(filter.name ? { name: filter.name as never } : {}),
      ...(filter.traceId ? { traceId: filter.traceId } : {}),
      ...(filter.limit ? { limit: filter.limit } : { limit: 100 })
    })
    return { events }
  }
}
