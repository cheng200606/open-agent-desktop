/**
 * Phase 3 Failure Analyzer (OA-012).
 *
 * Classifies failed generic Agent Task traces into actionable failure
 * categories (model / prompt / skill / memory / tool / approval / runtime /
 * cancellation / unknown) and aggregates frequency so the self-improvement
 * loop (OA-015) can pick an optimization operator. Pure and Electron-free.
 */
import { classifyErrorCategory } from '../../utils/errorCategory'
import type { AgentTaskEvent, AgentTaskRecord, AgentTaskState } from './agentTask'
import { evaluateTrajectory, type TrajectorySummary } from './trajectoryEvaluator'

export type FailureLayer =
  | 'model'
  | 'prompt'
  | 'skill'
  | 'memory'
  | 'tool'
  | 'approval'
  | 'runtime'
  | 'cancelled'
  | 'unknown'

export type FailureKind =
  | 'transient'
  | 'rate_limited'
  | 'auth'
  | 'quota'
  | 'context_length'
  | 'invalid_plan'
  | 'tool_failed'
  | 'approval_denied'
  | 'checkpoint_failed'
  | 'cancelled'
  | 'unknown'

export interface FailureEvidence {
  readonly taskId: string
  readonly state: AgentTaskState
  readonly kind: FailureKind
  readonly layer: FailureLayer
  readonly error: string
  readonly attempt: number
  readonly retryCount: number
  readonly failedStepId?: string
  readonly failedToolName?: string
  readonly at?: string
}

export interface FailureAggregate {
  readonly failures: readonly FailureEvidence[]
  readonly totalFailures: number
  /** Failure counts per kind, highest frequency first (stable by kind name on ties). */
  readonly byKind: readonly { readonly kind: FailureKind; readonly count: number }[]
  readonly byLayer: readonly { readonly layer: FailureLayer; readonly count: number }[]
  /** Most frequent failure kind, or undefined when there are no failures. */
  readonly dominantKind?: FailureKind
  readonly dominantLayer?: FailureLayer
  readonly transientRecovered: number
  readonly describedTotal: number
}

const KIND_TO_LAYER: Readonly<Record<FailureKind, FailureLayer>> = {
  transient: 'runtime',
  rate_limited: 'model',
  auth: 'model',
  quota: 'model',
  context_length: 'prompt',
  invalid_plan: 'prompt',
  tool_failed: 'tool',
  approval_denied: 'approval',
  checkpoint_failed: 'runtime',
  cancelled: 'cancelled',
  unknown: 'unknown'
}

function layerForKind(kind: FailureKind): FailureLayer {
  return KIND_TO_LAYER[kind]
}

function kindFromError(error: string | undefined, events: readonly AgentTaskEvent[]): FailureKind {
  const hasApproval = events.some((event) => event.type === 'tool.approval.requested')
  if (hasApproval) {
    // A denial surfaces as a failed tool step after an approval request.
    const denied = events.some((event) => event.type === 'step.updated' && event.message === 'failed')
    if (denied) return 'approval_denied'
  }
  const text = error?.trim() ?? ''
  if (!text) return 'unknown'
  if (/could not save task checkpoint/i.test(text)) return 'checkpoint_failed'
  if (/invalid or duplicate plan steps/i.test(text)) return 'invalid_plan'
  const category = classifyErrorCategory({ text })
  switch (category) {
    case 'rate_limit':
      return 'rate_limited'
    case 'auth':
    case 'permission':
    case 'region':
      return 'auth'
    case 'quota':
    case 'payload':
    case 'model':
    case 'deprecated':
      return 'quota'
    case 'context_length':
      return 'context_length'
    case 'mcp':
    case 'parse':
    case 'server':
      return 'transient'
    case 'network':
    case 'proxy':
    case 'stream':
      return /timeout|timed out|temporarily|connection reset|econnreset|econnrefused|502|503|504/i.test(text)
        ? 'transient'
        : 'tool_failed'
    default:
      return /tool .*failed|step failed|not registered|tool failed/i.test(text) ? 'tool_failed' : 'unknown'
  }
}

