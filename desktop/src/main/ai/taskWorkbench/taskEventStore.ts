/**
 * T05 — Durable task event store.
 *
 * One directory per task under the configured base directory:
 *   <base>/index.json          requestId -> taskId (idempotent task creation)
 *   <base>/<taskId>/task.json  current snapshot derived from the event log
 *   <base>/<taskId>/events.jsonl append-only log, unique by (taskId, seq)
 *
 * Snapshots are written with temp-file + rename so a crash never leaves torn JSON.
 */
import fs from 'node:fs'
import path from 'node:path'

import {
  applyTaskEvent,
  createInitialTaskRecord,
  replayTaskEvents,
  type TaskCreateRequest,
  type TaskEvent,
  type TaskEventApplyResult,
  type TaskRecord
} from '@shared/ai/taskWorkbench'

export type AppendEventResult =
  | { readonly status: 'applied'; readonly task: TaskRecord }
  | { readonly status: 'duplicate'; readonly task: TaskRecord }
  | { readonly status: 'gap'; readonly task: TaskRecord; readonly missingFrom: number }
  | { readonly status: 'stale'; readonly task: TaskRecord }

export class TaskEventStoreError extends Error {
  readonly code: 'task_not_found' | 'invalid_task_id' | 'seq_conflict' | 'invalid_event'

  constructor(code: TaskEventStoreError['code'], message: string) {
    super(message)
    this.name = 'TaskEventStoreError'
    this.code = code
  }
}

export interface CreateTaskInput extends TaskCreateRequest {
  readonly id?: string
}

/** Persisted sidecar used to revalidate a pending approval after a restart. */
export interface TaskApprovalContext {
  readonly sourceRoot: string
  readonly targetRoot: string
  readonly outputName: string
  readonly stagingRoot: string
}

const SAFE_TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

function atomicWrite(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, content, 'utf8')
  fs.renameSync(temp, filePath)
}

export class TaskEventStore {
  private readonly baseDir: string
  private readonly now: () => string

  constructor(options: { baseDir: string; now?: () => string }) {
    this.baseDir = path.resolve(options.baseDir)
    this.now = options.now ?? (() => new Date().toISOString())
    fs.mkdirSync(this.baseDir, { recursive: true })
  }

  private taskDir(taskId: string): string {
    if (!SAFE_TASK_ID.test(taskId)) {
      throw new TaskEventStoreError('invalid_task_id', `Invalid task id: ${taskId}`)
    }
    return path.join(this.baseDir, taskId)
  }

  private indexPath(): string {
    return path.join(this.baseDir, 'index.json')
  }

