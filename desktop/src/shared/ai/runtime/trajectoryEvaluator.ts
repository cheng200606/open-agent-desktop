/**
 * Phase 3 Trajectory Evaluator (OA-011).
 *
 * Derives evaluation evidence from the persisted generic Agent Task trace
 * (task snapshot + event log) instead of trusting caller-reported metrics.
 * Pure and Electron-free so it can run on live tasks, resumed tasks or
 * archived task directories.
 */
import type { AgentTaskEvent, AgentTaskRecord } from './agentTask'

export interface TrajectoryToolCall {
  readonly stepId?: string
  readonly toolName: string
  readonly status: 'called' | 'completed' | 'failed' | 'approval-requested'
  readonly at: string
}

export interface TrajectorySummary {
  readonly taskId: string
  readonly goal: string
  readonly state: AgentTaskRecord['state']
  readonly succeeded: boolean
  readonly cancelled: boolean
  readonly attempts: number
  readonly maxAttempts: number
  readonly expectedSteps: number
  readonly completedSteps: number
  readonly failedSteps: number
  readonly skippedSteps: number
  readonly pendingSteps: number
  readonly toolCalls: readonly TrajectoryToolCall[]
  readonly toolsCalled: readonly string[]
  readonly retryCount: number
  readonly errorCount: number
  readonly lastError?: string
  readonly startedAt?: string
  readonly finishedAt?: string
  readonly durationMs?: number
  readonly planningQuality: number
  readonly recoveryRate: number
  /** Ratio of tool calls that completed without a matching failure. */
  readonly toolSuccessRate: number
  readonly hasFinalResult: boolean
}

function parseTime(value: string | undefined): number | undefined {
  if (!value) return undefined
  const time = Date.parse(value)
  return Number.isFinite(time) ? time : undefined
}

function stepCounts(task: AgentTaskRecord): {
  expected: number
  completed: number
  failed: number
  skipped: number
  pending: number
} {
  const steps = task.plan?.steps ?? []
  let completed = 0
  let failed = 0
  let skipped = 0
  let pending = 0
  for (const step of steps) {
    if (step.status === 'completed') completed += 1
    else if (step.status === 'failed') failed += 1
    else if (step.status === 'skipped') skipped += 1
    else pending += 1
  }
  return { expected: steps.length, completed, failed, skipped, pending }
}

function toolNameForEvent(
  event: AgentTaskEvent,
  task: AgentTaskRecord | undefined,
  stepToolNames: ReadonlyMap<string, string>
): string | undefined {
  if (event.toolName) return event.toolName
  if (event.stepId) {
    const fromSnapshot = task?.plan?.steps.find((step) => step.id === event.stepId)?.toolName
    if (fromSnapshot) return fromSnapshot
    const fromEvents = stepToolNames.get(event.stepId)
    if (fromEvents) return fromEvents
  }
  return undefined
}

/**
 * Summarizes a task and its event log into trajectory-level metrics.
 * Falls back to the snapshot's plan when the event log is empty.
 */
