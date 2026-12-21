import * as z from 'zod'

import type {
  OpenAgentPluginLogs,
  OpenAgentPluginToolResult,
  OpenAgentPluginUiBundle,
  OpenAgentPluginsInfo
} from '@shared/ai/openAgentPlugins'

import { defineRoute } from '../define'

/**
 * IPC routes for OpenAgent's local developer plugins. All plugin lifecycle and
 * execution stays in the main process; the renderer only collects user intent.
 */
export const openAgentPluginsRequestSchemas = {
  'openagent_plugins.info': defineRoute({
    input: z.void(),
    output: z.custom<OpenAgentPluginsInfo>()
  }),
  'openagent_plugins.set_developer_mode': defineRoute({
    input: z.object({ enabled: z.boolean() }).strict(),
    output: z.custom<OpenAgentPluginsInfo>()
  }),
  'openagent_plugins.pick_directory': defineRoute({
    input: z.void(),
    output: z.object({ path: z.string().nullable() })
  }),
  'openagent_plugins.install': defineRoute({
    input: z.object({ sourceDir: z.string().min(1) }).strict(),
    output: z.custom<OpenAgentPluginsInfo>()
  }),
  'openagent_plugins.uninstall': defineRoute({
    input: z.object({ id: z.string().min(1) }).strict(),
    output: z.custom<OpenAgentPluginsInfo>()
  }),
  'openagent_plugins.set_enabled': defineRoute({
    input: z.object({ id: z.string().min(1), enabled: z.boolean() }).strict(),
    output: z.custom<OpenAgentPluginsInfo>()
  }),
  'openagent_plugins.logs': defineRoute({
    input: z.object({ id: z.string().min(1) }).strict(),
    output: z.custom<OpenAgentPluginLogs>()
  }),
  'openagent_plugins.invoke_tool': defineRoute({
    input: z
      .object({
        pluginId: z.string().min(1),
        toolName: z.string().min(1),
        input: z.unknown().optional()
      })
      .strict(),
    output: z.custom<OpenAgentPluginToolResult>()
  }),
  'openagent_plugins.get_ui': defineRoute({
    input: z.object({ pluginId: z.string().min(1) }).strict(),
    output: z.custom<OpenAgentPluginUiBundle>()
  })
} as const