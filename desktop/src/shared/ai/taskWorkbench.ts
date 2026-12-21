/**
 * M2 Task Workbench public contract (T01).
 *
 * Shared by main process, preload and renderer. Treat field names and state
 * transitions as frozen for M2; additive optional fields require a schema bump.
 */

export const TASK_WORKBENCH_SCHEMA_VERSION = 2 as const
export const TASK_WORKBENCH_FLAG_ENV = 'CS_TASK_WORKBENCH'

export type TaskRuntimeId = 'hermes' | 'dsh'

export type TaskState =
  | 'queued'
  | 'preparing'
  | 'running'
  | 'validating'
  | 'awaitingApproval'
  | 'committing'
  | 'cancelling'
  | 'succeeded'
  | 'failed'
  | 'rejected'
  | 'cancelled'
  | 'interrupted'

export type TaskFailureCode =
  | 'gateway_offline'
  | 'upstream_rejected'
  | 'context_window_insufficient'
  | 'start_timeout'
  | 'runtime_unavailable'
  | 'isolation_unverified'
  | 'validation_failed'
  | 'approval_rejected'
  | 'approval_stale'
  | 'approval_replayed'
  | 'target_changed'
  | 'candidate_changed'
  | 'input_changed'
  | 'write_failed'
  | 'disk_full'
  | 'timeout'
  | 'process_exited'
  | 'cancelled_by_user'
  | 'mcp_disconnected'
  | 'mcp_unauthorized'
  | 'unsupported_format'
  | 'internal_error'

export type TaskErrorCode = TaskFailureCode

export type TaskEventType =
  | 'task.created'
  | 'state.changed'
  | 'runtime.event'
  | 'tool.event'
  | 'validation.result'
  | 'approval.requested'
  | 'approval.resolved'
  | 'commit.intent'
  | 'commit.result'
  | 'artifact.ready'
  | 'task.failed'

export interface TaskSourceHash {
  readonly name: string
  readonly sha256: string
}

export interface TaskArtifact {
  readonly name: string
  readonly path: string
  readonly sha256: string
  readonly bytes: number
}

export interface TaskApprovalRequest {
  readonly approvalId: string
  readonly taskId: string
  readonly revision: number
  readonly targetPath: string
  /** SHA-256 of the existing target file, or null when the target does not exist. */
  readonly baseHash: string | null
  readonly candidateHash: string
  readonly candidateContent: string
  readonly diff: string
  readonly sources: readonly TaskSourceHash[]
}

export type TaskApprovalRequestedReason = 'restart_revalidation'

export interface TaskError {
  readonly code: TaskFailureCode
  readonly message: string
  readonly retryable?: boolean
}

export interface TaskRecord {
  readonly id: string
  /** Client-supplied idempotency key; a repeated send returns the same task. */
  readonly requestId: string
  readonly sessionId: string
  readonly workspaceId: string
  readonly runtime: TaskRuntimeId
  readonly model: string
  readonly state: TaskState
  readonly revision: number
  readonly attempt: number
  readonly lastSeq: number
  readonly inputHashes: readonly TaskSourceHash[]
  readonly artifact?: TaskArtifact
  readonly pendingApproval?: TaskApprovalRequest
  readonly error?: TaskError
  readonly createdAt: string
  readonly updatedAt: string
}

export interface TaskEventBase {
  readonly taskId: string
  readonly seq: number
  readonly eventId: string
  readonly timestamp: string
  readonly type: TaskEventType
}

export type TaskEventPayloads = {
  'task.created': {
    requestId: string
    sessionId: string
    workspaceId: string
    runtime: TaskRuntimeId
    model: string
    inputHashes: readonly TaskSourceHash[]
  }
  'state.changed': { from: TaskState; to: TaskState; reason?: string }
  'runtime.event': { kind: 'session' | 'message' | 'thinking' | 'status'; summary: string }
  'tool.event': { name: string; status: 'started' | 'completed' | 'denied'; summary: string }
  'validation.result': { ok: boolean; attempt: number; issueCount: number; summary: string }
  'approval.requested': { approval: TaskApprovalRequest; reason?: TaskApprovalRequestedReason }
  'approval.resolved': { approvalId: string; approved: boolean }
  'commit.intent': { approvalId: string; targetPath: string; candidateHash: string; baseHash: string | null }
  'commit.result': { ok: boolean; targetPath: string; sha256?: string; errorCode?: TaskFailureCode }
  'artifact.ready': { artifact: TaskArtifact }
  'task.failed': { code: TaskFailureCode; message: string; retryable?: boolean }
}

export type TaskEvent = {
  [K in TaskEventType]: TaskEventBase & { type: K; payload: TaskEventPayloads[K] }
}[TaskEventType]

export const TERMINAL_TASK_STATES: readonly TaskState[] = [
  'succeeded',
  'failed',
  'rejected',
  'cancelled',
  'interrupted'
]

