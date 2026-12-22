/**
 * IPC schemas for the Phase 2 generic Agent Runtime task recovery surface.
 *
 * The renderer lists durable generic agent tasks and can explicitly resume a
 * paused task. Resume execution remains in the main process; the renderer only
 * observes task snapshots/events.
 */
import * as z from 'zod'

import type { AgentEvaluationReport } from '@shared/ai/runtime/agentEvaluator'
import type { AgentTaskEvent, AgentTaskRecord } from '@shared/ai/runtime/agentTask'

import { defineRoute } from '../define'

export interface AgentTaskView {
  readonly task: AgentTaskRecord | null
  readonly events: readonly AgentTaskEvent[]
  /** True while the task is actively executing in the main process. */
  readonly running?: boolean
}

export interface AgentTaskRecoverySummary {
  readonly backend?: AgentTaskRecord['backend']
  readonly running?: boolean
  readonly id: string
  readonly goal: string
  readonly state: AgentTaskRecord['state']
  readonly attempt: number
  readonly maxAttempts: number
  readonly updatedAt: string
  readonly lastError?: string
  readonly stepCount: number
  readonly completedStepCount: number
  readonly hasResult?: boolean
}

export interface AgentTaskSubagentItem {
  readonly id: string
  readonly title: string
  readonly goal: string
  readonly timeoutMs?: number
}

export interface AgentTaskStartInput {
  readonly background?: boolean
  readonly goal: string
  readonly backend: 'local' | 'hermes' | 'model' | 'subagent'
  readonly maxAttempts?: number
  readonly model?: string
  readonly providerId?: string
  readonly gatewayUrl?: string
  readonly apiKey?: string
  readonly steps?: readonly string[]
  /** Work items for a `subagent` task (independent read-only sub-agents run in parallel). */
  readonly subagentItems?: readonly AgentTaskSubagentItem[]
  readonly maxConcurrency?: number
  readonly subagentTimeoutMs?: number
}

export const agentTaskRequestSchemas = {
  'agent_task.list': defineRoute({
    input: z.void(),
    output: z.custom<AgentTaskRecoverySummary[]>()
  }),
  'agent_task.start': defineRoute({
    input: z
      .object({
        goal: z.string().trim().min(1).max(4000),
        backend: z.enum(['local', 'hermes', 'model', 'subagent']),
        background: z.boolean().optional(),
        maxAttempts: z.number().int().min(1).max(10).optional(),
        model: z.string().min(1).optional(),
        providerId: z.string().trim().min(1).max(256).optional(),
        gatewayUrl: z.string().min(1).optional(),
        apiKey: z.string().optional(),
        steps: z.array(z.string().trim().min(1).max(4000)).min(1).max(100).optional(),
        subagentItems: z
          .array(
            z
              .object({
                id: z.string().trim().min(1).max(128),
                title: z.string().trim().min(1).max(500),
                goal: z.string().trim().min(1).max(4000),
                timeoutMs: z.number().int().min(1).max(600000).optional()
              })
              .strict()
          )
          .min(1)
          .max(20)
          .optional(),
        maxConcurrency: z.number().int().min(1).max(8).optional(),
        subagentTimeoutMs: z.number().int().min(1).max(600000).optional()
      })
      .strict(),
    output: z.custom<AgentTaskView>()
  }),
  'agent_task.get': defineRoute({
    input: z.object({ taskId: z.string().min(1) }).strict(),
    output: z.custom<AgentTaskView>()
  }),
  'agent_task.resume': defineRoute({
    input: z
      .object({
        taskId: z.string().min(1),
        /** Run the resumed task through the WSL Hermes ACP bridge instead of the local tool executor. */
        useHermes: z.boolean().optional(),
        background: z.boolean().optional(),
        confirmStepIds: z.array(z.string().min(1)).max(100).optional(),
        providerId: z.string().trim().min(1).max(256).optional(),
        gatewayUrl: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        apiKey: z.string().optional(),
        subagentItems: z
          .array(
            z
              .object({
                id: z.string().trim().min(1).max(128),
                title: z.string().trim().min(1).max(500),
                goal: z.string().trim().min(1).max(4000),
                timeoutMs: z.number().int().min(1).max(600000).optional()
              })
              .strict()
          )
          .min(1)
          .max(20)
          .optional(),
        maxConcurrency: z.number().int().min(1).max(8).optional(),
        subagentTimeoutMs: z.number().int().min(1).max(600000).optional()
      })
      .strict(),
    output: z.custom<AgentTaskView>()
  }),
  /** Requests cooperative cancellation of a running task. Returns the current view. */
  'agent_task.cancel': defineRoute({
    input: z.object({ taskId: z.string().min(1) }).strict(),
    output: z.custom<AgentTaskView>()
  }),
  /** Runs the fixed Agent Evaluator suite and returns the normalized 8-metric report. */
  'agent_task.evaluate': defineRoute({
    input: z.void(),
    output: z.custom<AgentEvaluationReport>()
  })
} as const