  private readIndex(): Record<string, string> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.indexPath(), 'utf8'))
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
    } catch {
      return {}
    }
  }

  private writeIndex(index: Record<string, string>): void {
    atomicWrite(this.indexPath(), JSON.stringify(index, null, 2))
  }

  /** Idempotent: the same requestId always returns the original task. */
  createTask(input: CreateTaskInput): { task: TaskRecord; created: boolean } {
    if (!input.requestId || !input.requestId.trim()) {
      throw new TaskEventStoreError('invalid_event', 'requestId is required')
    }
    const index = this.readIndex()
    const existingId = index[input.requestId]
    if (existingId) {
      const existing = this.getTask(existingId)
      if (existing) return { task: existing, created: false }
    }

    const id = input.id ?? crypto.randomUUID()
    const dir = this.taskDir(id)
    if (fs.existsSync(dir)) {
      throw new TaskEventStoreError('invalid_task_id', `Task directory already exists: ${id}`)
    }
    fs.mkdirSync(dir, { recursive: true })
    const timestamp = this.now()
    const task = createInitialTaskRecord({
      id,
      requestId: input.requestId,
      sessionId: input.sessionId,
      workspaceId: input.workspaceId,
      runtime: input.runtime,
      model: input.model,
      timestamp
    })
    this.writeSnapshot(task)
    atomicWrite(path.join(dir, 'meta.json'), JSON.stringify(task))
    atomicWrite(path.join(dir, 'events.jsonl'), '')
    index[input.requestId] = id
    this.writeIndex(index)
    return { task, created: true }
  }

  private snapshotPath(taskId: string): string {
    return path.join(this.taskDir(taskId), 'task.json')
  }

  private eventsPath(taskId: string): string {
    return path.join(this.taskDir(taskId), 'events.jsonl')
  }

  private approvalContextPath(taskId: string): string {
    return path.join(this.taskDir(taskId), 'approval-context.json')
  }

  saveApprovalContext(taskId: string, context: TaskApprovalContext): void {
    atomicWrite(this.approvalContextPath(taskId), JSON.stringify(context, null, 2))
  }

  getApprovalContext(taskId: string): TaskApprovalContext | undefined {
    if (!SAFE_TASK_ID.test(taskId)) return undefined
    try {
      const parsed = JSON.parse(fs.readFileSync(this.approvalContextPath(taskId), 'utf8'))
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.sourceRoot === 'string' &&
        typeof parsed.targetRoot === 'string' &&
        typeof parsed.outputName === 'string' &&
        typeof parsed.stagingRoot === 'string'
      ) {
        return parsed as TaskApprovalContext
      }
    } catch {
      // missing or unreadable sidecar
    }
    return undefined
  }

  clearApprovalContext(taskId: string): void {
    if (!SAFE_TASK_ID.test(taskId)) return
    try {
      fs.rmSync(this.approvalContextPath(taskId), { force: true })
    } catch {
      // best effort cleanup
    }
  }

  private writeSnapshot(task: TaskRecord): void {
    atomicWrite(this.snapshotPath(task.id), JSON.stringify(task, null, 2))
  }

  private readSnapshot(taskId: string): TaskRecord | undefined {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.snapshotPath(taskId), 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.id === taskId) return parsed as TaskRecord
    } catch {
      // fall through to log recovery
    }
    return undefined
  }

  private readMeta(taskId: string): TaskRecord | undefined {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this.taskDir(taskId), 'meta.json'), 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.id === taskId) return parsed as TaskRecord
    } catch {
      // no metadata available
    }
    return undefined
  }

  getTask(taskId: string): TaskRecord | undefined {
    if (!SAFE_TASK_ID.test(taskId)) return undefined
    if (!fs.existsSync(this.taskDir(taskId))) return undefined
    const snapshot = this.readSnapshot(taskId)
    const events = this.readEvents(taskId)
    const maxSeq = events.reduce((max, event) => Math.max(max, event.seq), 0)
    if (!snapshot) return this.recoverTask(taskId)
    if (maxSeq > snapshot.lastSeq) {
      const rebuilt = this.rebuild(snapshot, events)
      this.writeSnapshot(rebuilt)
      return rebuilt
    }
    return snapshot
  }

  private rebuild(initial: TaskRecord, events: readonly TaskEvent[]): TaskRecord {
    const base = { ...initial, state: 'queued' as const, revision: 0, attempt: 0, lastSeq: 0 }
    const { artifact: _a, pendingApproval: _p, error: _e, ...clean } = base
    return replayTaskEvents(clean, events)
  }

  /**
   * Recomputes a task from its log. Used after a crash; safe to call repeatedly.
   * If the log does not start with task.created the snapshot is returned unchanged.
   */
  recoverTask(taskId: string): TaskRecord | undefined {
    if (!SAFE_TASK_ID.test(taskId)) return undefined
    const snapshot = this.readSnapshot(taskId) ?? this.readMeta(taskId)
    if (!snapshot) return undefined
    const events = this.readEvents(taskId)
    if (events.length === 0) {
      this.writeSnapshot(snapshot)
      return snapshot
    }
    const rebuilt = this.rebuild(snapshot, events)
    this.writeSnapshot(rebuilt)
    return rebuilt
  }

  recoverAll(): TaskRecord[] {
    const tasks: TaskRecord[] = []
    for (const name of fs.readdirSync(this.baseDir)) {
      if (!SAFE_TASK_ID.test(name)) continue
      const dir = path.join(this.baseDir, name)
      if (!fs.statSync(dir).isDirectory()) continue
      const recovered = this.recoverTask(name)
      if (recovered) tasks.push(recovered)
    }
    return tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  readEvents(taskId: string, fromSeq = 1, toSeq = Number.MAX_SAFE_INTEGER): TaskEvent[] {
    const file = this.eventsPath(taskId)
    if (!fs.existsSync(file)) return []
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    const events: TaskEvent[] = []
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue
      try {
        const event = JSON.parse(line) as TaskEvent
        if (
          event &&
          typeof event === 'object' &&
          event.taskId === taskId &&
          Number.isInteger(event.seq) &&
          event.seq >= fromSeq &&
          event.seq <= toSeq
        ) {
          events.push(event)
        }
      } catch {
        // A crash may leave a torn trailing line; only tolerate it at the end of the log.
        if (index < lines.length - 1) {
          throw new TaskEventStoreError('invalid_event', `Corrupted event log for task ${taskId} at line ${index + 1}`)
        }
      }
    }
    return events.sort((a, b) => a.seq - b.seq)
  }

  appendEvent(event: TaskEvent): AppendEventResult {
    const task = this.getTask(event.taskId)
    if (!task) throw new TaskEventStoreError('task_not_found', `Unknown task: ${event.taskId}`)

    if (event.seq <= task.lastSeq) {
      const existing = this.readEvents(event.taskId, event.seq, event.seq)[0]
      if (!existing) return { status: 'duplicate', task }
      if (existing.eventId === event.eventId) return { status: 'duplicate', task }
      throw new TaskEventStoreError(
        'seq_conflict',
        `Task ${event.taskId} seq ${event.seq} already holds event ${existing.eventId}`
      )
    }
    if (event.seq > task.lastSeq + 1) {
      return { status: 'gap', task, missingFrom: task.lastSeq + 1 }
    }

    const applied = applyTaskEvent(task, event)
    if (applied.status !== 'applied') {
      return { status: applied.status === 'gap' ? 'stale' : applied.status, task: applied.task } as AppendEventResult
    }

    fs.appendFileSync(this.eventsPath(event.taskId), `${JSON.stringify(event)}\n`, 'utf8')
    this.writeSnapshot(applied.task)
    return { status: 'applied', task: applied.task }
  }

  listTasks(): TaskRecord[] {
    const tasks: TaskRecord[] = []
    for (const name of fs.readdirSync(this.baseDir)) {
      if (!SAFE_TASK_ID.test(name)) continue
      const dir = path.join(this.baseDir, name)
      if (!fs.statSync(dir).isDirectory()) continue
      const task = this.getTask(name)
      if (task) tasks.push(task)
    }
    return tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  }
}

export type { TaskEventApplyResult }
