import { dialog } from 'electron'

import { getOpenAgentPluginRuntime } from '@main/ai/plugins/pluginRuntime'
import type { openAgentPluginsRequestSchemas } from '@shared/ipc/schemas/openAgentPlugins'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const openAgentPluginsHandlers: IpcHandlersFor<typeof openAgentPluginsRequestSchemas> = {
  'openagent_plugins.info': () => getOpenAgentPluginRuntime().getInfo(),
  'openagent_plugins.set_developer_mode': ({ enabled }) =>
    getOpenAgentPluginRuntime().setDeveloperMode(enabled),
  'openagent_plugins.pick_directory': async () => {
    const result = await dialog.showOpenDialog({
      title: '选择本地插件文件夹',
      properties: ['openDirectory']
    })
    return { path: result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0] }
  },
  'openagent_plugins.install': ({ sourceDir }) => getOpenAgentPluginRuntime().install(sourceDir),
  'openagent_plugins.uninstall': ({ id }) => getOpenAgentPluginRuntime().uninstall(id),
  'openagent_plugins.set_enabled': ({ id, enabled }) => getOpenAgentPluginRuntime().setEnabled(id, enabled),
  'openagent_plugins.logs': ({ id }) => getOpenAgentPluginRuntime().getLogs(id),
  'openagent_plugins.invoke_tool': ({ pluginId, toolName, input }) =>
    getOpenAgentPluginRuntime().invokeTool(pluginId, toolName, input),
  'openagent_plugins.get_ui': ({ pluginId }) => getOpenAgentPluginRuntime().getUiHtml(pluginId)
}