function failedStepOf(
  task: AgentTaskRecord,
  events: readonly AgentTaskEvent[]
): { readonly stepId?: string; readonly toolName?: string } {
  const failedEvent = [...events].reverse().find((event) => event.type === 'step.updated' && event.message === 'failed')
  const stepId = failedEvent?.stepId
  if (!stepId) {
    const failedStep = task.plan?.steps.find((step) => step.status === 'failed')
    return failedStep
      ? { stepId: failedStep.id, ...(failedStep.toolName ? { toolName: failedStep.toolName } : {}) }
      : {}
  }
  const toolName = task.plan?.steps.find((step) => step.id === stepId)?.toolName
  return { stepId, ...(toolName ? { toolName } : {}) }
}

/**
 * Classifies one task's failure. Returns undefined when the task did not fail
 * in a reportable way (completed, or cancelled without an error).
 */
export function analyzeTaskFailure(
  task: AgentTaskRecord,
  events: readonly AgentTaskEvent[] = []
): FailureEvidence | undefined {
  if (task.state === 'COMPLETED') return undefined
  if (task.state === 'CANCELLED') {
    const error = task.lastError ?? 'cancelled'
    return {
      taskId: task.id,
      state: task.state,
      kind: 'cancelled',
      layer: layerForKind('cancelled'),
      error,
      attempt: task.attempt,
      retryCount: events.filter((event) => event.type === 'retry.scheduled').length,
      at: task.updatedAt
    }
  }
  if (task.state !== 'FAILED') return undefined
  const error = task.lastError?.trim() || 'task failed without a recorded error'
  const kind = kindFromError(task.lastError, events)
  const failedStep = failedStepOf(task, events)
  return {
    taskId: task.id,
    state: task.state,
    kind,
    layer: layerForKind(kind),
    error,
    attempt: task.attempt,
    retryCount: events.filter((event) => event.type === 'retry.scheduled').length,
    ...(failedStep.stepId ? { failedStepId: failedStep.stepId } : {}),
    ...(failedStep.toolName ? { failedToolName: failedStep.toolName } : {}),
    at: task.updatedAt
  }
}

function aggregateCounts<T extends string>(values: readonly T[]): { readonly name: T; readonly count: number }[] {
  const counts = new Map<T, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name))
}

export interface FailureAnalysis {
  readonly summary: TrajectorySummary
  readonly evidence?: FailureEvidence
}

/** Analyzes a single task trace (trajectory summary + optional failure evidence). */
export function analyzeTaskTrace(task: AgentTaskRecord, events: readonly AgentTaskEvent[] = []): FailureAnalysis {
  return {
    summary: evaluateTrajectory(task, events),
    ...(analyzeTaskFailure(task, events) ? { evidence: analyzeTaskFailure(task, events) } : {})
  }
}

/**
 * Aggregates failures across many traces. `transientRecovered` counts tasks
 * that failed at least once but ended COMPLETED (successful recovery).
 */
export function analyzeFailures(
  inputs: readonly { readonly task: AgentTaskRecord; readonly events?: readonly AgentTaskEvent[] }[]
): FailureAggregate {
  const failures: FailureEvidence[] = []
  let transientRecovered = 0
  for (const { task, events } of inputs) {
    const traceEvents = events ?? []
    const evidence = analyzeTaskFailure(task, traceEvents)
    if (evidence) failures.push(evidence)
    if (task.state === 'COMPLETED' && task.attempt > 0) transientRecovered += 1
  }
  const byKind = aggregateCounts(failures.map((failure) => failure.kind))
  const byLayer = aggregateCounts(failures.map((failure) => failure.layer))
  return {
    failures,
    totalFailures: failures.length,
    byKind: byKind.map((entry) => ({ kind: entry.name, count: entry.count })),
    byLayer: byLayer.map((entry) => ({ layer: entry.name, count: entry.count })),
    ...(byKind[0] ? { dominantKind: byKind[0].name } : {}),
    ...(byLayer[0] ? { dominantLayer: byLayer[0].name } : {}),
    transientRecovered,
    describedTotal: inputs.length
  }
}
