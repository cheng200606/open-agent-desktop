import * as z from 'zod'

import type {
  TaskDecisionRequest,
  TaskEvent,
  TaskRecord,
  TaskRuntimeId,
  TaskStopRequest
} from '@shared/ai/taskWorkbench'

import { defineRoute } from '../define'

const runtimeSchema = z.custom<TaskRuntimeId>((value) => value === 'hermes' || value === 'dsh')

export interface TaskWorkbenchInfo {
  readonly featureFlagEnabled: boolean
  readonly mode: 'replay' | 'disabled'
  /** Human readable explanation shown in the workbench banner. */
  readonly reason: string
}

export interface TaskWorkbenchTaskView {
  readonly task: TaskRecord | null
  readonly events: readonly TaskEvent[]
}

export interface TaskWorkbenchStartInput {
  readonly requestId: string
  readonly sessionId: string
  readonly workspaceId: string
  readonly runtime: TaskRuntimeId
  readonly model: string
  readonly prompt: string
  readonly sourceDir: string
  readonly inputNames: readonly string[]
  readonly outputName?: string
}

/**
 * IPC v2 routes for the Task Workbench (M2). Commands are thin wrappers around the
 * main-process orchestrator; the renderer never computes task state itself.
 */
export const taskWorkbenchRequestSchemas = {
  'task_workbench.info': defineRoute({
    input: z.void(),
    output: z.custom<TaskWorkbenchInfo>()
  }),
  'task_workbench.pick_directory': defineRoute({
    input: z.object({ title: z.string().optional() }).strict().optional(),
    output: z.object({ path: z.string().nullable() })
  }),
  'task_workbench.scan_directory': defineRoute({
    input: z.object({ path: z.string().min(1) }).strict(),
    output: z.object({ inputNames: z.array(z.string()) })
  }),
  'task_workbench.start': defineRoute({
    input: z
      .object({
        requestId: z.string().min(1),
        sessionId: z.string().min(1),
        workspaceId: z.string().min(1),
        runtime: runtimeSchema,
        model: z.string().min(1),
        prompt: z.string().min(1),
        sourceDir: z.string().min(1),
        inputNames: z.array(z.string().min(1)).min(1),
        outputName: z.string().min(1).optional()
      })
      .strict(),
    output: z.custom<TaskRecord>()
  }),
  'task_workbench.approve': defineRoute({
    input: z
      .object({
        taskId: z.string().min(1),
        expectedRevision: z.number().int().nonnegative(),
        approvalId: z.string().min(1)
      })
      .strict(),
    output: z.custom<TaskRecord>()
  }),
  'task_workbench.reject': defineRoute({
    input: z
      .object({
        taskId: z.string().min(1),
        expectedRevision: z.number().int().nonnegative(),
        approvalId: z.string().min(1)
      })
      .strict(),
    output: z.custom<TaskRecord>()
  }),
  'task_workbench.stop': defineRoute({
    input: z
      .object({
        taskId: z.string().min(1),
        expectedRevision: z.number().int().nonnegative()
      })
      .strict(),
    output: z.custom<TaskRecord>()
  }),
  'task_workbench.get': defineRoute({
    input: z.object({ taskId: z.string().min(1) }).strict(),
    output: z.custom<TaskWorkbenchTaskView>()
  }),
  'task_workbench.list': defineRoute({
    input: z.void(),
    output: z.custom<TaskRecord[]>()
  })
} as const

export type TaskWorkbenchDecisionInput = TaskDecisionRequest
export type TaskWorkbenchStopInput = TaskStopRequest
