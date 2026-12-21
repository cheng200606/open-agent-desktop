/**
 * T05 — Durable task event store.
 *
 * One directory per task under the configured base directory:
 *   <base>/index.json          requestId -> taskId (idempotent task creation)
 *   <base>/<taskId>/task.json  current snapshot derived from the event log
 *   <base>/<taskId>/events.jsonl append-only log, unique by (taskId, seq)
 *   <base>/<taskId>/target-root.json persistent destination for verified artifacts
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

import type { CommitTemp } from './commitGate'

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
  readonly commitTemp?: CommitTemp
  readonly sourceRoot: string
  readonly targetRoot: string
  readonly outputName: string
  readonly stagingRoot: string
}

const SAFE_TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

interface LogPosition {
  readonly logStamp: string
  readonly snapshotStamp: string
  readonly lastSeq: number
  /** A crash can interrupt the last record either inside JSON or just before its newline. */
  readonly tail?: number | 'needs-newline'
}

function fileStamp(file: string): string {
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false })
  return stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : ''
}

function atomicWrite(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temp = `${filePath}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temp, filePath)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // Preserve the original failure if the temporary file is also inaccessible.
    }
    throw error
  }
}

export class TaskEventStore {
  private readonly baseDir: string
  private readonly now: () => string
  private readonly positions = new Map<string, LogPosition>()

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

  /** Keep the destination available to history after the temporary approval context is cleared. */
  saveTargetRoot(taskId: string, root: string): void {
    if (!path.isAbsolute(root) || root.includes('\0')) {
      throw new TaskEventStoreError('invalid_event', 'Expected an absolute task destination')
    }
    const dir = this.taskDir(taskId)
    if (!fs.existsSync(dir)) throw new TaskEventStoreError('task_not_found', `Unknown task: ${taskId}`)
    atomicWrite(path.join(dir, 'target-root.json'), JSON.stringify({ targetRoot: path.resolve(root) }))
  }

  getTargetRoot(taskId: string): string | undefined {
    if (!SAFE_TASK_ID.test(taskId)) return undefined
    try {
      const { targetRoot } = JSON.parse(fs.readFileSync(path.join(this.taskDir(taskId), 'target-root.json'), 'utf8'))
      if (typeof targetRoot === 'string' && path.isAbsolute(targetRoot) && !targetRoot.includes('\0')) {
        return targetRoot
      }
    } catch {
      // Older tasks have no durable destination. Never substitute the current working directory.
    }
    return undefined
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

  private readRecord(taskId: string, name: 'task.json' | 'meta.json'): TaskRecord | undefined {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this.taskDir(taskId), name), 'utf8'))
      if (parsed?.id === taskId && typeof parsed.createdAt === 'string' && Number.isSafeInteger(parsed.lastSeq)) {
        return parsed as TaskRecord
      }
    } catch {
      // Each record is recoverable from the other record and the log.
    }
    return undefined
  }

  getTask(taskId: string): TaskRecord | undefined {
    if (!SAFE_TASK_ID.test(taskId)) return undefined
    const snapshot = this.readRecord(taskId, 'task.json')
    const position = this.positions.get(taskId)
    if (
      snapshot &&
      position &&
      position.lastSeq === snapshot.lastSeq &&
      position.snapshotStamp === fileStamp(this.snapshotPath(taskId)) &&
      position.logStamp === fileStamp(this.eventsPath(taskId))
    ) {
      return snapshot
    }
    return this.restoreFromLog(taskId, snapshot)
  }

  private restoreFromLog(taskId: string, snapshot: TaskRecord | undefined): TaskRecord | undefined {
    const initial = this.readRecord(taskId, 'meta.json') ?? snapshot
    if (!initial) return undefined
    const logStamp = fileStamp(this.eventsPath(taskId))
    const { events, tail } = this.readLog(taskId)
    const lastSeq = events.at(-1)?.seq ?? 0
    const base = createInitialTaskRecord({ ...initial, timestamp: initial.createdAt })
    let rebuilt: TaskRecord
    try {
      rebuilt = replayTaskEvents(base, events)
    } catch {
      throw new TaskEventStoreError('invalid_event', `Invalid event payload for task ${taskId}`)
    }
    if (rebuilt.lastSeq !== lastSeq || (snapshot && snapshot.lastSeq > lastSeq)) {
      throw new TaskEventStoreError('invalid_event', `Incomplete event history for task ${taskId}`)
    }
    if (JSON.stringify(rebuilt) !== JSON.stringify(snapshot)) this.writeSnapshot(rebuilt)
    this.positions.set(taskId, { logStamp, snapshotStamp: fileStamp(this.snapshotPath(taskId)), lastSeq, tail })
    return rebuilt
  }

  /** Force log replay even when the task has not changed on disk. */
  recoverTask(taskId: string): TaskRecord | undefined {
    if (!SAFE_TASK_ID.test(taskId)) return undefined
    return this.restoreFromLog(taskId, this.readRecord(taskId, 'task.json'))
  }

  recoverAll(): TaskRecord[] {
    this.positions.clear()
    return this.listTasks()
  }

  readEvents(taskId: string, fromSeq = 1, toSeq = Number.MAX_SAFE_INTEGER): TaskEvent[] {
    return this.readLog(taskId).events.filter((event) => event.seq >= fromSeq && event.seq <= toSeq)
  }

  private readLog(taskId: string): { events: TaskEvent[]; tail?: LogPosition['tail'] } {
    const file = this.eventsPath(taskId)
    if (!fs.existsSync(file)) return { events: [] }
    const bytes = fs.readFileSync(file)
    const lines = bytes.toString('utf8').split('\n')
    let tail: LogPosition['tail'] = lines.at(-1) ? 'needs-newline' : undefined
    const events: TaskEvent[] = []
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue
      let event: TaskEvent
      try {
        event = JSON.parse(line) as TaskEvent
      } catch {
        if (index < lines.length - 1) {
          throw new TaskEventStoreError('invalid_event', `Corrupted event log for task ${taskId} at line ${index + 1}`)
        }
        // Keep reads non-destructive. Only the next accepted append can discard this incomplete suffix.
        tail = bytes.lastIndexOf(0x0a) + 1
        break
      }
      if (!event || event.taskId !== taskId || !Number.isSafeInteger(event.seq) || event.seq < 1 || !event.payload) {
        throw new TaskEventStoreError('invalid_event', `Invalid event for task ${taskId} at line ${index + 1}`)
      }
      events.push(event)
    }
    return { events: events.sort((a, b) => a.seq - b.seq), tail }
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
      return { status: applied.status === 'gap' ? 'stale' : applied.status, task: applied.task }
    }

    const file = this.eventsPath(event.taskId)
    const tail = this.positions.get(event.taskId)?.tail
    const line = `${tail === 'needs-newline' ? '\n' : ''}${JSON.stringify(event)}\n`
    if (typeof tail === 'number') fs.truncateSync(file, tail)
    fs.appendFileSync(file, line, { encoding: 'utf8', flush: event.type === 'commit.intent' })
    this.writeSnapshot(applied.task)
    this.positions.set(event.taskId, {
      logStamp: fileStamp(file),
      snapshotStamp: fileStamp(this.snapshotPath(event.taskId)),
      lastSeq: event.seq
    })
    return { status: 'applied', task: applied.task }
  }

  listTasks(): TaskRecord[] {
    const tasks: TaskRecord[] = []
    for (const entry of fs.readdirSync(this.baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !SAFE_TASK_ID.test(entry.name)) continue
      try {
        const task = this.getTask(entry.name)
        if (task) tasks.push(task)
      } catch (error) {
        if (!(error instanceof TaskEventStoreError) || error.code !== 'invalid_event') throw error
        // Show a non-actionable row, without overwriting evidence needed for manual recovery.
        const previous = this.readRecord(entry.name, 'meta.json') ?? this.readRecord(entry.name, 'task.json')
        if (previous) {
          const record = createInitialTaskRecord({ ...previous, timestamp: previous.createdAt })
          tasks.push({ ...record, state: 'failed', error: { code: 'internal_error', message: error.message } })
        }
      }
    }
    return tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
  }
}

export type { TaskEventApplyResult }
