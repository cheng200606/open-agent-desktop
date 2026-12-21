import { application } from '@application'
import { getOpenAgentPluginRuntime } from '@main/ai/plugins/pluginRuntime'
import { UnifiedPluginManager } from '@main/ai/plugins/UnifiedPluginManager'
import type { openAgentUnifiedPluginsRequestSchemas } from '@shared/ipc/schemas/openAgentUnifiedPlugins'
import type { IpcHandlersFor } from '@shared/ipc/types'

function createManager(): UnifiedPluginManager {
  const cherry = application.getExisting('PluginManagerService') as
    | {
        listPlugins: () => unknown[]
        listCatalog: () => Promise<unknown[]>
        installPackageDirect?: (input: { kind: 'local_dir' | 'zip' | 'url'; target: string }) => Promise<unknown>
        uninstall?: (pluginId: string, options?: { cleanupOnly?: boolean }) => Promise<void>
      }
    | undefined
  return new UnifiedPluginManager({
    openAgent: getOpenAgentPluginRuntime(),
    cherry: cherry
      ? {
          listPlugins: () => cherry.listPlugins() as never,
          listCatalog: () => cherry.listCatalog() as never,
          ...(cherry.installPackageDirect
            ? { installPackageDirect: (input) => cherry.installPackageDirect!(input) }
            : {}),
          ...(cherry.uninstall ? { uninstall: (id, opts) => cherry.uninstall!(id, opts) } : {})
        }
      : null
  })
}

export const openAgentUnifiedPluginsHandlers: IpcHandlersFor<typeof openAgentUnifiedPluginsRequestSchemas> = {
  'openagent_plugins.unified': async () => {
    const manager = createManager()
    await manager.reflectToCore()
    return manager.snapshot()
  },
  'openagent_plugins.unified_set_enabled': async ({ family, id, enabled }) => {
    const manager = createManager()
    return family === 'cherry' ? manager.setCherryEnabled(id, enabled) : manager.setOpenAgentEnabled(id, enabled)
  },
  'openagent_plugins.unified_install': async ({ family, kind, target }) => {
    const manager = createManager()
    return manager.install({
      family,
      ...(kind ? { kind } : {}),
      target
    })
  },
  'openagent_plugins.unified_uninstall': async ({ family, id }) => {
    const manager = createManager()
    return manager.uninstall({ family, id })
  }
}