export function evaluateTrajectory(task: AgentTaskRecord, events: readonly AgentTaskEvent[] = []): TrajectorySummary {
  const counts = stepCounts(task)
  const stepToolNames = new Map<string, string>()
  // `plan.updated` messages are opaque counts; only step events carry ids.
  const toolCalls: TrajectoryToolCall[] = []
  const toolsCalled: string[] = []
  let retryCount = 0
  let errorCount = 0

  for (const event of events) {
    if (event.type === 'step.updated' && event.stepId && event.message) {
      // A tool step was marked running/completed/failed; its tool name comes from the snapshot plan.
      const toolName = toolNameForEvent({ ...event, toolName: undefined }, task, stepToolNames)
      if (toolName) {
        if (event.message === 'running') {
          toolCalls.push({ stepId: event.stepId, toolName, status: 'called', at: event.at })
          if (!toolsCalled.includes(toolName)) toolsCalled.push(toolName)
        } else if (event.message === 'completed') {
          toolCalls.push({ stepId: event.stepId, toolName, status: 'completed', at: event.at })
        } else if (event.message === 'failed') {
          toolCalls.push({ stepId: event.stepId, toolName, status: 'failed', at: event.at })
        }
      }
      if (event.message === 'running' && !toolName) {
        // Manual (no-tool) step start is not a tool call.
      }
    } else if (event.type === 'tool.requested' && event.toolName) {
      toolCalls.push({
        ...(event.stepId ? { stepId: event.stepId } : {}),
        toolName: event.toolName,
        status: 'called',
        at: event.at
      })
      if (!toolsCalled.includes(event.toolName)) toolsCalled.push(event.toolName)
    } else if (event.type === 'tool.approval.requested' && event.toolName) {
      toolCalls.push({
        ...(event.stepId ? { stepId: event.stepId } : {}),
        toolName: event.toolName,
        status: 'approval-requested',
        at: event.at
      })
    } else if (event.type === 'retry.scheduled') {
      retryCount += 1
    } else if (event.type === 'task.error') {
      errorCount += 1
    }
  }

  const startedAt = events.find((event) => event.type === 'state.changed' && event.to === 'RUNNING')?.at
  const finishedAt =
    [...events]
      .reverse()
      .find(
        (event) =>
          event.type === 'state.changed' &&
          (event.to === 'COMPLETED' || event.to === 'FAILED' || event.to === 'CANCELLED')
      )?.at ?? task.updatedAt
  const startedMs = parseTime(startedAt ?? task.createdAt)
  const finishedMs = parseTime(finishedAt)
  const durationMs =
    startedMs !== undefined && finishedMs !== undefined && finishedMs >= startedMs ? finishedMs - startedMs : undefined

  const completedOrSkipped = counts.completed + counts.skipped
  const planningQuality = counts.expected === 0 ? 0 : Math.min(1, completedOrSkipped / counts.expected)
  const recoveryRate = task.attempt > 1 && task.state === 'COMPLETED' ? 1 : 0
  const completedCalls = toolCalls.filter((call) => call.status === 'completed').length
  const terminalCalls = toolCalls.filter((call) => call.status === 'completed' || call.status === 'failed').length
  const toolSuccessRate = terminalCalls === 0 ? 0 : completedCalls / terminalCalls

  return {
    taskId: task.id,
    goal: task.goal,
    state: task.state,
    succeeded: task.state === 'COMPLETED',
    cancelled: task.state === 'CANCELLED',
    attempts: task.attempt,
    maxAttempts: task.maxAttempts,
    expectedSteps: counts.expected,
    completedSteps: counts.completed,
    failedSteps: counts.failed,
    skippedSteps: counts.skipped,
    pendingSteps: counts.pending,
    toolCalls,
    toolsCalled,
    retryCount,
    errorCount,
    ...(task.lastError ? { lastError: task.lastError } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(finishedAt ? { finishedAt } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    planningQuality,
    recoveryRate,
    toolSuccessRate,
    hasFinalResult: Boolean(task.result?.trim())
  }
}

/** Converts a trajectory summary into the evaluator's `EvaluatedCaseRun` shape. */
export function trajectoryToEvaluatedRun(summary: TrajectorySummary): {
  readonly id: string
  readonly success: boolean
  readonly attempts: number
  readonly completedSteps: number
  readonly latencyMs: number
  readonly error?: string
  readonly toolsCalled: readonly string[]
  readonly executionCost?: number
} {
  return {
    id: summary.taskId,
    success: summary.succeeded,
    attempts: summary.attempts,
    completedSteps: summary.completedSteps,
    latencyMs: summary.durationMs ?? 0,
    ...(summary.lastError ? { error: summary.lastError } : {}),
    toolsCalled: summary.toolsCalled
  }
}
