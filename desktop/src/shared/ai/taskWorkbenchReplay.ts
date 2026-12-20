/**
 * Offline replay stub for the Task Workbench UI (T01 / T04).
 *
 * Produces deterministic event streams for the documented scenarios so the renderer can be
 * built and tested without an ACP runtime. Replay events never touch the filesystem.
 */
import {
  buildUnifiedDiff,
  makeTaskEvent,
  type TaskApprovalRequest,
  type TaskEvent,
  type TaskEventPayloads,
  type TaskEventType,
  type TaskRecord,
  type TaskRuntimeId,
  type TaskState,
  createInitialTaskRecord
} from './taskWorkbench'

export type ReplayScenarioName = 'happy' | 'validation-retry' | 'reject' | 'cancel' | 'process-exit' | 'timeout'

export interface ReplayInput {
  readonly scenario: ReplayScenarioName
  readonly taskId?: string
  readonly runtime?: TaskRuntimeId
  readonly model?: string
  readonly sources?: readonly { name: string; sha256: string }[]
  readonly artifactContent?: string
  readonly baseHash?: string | null
}

const DEFAULT_ARTIFACT = ['a.md: Check invoice 842', 'a.md: Review quote 317', 'b.md: Schedule demo 625'].join('\n')

class ScriptBuilder {
  readonly events: TaskEvent[] = []
  private seq = 0
  private readonly taskId: string

  constructor(taskId: string) {
    this.taskId = taskId
  }

  emit<K extends TaskEventType>(type: K, payload: TaskEventPayloads[K]): void {
    this.seq += 1
    this.events.push(
      makeTaskEvent(
        this.taskId,
        this.seq,
        type,
        payload,
        new Date(Date.UTC(2026, 11, 20, 0, 0, this.seq)).toISOString()
      )
    )
  }

  to(...states: TaskState[]): void {
    for (const to of states) {
      const from =
        this.events.at(-1)?.type === 'state.changed' ? (this.events.at(-1)!.payload as { to: TaskState }).to : 'queued'
      this.emit('state.changed', { from, to })
    }
  }

  state(to: TaskState, from: TaskState): void {
    this.emit('state.changed', { from, to })
  }
}

export function buildReplayEvents(input: ReplayInput): TaskEvent[] {
  const taskId = input.taskId ?? 'replay-task-1'
  const runtime = input.runtime ?? 'hermes'
  const model = input.model ?? 'deepseek-v4.1-flash'
  const content = input.artifactContent ?? DEFAULT_ARTIFACT
  const builder = new ScriptBuilder(taskId)
  const hash = 'a'.repeat(64)
  const sources = input.sources ?? [
    { name: 'a.md', sha256: '1'.repeat(64) },
    { name: 'b.md', sha256: '2'.repeat(64) }
  ]

  builder.emit('task.created', {
    requestId: 'req-1',
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    runtime,
    model,
    inputHashes: sources
  })
  builder.emit('runtime.event', { kind: 'status', summary: 'Runtime preflight passed' })
  builder.state('preparing', 'queued')
  builder.emit('runtime.event', { kind: 'session', summary: 'Hermes session created' })
  builder.state('running', 'preparing')
  builder.emit('tool.event', { name: 'read_file', status: 'started', summary: 'Read inputs/a.md and inputs/b.md' })
  builder.emit('tool.event', { name: 'read_file', status: 'completed', summary: 'Read 2 files' })
  builder.emit('runtime.event', { kind: 'message', summary: 'Draft report.md prepared' })
  builder.state('validating', 'running')

  if (input.scenario === 'validation-retry') {
    builder.emit('validation.result', { ok: false, attempt: 1, issueCount: 1, summary: 'Missing line for b.md' })
    builder.state('running', 'validating')
    builder.emit('runtime.event', { kind: 'message', summary: 'Corrected report using validation issues' })
    builder.state('validating', 'running')
  }

  if (input.scenario === 'cancel') {
    builder.emit('state.changed', { from: 'validating', to: 'cancelling', reason: 'user_stop' })
    builder.emit('state.changed', { from: 'cancelling', to: 'cancelled', reason: 'cancelled_by_user' })
    return builder.events
  }

  if (input.scenario === 'process-exit') {
    builder.emit('task.failed', { code: 'process_exited', message: 'ACP connection closed', retryable: true })
    return builder.events
  }

  if (input.scenario === 'timeout') {
    builder.emit('task.failed', { code: 'timeout', message: 'Task timed out after 300s', retryable: true })
    return builder.events
  }

  builder.emit('validation.result', { ok: true, attempt: 1, issueCount: 0, summary: '3 of 3 lines match sources' })
  builder.state('awaitingApproval', 'validating')

  const approval: TaskApprovalRequest = {
    approvalId: `approval-${taskId}-1`,
    taskId,
    revision: 4,
    targetPath: 'report.md',
    baseHash: input.baseHash ?? null,
    candidateHash: hash,
    candidateContent: content,
    diff: buildUnifiedDiff('report.md', null, content),
    sources
  }
  builder.emit('approval.requested', { approval })
  builder.emit('artifact.ready', {
    artifact: { name: 'report.md', path: 'report.md', sha256: hash, bytes: content.length }
  })

  if (input.scenario === 'reject') {
    builder.emit('approval.resolved', { approvalId: approval.approvalId, approved: false })
    builder.emit('task.failed', { code: 'approval_rejected', message: 'Write rejected by user' })
    return builder.events
  }

  builder.emit('approval.resolved', { approvalId: approval.approvalId, approved: true })
  builder.state('committing', 'awaitingApproval')
  builder.emit('commit.intent', {
    approvalId: approval.approvalId,
    targetPath: approval.targetPath,
    candidateHash: approval.candidateHash,
    baseHash: approval.baseHash
  })
  builder.emit('commit.result', { ok: true, targetPath: approval.targetPath, sha256: hash })
  return builder.events
}

export function replayInitialRecord(input: ReplayInput): TaskRecord {
  return createInitialTaskRecord({
    id: input.taskId ?? 'replay-task-1',
    requestId: 'req-1',
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    runtime: input.runtime ?? 'hermes',
    model: input.model ?? 'deepseek-v4.1-flash',
    timestamp: '2026-12-20T00:00:00.000Z'
  })
}
