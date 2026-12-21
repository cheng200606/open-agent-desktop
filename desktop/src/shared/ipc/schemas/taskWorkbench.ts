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

export interface TaskWorkbenchHermesStatus {
  /** Whether a Hermes installation was found anywhere on this machine. */
  readonly detected: boolean
  readonly windowsDetected: boolean
  readonly windowsPath?: string
  readonly windowsVersion?: string
  /** Hermes inside WSL (required for the verified bwrap sandbox). */
  readonly wslReady: boolean
  readonly wslDetail: string
}

export interface TaskWorkbenchIsolationCheck {
  readonly name: string
  readonly ok: boolean
  readonly detail?: string
}

export interface TaskWorkbenchIsolationStatus {
  readonly status: 'passed' | 'failed' | 'unchecked'
  readonly backend: 'wsl-bwrap'
  readonly message: string
  readonly checks: readonly TaskWorkbenchIsolationCheck[]
}

/** Public (secret-free) Hermes connection settings shown in the wizard. */
export interface TaskWorkbenchHermesConfig {
  readonly gatewayUrl: string
  readonly model: string
  readonly wslDistro: string
  readonly wslWorkspaceRoot: string
  readonly relayPythonPath: string
  readonly hasApiKey: boolean
  readonly apiKeySource: 'saved' | 'env' | 'none'
}

export interface TaskWorkbenchInfo {
  readonly featureFlagEnabled: boolean
  readonly mode: 'replay' | 'hermes' | 'disabled'
  /** Human readable explanation shown in the workbench banner. */
  readonly reason: string
  readonly config?: TaskWorkbenchHermesConfig
  readonly hermes?: TaskWorkbenchHermesStatus
  readonly isolation?: TaskWorkbenchIsolationStatus
}

export interface TaskWorkbenchConfigInput {
  readonly gatewayUrl: string
  readonly model: string
  readonly wslDistro: string
  readonly wslWorkspaceRoot: string
  readonly relayPythonPath?: string
  /** Omit or leave empty to keep the stored key; never returned back to the renderer. */
  readonly apiKey?: string
}

export interface TaskWorkbenchConnectionTestInput {
  readonly gatewayUrl?: string
  readonly model?: string
  readonly wslDistro?: string
  readonly wslWorkspaceRoot?: string
  readonly relayPythonPath?: string
  readonly apiKey?: string
}

export interface TaskWorkbenchConnectionTestResult {
  readonly ok: boolean
  readonly gatewayOk: boolean
  readonly gatewayStatus?: number
  readonly gatewayMessage: string
  readonly sandboxOk: boolean
  readonly sandboxMessage: string
  readonly relayPythonOk: boolean
  readonly relayPythonPath: string
}

export interface TaskWorkbenchTaskView {
  readonly targetRoot?: string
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

export const workspaceMemorySchema = z.object({
  workspace: z.string().length(64),
  revision: z.string(),
  enabled: z.boolean(),
  captureTemplates: z.boolean().optional(),
  notes: z
    .array(
      z.object({
        id: z.string().uuid(),
        template: z.object({ kind: z.enum(['report-zh', 'report-en']), active: z.boolean() }).optional(),
        versions: z
          .array(z.object({ text: z.string().min(1).max(512), at: z.string() }))
          .min(1)
          .max(5)
      })
    )
    .max(32)
})
export type WorkspaceMemory = z.infer<typeof workspaceMemorySchema>

const memoryChange = z.object({
  workspace: z.string().length(64),
  revision: z.string(),
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('toggle'), enabled: z.boolean() }),
    z.object({ kind: z.literal('capture'), enabled: z.boolean() }),
    z.object({ kind: z.literal('activate'), id: z.string().uuid(), enabled: z.boolean() }),
    z.object({ kind: z.literal('save'), id: z.string().uuid().optional(), text: z.string().trim().min(1).max(512) }),
    z.object({ kind: z.literal('delete'), id: z.string().uuid() })
  ])
})
export type WorkspaceMemoryChange = z.infer<typeof memoryChange>

/**
 * IPC v2 routes for the Task Workbench (M2). Commands are thin wrappers around the
 * main-process orchestrator; the renderer never computes task state itself.
 */
export const taskWorkbenchRequestSchemas = {
  'task_workbench.inspect_interruption': defineRoute({
    input: z.object({ taskId: z.string().min(1) }).strict(),
    output: z.object({
      root: z.string(),
      files: z.array(z.object({ name: z.string(), before: z.string(), current: z.string().nullable() }))
    })
  }),
  'task_workbench.memory': defineRoute({
    input: z.object({ path: z.string().min(1), change: memoryChange.optional() }).strict(),
    output: z.object({ state: workspaceMemorySchema, error: z.enum(['conflict', 'blocked']).optional() })
  }),
  'task_workbench.enabled': defineRoute({ input: z.void(), output: z.boolean() }),
  'task_workbench.open_artifact': defineRoute({
    input: z.object({ taskId: z.string().min(1) }).strict(),
    output: z.void()
  }),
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
        expectedInputHashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
        outputName: z.string().min(1).optional(),
        background: z.boolean().optional()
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
    input: z.object({ taskId: z.string().min(1), afterSeq: z.number().int().nonnegative().optional() }).strict(),
    output: z.custom<TaskWorkbenchTaskView>()
  }),
  'task_workbench.list': defineRoute({
    input: z.void(),
    output: z.custom<TaskRecord[]>()
  }),
  'task_workbench.save_config': defineRoute({
    input: z
      .object({
        gatewayUrl: z.string().min(1),
        model: z.string().min(1),
        wslDistro: z.string().min(1),
        wslWorkspaceRoot: z.string().min(1),
        relayPythonPath: z.string().optional(),
        apiKey: z.string().optional()
      })
      .strict(),
    output: z.custom<TaskWorkbenchInfo>()
  }),
  'task_workbench.test_connection': defineRoute({
    input: z
      .object({
        gatewayUrl: z.string().min(1).optional(),
        model: z.string().min(1).optional(),
        wslDistro: z.string().min(1).optional(),
        wslWorkspaceRoot: z.string().min(1).optional(),
        relayPythonPath: z.string().optional(),
        apiKey: z.string().optional()
      })
      .strict(),
    output: z.custom<TaskWorkbenchConnectionTestResult>()
  }),
  'task_workbench.check_isolation': defineRoute({
    input: z.void(),
    output: z.custom<TaskWorkbenchInfo>()
  })
} as const

export type TaskWorkbenchDecisionInput = TaskDecisionRequest
export type TaskWorkbenchStopInput = TaskStopRequest
