import * as z from 'zod'

import type { UnifiedPluginsSnapshot } from '@shared/ai/unifiedPlugins'

import { defineRoute } from '../define'

export const openAgentUnifiedPluginsRequestSchemas = {
  'openagent_plugins.unified': defineRoute({
    input: z.void(),
    output: z.custom<UnifiedPluginsSnapshot>()
  }),
  'openagent_plugins.unified_set_enabled': defineRoute({
    input: z
      .object({
        family: z.enum(['cherry', 'openagent']),
        id: z.string().min(1),
        enabled: z.boolean()
      })
      .strict(),
    output: z.custom<UnifiedPluginsSnapshot>()
  }),
  'openagent_plugins.unified_install': defineRoute({
    input: z
      .object({
        family: z.enum(['cherry', 'openagent']),
        kind: z.enum(['local_dir', 'zip', 'url']).optional(),
        target: z.string().min(1)
      })
      .strict(),
    output: z.custom<UnifiedPluginsSnapshot>()
  }),
  'openagent_plugins.unified_uninstall': defineRoute({
    input: z
      .object({
        family: z.enum(['cherry', 'openagent']),
        id: z.string().min(1)
      })
      .strict(),
    output: z.custom<UnifiedPluginsSnapshot>()
  })
} as const
