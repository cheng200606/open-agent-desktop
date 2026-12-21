/**
 * Shared IPC schemas for OpenAgent Core (Phase 1).
 *
 * Renderer only reads capability/event summaries; all mutations stay in main.
 */
import * as z from 'zod'

import type { OpenAgentCapabilityDescriptor, OpenAgentEvent } from '@shared/ai/core'

import { defineRoute } from '../define'

export interface OpenAgentCoreInfo {
  readonly capabilities: readonly OpenAgentCapabilityDescriptor[]
  readonly eventCount: number
  readonly toolNames: readonly string[]
}

export interface OpenAgentCoreEventPage {
  readonly events: readonly OpenAgentEvent[]
}

export const openAgentCoreRequestSchemas = {
  'openagent_core.info': defineRoute({
    input: z.void(),
    output: z.custom<OpenAgentCoreInfo>()
  }),
  'openagent_core.refresh': defineRoute({
    input: z.void(),
    output: z.custom<OpenAgentCoreInfo>()
  }),
  'openagent_core.events': defineRoute({
    input: z
      .object({
        name: z.string().optional(),
        traceId: z.string().optional(),
        limit: z.number().int().min(1).max(200).optional()
      })
      .strict()
      .optional(),
    output: z.custom<OpenAgentCoreEventPage>()
  })
} as const