export const TASK_TRANSITIONS: Readonly<Record<TaskState, readonly TaskState[]>> = {
  queued: ['preparing', 'cancelling', 'failed', 'interrupted'],
  preparing: ['running', 'cancelling', 'failed', 'interrupted'],
  running: ['validating', 'cancelling', 'failed', 'interrupted'],
  // `succeeded` directly from validating is only for the "no pending items -> write nothing" convention.
  validating: ['running', 'awaitingApproval', 'succeeded', 'cancelling', 'failed', 'interrupted'],
  awaitingApproval: ['committing', 'rejected', 'cancelling', 'failed', 'interrupted'],
  committing: ['succeeded', 'failed', 'interrupted'],
  cancelling: ['cancelled', 'failed', 'interrupted'],
  succeeded: [],
  failed: [],
  rejected: [],
  cancelled: [],
  interrupted: []
}

export const MAX_VALIDATION_ATTEMPTS = 2
export const MAX_READONLY_RETRIES = 2

export function isTerminalTaskState(state: TaskState): boolean {
  return TERMINAL_TASK_STATES.includes(state)
}

export function canTransitionTask(from: TaskState, to: TaskState): boolean {
  return TASK_TRANSITIONS[from]?.includes(to) ?? false
}

/** Corrections are only allowed from validating back to running, once (attempt 1 -> 2). */
export function canRequestCorrection(task: Pick<TaskRecord, 'state' | 'attempt'>): boolean {
  // attempt counts corrections already performed; only one correction turn is allowed.
  return task.state === 'validating' && task.attempt + 1 < MAX_VALIDATION_ATTEMPTS
}

export function readTaskWorkbenchFlag(value: string | undefined | null): boolean {
  if (value == null || value.trim() === '') return true
  const normalized = value.trim().toLowerCase()
  return !(normalized === '0' || normalized === 'false' || normalized === 'off' || normalized === 'no')
}

export function isTaskWorkbenchEnabled(env: Record<string, string | undefined> = {}): boolean {
  return readTaskWorkbenchFlag(env[TASK_WORKBENCH_FLAG_ENV])
}

export interface TaskCreateRequest {
  readonly requestId: string
  readonly sessionId: string
  readonly workspaceId: string
  readonly runtime: TaskRuntimeId
  readonly model: string
  readonly prompt: string
}

export interface TaskDecisionRequest {
  readonly taskId: string
  readonly expectedRevision: number
  readonly approvalId: string
}

export interface TaskStopRequest {
  readonly taskId: string
  readonly expectedRevision: number
}

export type TaskEventApplyResult =
  | { readonly status: 'applied'; readonly task: TaskRecord }
  | { readonly status: 'duplicate'; readonly task: TaskRecord }
  | { readonly status: 'gap'; readonly task: TaskRecord; readonly missingFrom: number }
  | { readonly status: 'stale'; readonly task: TaskRecord }

export function createInitialTaskRecord(input: {
  id: string
  requestId: string
  sessionId: string
  workspaceId: string
  runtime: TaskRuntimeId
  model: string
  timestamp: string
}): TaskRecord {
  return {
    id: input.id,
    requestId: input.requestId,
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
    runtime: input.runtime,
    model: input.model,
    state: 'queued',
    revision: 0,
    attempt: 0,
    lastSeq: 0,
    inputHashes: [],
    createdAt: input.timestamp,
    updatedAt: input.timestamp
  }
}

function applyStateChange(task: TaskRecord, to: TaskState, _reason?: string): TaskRecord | undefined {
  if (!canTransitionTask(task.state, to)) return undefined
  // A pending approval is only meaningful while the task is awaiting approval;
  // any transition away from that state invalidates the card.
  const { pendingApproval: _cleared, ...rest } = task
  return {
    ...rest,
    state: to,
    revision: task.revision + 1,
    attempt: to === 'running' && task.state === 'validating' ? task.attempt + 1 : task.attempt,
    updatedAt: task.updatedAt
  }
}

/**
 * Pure reducer. Events with seq <= lastSeq are duplicates/stale and never mutate
 * the record; a seq > lastSeq + 1 signals a gap that the caller must backfill.
 * Terminal records never move, so late events cannot overwrite a final result.
 */
export function applyTaskEvent(task: TaskRecord, event: TaskEvent, timestamp?: string): TaskEventApplyResult {
  if (event.taskId !== task.id) return { status: 'stale', task }
  if (isTerminalTaskState(task.state)) return { status: 'stale', task }
  if (event.seq <= task.lastSeq) return { status: 'duplicate', task }
  if (event.seq > task.lastSeq + 1) return { status: 'gap', task, missingFrom: task.lastSeq + 1 }

  const at = timestamp ?? event.timestamp
  let next: TaskRecord | undefined

  switch (event.type) {
    case 'task.created': {
      const { inputHashes } = event.payload
      next = { ...task, inputHashes, updatedAt: at }
      break
    }
    case 'state.changed': {
      next = applyStateChange(task, event.payload.to, event.payload.reason)
      if (next) next = { ...next, updatedAt: at }
      break
    }
    case 'tool.event':
    case 'runtime.event':
    case 'validation.result':
    case 'commit.intent':
      next = { ...task, updatedAt: at }
      break
    case 'approval.requested': {
      if (task.state !== 'awaitingApproval') return { status: 'stale', task }
      // Re-issued approvals (e.g. after restart revalidation) carry their own fresh revision so
      // the previous approval id and revision can never be replayed.
      next = {
        ...task,
        revision: Math.max(task.revision, event.payload.approval.revision),
        pendingApproval: event.payload.approval,
        updatedAt: at
      }
      break
    }
    case 'approval.resolved': {
      if (!task.pendingApproval || task.pendingApproval.approvalId !== event.payload.approvalId) {
        return { status: 'stale', task }
      }
      const { pendingApproval: _cleared, ...rest } = task
      next = { ...rest, updatedAt: at }
      break
    }
    case 'artifact.ready': {
      next = { ...task, artifact: event.payload.artifact, updatedAt: at }
      break
    }
    case 'commit.result': {
      if (event.payload.ok) {
        if (task.state !== 'committing') return { status: 'stale', task }
        const sha = event.payload.sha256
        next = {
          ...applyStateChange(task, 'succeeded')!,
          updatedAt: at,
          ...(task.artifact && sha ? { artifact: { ...task.artifact, sha256: sha } } : {})
        }
      } else {
        const failed = applyStateChange(task, 'failed')
        if (!failed) return { status: 'stale', task }
        next = {
          ...failed,
          updatedAt: at,
          error: {
            code: event.payload.errorCode ?? 'write_failed',
            message: `Commit failed: ${event.payload.errorCode ?? 'write_failed'}`
          }
        }
      }
      break
    }
    case 'task.failed': {
      const to: TaskState = event.payload.code === 'approval_rejected' ? 'rejected' : 'failed'
      const failed = applyStateChange(task, to)
      if (!failed) return { status: 'stale', task }
      next = {
        ...failed,
        updatedAt: at,
        error: {
          code: event.payload.code,
          message: event.payload.message,
          ...(event.payload.retryable != null ? { retryable: event.payload.retryable } : {})
        }
      }
      break
    }
  }

  if (!next) return { status: 'stale', task }
  return { status: 'applied', task: { ...next, lastSeq: event.seq } }
}

/** Rebuilds the current record from a possibly duplicated / out-of-order log. */
export function replayTaskEvents(initial: TaskRecord, events: readonly TaskEvent[]): TaskRecord {
  let task = initial
  let pending: TaskEvent[] = []
  let progressed = true
  const seen = new Set<number>()
  for (const event of events) {
    if (seen.has(event.seq)) continue
    const result = applyTaskEvent(task, event)
    if (result.status === 'applied') {
      task = result.task
      seen.add(event.seq)
    } else if (result.status === 'gap') {
      pending.push(event)
    }
  }
  while (progressed) {
    progressed = false
    const nextPending: TaskEvent[] = []
    for (const event of pending) {
      const result = applyTaskEvent(task, event)
      if (result.status === 'applied') {
        task = result.task
        seen.add(event.seq)
        progressed = true
      } else if (result.status === 'gap') {
        nextPending.push(event)
      }
    }
    pending = nextPending
  }
  return task
}

/** Deterministic event helper so replay fixtures and hosts produce identical IDs. */
export function makeTaskEvent<K extends TaskEventType>(
  taskId: string,
  seq: number,
  type: K,
  payload: TaskEventPayloads[K],
  timestamp = '2026-12-20T00:00:00.000Z'
): Extract<TaskEvent, { type: K }> {
  return {
    taskId,
    seq,
    eventId: `${taskId}:${seq}`,
    timestamp,
    type,
    payload
  } as Extract<TaskEvent, { type: K }>
}

/** Diff preview shared by approval UI and commit gate tests. */
export function buildUnifiedDiff(targetName: string, before: string | null, after: string): string {
  const beforeLines = before == null ? [] : before.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const afterLines = after.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  const lines: string[] = [`--- ${before == null ? '/dev/null' : `a/${targetName}`}`, `+++ b/${targetName}`]
  if (before == null) {
    lines.push(`@@ -0,0 +1,${afterLines.length} @@`)
    for (const line of afterLines) lines.push(`+${line}`)
    return lines.join('\n')
  }
  lines.push(`@@ -1,${beforeLines.length} +1,${afterLines.length} @@`)
  for (const line of beforeLines) lines.push(`-${line}`)
  for (const line of afterLines) lines.push(`+${line}`)
  return lines.join('\n')
}
