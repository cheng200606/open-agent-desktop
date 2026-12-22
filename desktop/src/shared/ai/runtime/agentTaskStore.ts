/**
 * Phase 2 durable Agent Task store.
 *
 * Mirrors the TaskEventStore approach used by the file task workbench:
 * one directory per task, an atomic JSON snapshot, and a small JSONL log.
 * It is intentionally storage-agnostic (no SQLite/Electron) so the generic
 * runtime and tests can persist/recover without the desktop app.
 *
 * Crash consistency (Phase 2 P0 hardening):
 * - Event sequence numbers are the 1-based position of an event in the
 *   append-only `events.jsonl` log; committed snapshots record how many log
 *   entries they reflect (`eventSeq`).
 * - `commit(task, events)` appends the events first and then writes the
 *   snapshot, so a crash between the two leaves the log ahead of the snapshot.
 * - `reconcile()` (used by `get()` and `recoverInterrupted()`) replays events
 *   newer than `eventSeq` (state changes, step status changes, task.error) and
 *   repairs the snapshot in place instead of silently dropping or misreporting
 *   work. Polling (`list()`) stays cache-only and never resurrects a corrupted
 *   snapshot.
 * - The last valid snapshot is preserved as `task.json.bak`; during
 *   reconciliation an unreadable primary falls back to it and is repaired.
 * - Snapshots written before `eventSeq` existed are treated as legacy and are
 *   never replayed, so old histories cannot be re-interpreted retroactively.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import * as z from 'zod'

import {
  AGENT_TASK_TRANSITIONS,
  canTransitionAgent,
  isAgentTerminal,
  type AgentStep,
  type AgentTaskEvent,
  type AgentTaskRecord,
  type AgentTaskState
} from './agentTask'

const stepSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  description: z.string().optional(),
  toolName: z.string().optional(),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'skipped'])
})

export const snapshotSchema = z.object({
  id: z.string(),
  goal: z.string(),
  state: z.custom<AgentTaskRecord['state']>(
    (state) => typeof state === 'string' && Object.hasOwn(AGENT_TASK_TRANSITIONS, state)
  ),
  attempt: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastError: z.string().optional(),
  result: z.string().optional(),
  backend: z.enum(['local', 'model', 'hermes', 'subagent']).optional(),
  model: z.string().optional(),
  providerId: z.string().optional(),
  endpointHash: z.string().optional(),
  eventSeq: z.number().int().nonnegative().optional(),
  plan: z
    .object({
      id: z.string(),
      goal: z.string(),
      createdAt: z.string(),
      steps: z.array(stepSchema).refine((steps) => new Set(steps.map((step) => step.id)).size === steps.length)
    })
    .optional()
})

export interface AgentTaskStoreOptions {
  readonly baseDir: string
  readonly now?: () => string
  readonly onRecoveryError?: (taskId: string) => void
}

interface CachedSnapshot {
  stamp: string
  record: AgentTaskRecord
}

interface LoadedSnapshot {
  readonly record: AgentTaskRecord
  readonly fromBackup: boolean
}

const MAX_LIST_CACHE_BYTES = 8 * 1024 * 1024
const SNAPSHOT_FILE = 'task.json'
const SNAPSHOT_BACKUP_FILE = 'task.json.bak'
const EVENTS_FILE = 'events.jsonl'
const STEP_STATUSES: ReadonlySet<string> = new Set(['pending', 'running', 'completed', 'failed', 'skipped'])

function atomicWrite(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temp = `${filePath}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true })
    fs.renameSync(temp, filePath)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // Preserve original error.
    }
    throw error
  }
}

function safeTaskId(taskId: string): string {
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(taskId) ||
    taskId.endsWith('.') ||
    /^(?:aux|con|nul|prn|com\d|lpt\d)(?:\.|$)/i.test(taskId)
  ) {
    throw new Error(`Invalid agent task id: ${taskId}`)
  }
  return taskId
}

function parseSnapshot(raw: string, taskId: string): AgentTaskRecord | undefined {
  try {
    const record = snapshotSchema.parse(JSON.parse(raw))
    return record.id === taskId ? record : undefined
  } catch {
    return undefined
  }
}

function copyRecord(record: AgentTaskRecord): AgentTaskRecord {
  const plan = record.plan
  return plan ? { ...record, plan: { ...plan, steps: plan.steps.map((step) => ({ ...step })) } } : { ...record }
}

/** Parses valid event lines from a JSONL log, ignoring a torn trailing record. */
function scanLog(raw: string): AgentTaskEvent[] {
  const events: AgentTaskEvent[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line) as AgentTaskEvent
      if (typeof event?.type !== 'string' || typeof event.at !== 'string') continue
      events.push(event)
    } catch {
      // Ignore a partial trailing line written before a crash.
    }
  }
  return events
}

export class AgentTaskStore {
  private readonly baseDir: string
  private readonly now: () => string
  private readonly onRecoveryError: AgentTaskStoreOptions['onRecoveryError']
  private snapshots = new Map<string, CachedSnapshot>()

  constructor(options: AgentTaskStoreOptions) {
    fs.mkdirSync(options.baseDir, { recursive: true })
    this.baseDir = fs.realpathSync.native(options.baseDir)
    this.onRecoveryError = options.onRecoveryError
    this.now = options.now ?? (() => new Date().toISOString())
  }

  private taskDir(taskId: string): string {
    const dir = path.join(this.baseDir, safeTaskId(taskId))
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('Invalid agent task directory')
    return dir
  }

  private taskFile(taskId: string, name: string): string {
    const file = path.join(this.taskDir(taskId), name)
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('Invalid agent task file')
    return file
  }

  private snapshotPath(taskId: string): string {
    return this.taskFile(taskId, SNAPSHOT_FILE)
  }

  private snapshotBackupPath(taskId: string): string {
    return this.taskFile(taskId, SNAPSHOT_BACKUP_FILE)
  }

  private eventsPath(taskId: string): string {
    return this.taskFile(taskId, EVENTS_FILE)
  }

  private readLogRaw(taskId: string): string {
    try {
      return fs.readFileSync(this.eventsPath(taskId), 'utf8')
    } catch {
      return ''
    }
  }

  /**
   * Writes `task.json` atomically, then mirrors the successfully written content
   * to `task.json.bak`. The backup always reflects the latest persisted state
   * and is only ever written with content this store authored, so a torn
   * primary can never poison it.
   */
  private saveSnapshot(record: AgentTaskRecord): void {
    const content = JSON.stringify(record, null, 2)
    atomicWrite(this.snapshotPath(record.id), content)
    try {
      atomicWrite(this.snapshotBackupPath(record.id), content)
    } catch {
      // Backup is best-effort; the primary snapshot is already durable.
    }
    this.snapshots.delete(record.id)
  }

  create(task: AgentTaskRecord): AgentTaskRecord {
    const dir = this.taskDir(task.id)
    if (fs.existsSync(dir)) throw new Error(`Agent task already exists: ${task.id}`)
    fs.mkdirSync(dir)
    atomicWrite(this.eventsPath(task.id), '')
    const initial = task.eventSeq === undefined ? { ...task, eventSeq: 0 } : task
    atomicWrite(this.snapshotPath(task.id), JSON.stringify(initial, null, 2))
    this.snapshots.delete(task.id)
    return task
  }

  save(task: AgentTaskRecord): AgentTaskRecord {
    this.saveSnapshot(task)
    return task
  }

  /** Appends one event and returns its 1-based sequence position in the log. */
  appendEvent(taskId: string, event: AgentTaskEvent): number {
    const file = this.eventsPath(taskId)
    const raw = this.readLogRaw(taskId)
    const seq = scanLog(raw).length + 1
    // A crash can leave a valid record without LF or a torn suffix. Isolate it before appending.
    const prefix = raw.length > 0 && !raw.endsWith('\n') ? '\n' : ''
    const fd = fs.openSync(file, 'a+', 0o600)
    try {
      fs.writeFileSync(fd, `${prefix}${JSON.stringify(event)}\n`)
      try {
        fs.fsyncSync(fd)
      } catch {
        // Best-effort durability on filesystems that reject fsync on append handles.
      }
    } finally {
      fs.closeSync(fd)
    }
    return seq
  }

  /**
   * Commits a snapshot together with the events that produced it.
   *
   * Events are appended first, then the snapshot is written with `eventSeq`
   * pointing at the last committed event. A crash in between leaves the event
   * log ahead of the snapshot; `reconcile()` replays those trailing events.
   */
  commit(task: AgentTaskRecord, events: readonly AgentTaskEvent[] = []): AgentTaskRecord {
    let lastSeq = task.eventSeq
    for (const event of events) lastSeq = this.appendEvent(task.id, event)
    if (lastSeq === undefined) {
      const logCount = scanLog(this.readLogRaw(task.id)).length
      if (logCount > 0) lastSeq = logCount
    }
    const committed: AgentTaskRecord = lastSeq === undefined ? task : { ...task, eventSeq: lastSeq }
    this.save(committed)
    return committed
  }

  private loadSnapshot(
    taskId: string,
    cache: { remaining: number; entries: Map<string, CachedSnapshot> } | undefined,
    allowBackup: boolean
  ): LoadedSnapshot | undefined {
    const dir = this.taskDir(taskId)
    const log = fs.lstatSync(path.join(dir, EVENTS_FILE), { throwIfNoEntry: false })
    if (log && (!log.isFile() || log.nlink !== 1)) return undefined
    const file = path.join(dir, SNAPSHOT_FILE)
    const existing = fs.lstatSync(file, { throwIfNoEntry: false })
    if (existing && (existing.isSymbolicLink() || !existing.isFile() || existing.nlink !== 1)) return undefined
    const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
    if (stat?.isFile() && stat.nlink === 1n) {
      const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.birthtimeNs}`
      const previous = cache && this.snapshots.get(taskId)
      let record: AgentTaskRecord | undefined
      if (previous?.stamp === stamp) {
        record = previous.record
      } else {
        try {
          record = parseSnapshot(fs.readFileSync(file, 'utf8'), taskId)
        } catch {
          record = undefined
        }
      }
      if (record) {
        if (cache && stat.size <= cache.remaining) {
          cache.remaining -= Number(stat.size)
          cache.entries.set(taskId, { stamp, record })
        }
        return { record: copyRecord(record), fromBackup: false }
      }
    }
    if (!allowBackup) return undefined
    // Primary snapshot is missing or unreadable: fall back to the last known-good backup.
    const backup = fs.lstatSync(path.join(dir, SNAPSHOT_BACKUP_FILE), { throwIfNoEntry: false })
    if (backup && (backup.isSymbolicLink() || !backup.isFile() || backup.nlink !== 1)) return undefined
    if (!backup) return undefined
    try {
      const record = parseSnapshot(fs.readFileSync(path.join(dir, SNAPSHOT_BACKUP_FILE), 'utf8'), taskId)
      if (record) return { record, fromBackup: true }
    } catch {
      // Unreadable backup.
    }
    return undefined
  }

  private readSnapshot(
    taskId: string,
    cache?: { remaining: number; entries: Map<string, CachedSnapshot> }
  ): AgentTaskRecord | undefined {
    try {
      return this.loadSnapshot(taskId, cache, false)?.record
    } catch {
      // Invalid task directory or file.
      return undefined
    }
  }

  /**
   * Replays events newer than the snapshot's `eventSeq` and repairs a stale or
   * backup-sourced snapshot in place. Only the information carried by events can
   * be repaired (state, step status, error/attempt); a plan that was created
   * after the snapshot is re-planned on resume, and the task is paused by
   * recovery first. Legacy snapshots without `eventSeq` are never replayed.
   */
  reconcile(taskId: string): AgentTaskRecord | undefined {
    let loaded: LoadedSnapshot | undefined
    try {
      loaded = this.loadSnapshot(taskId, undefined, true)
    } catch {
      return undefined
    }
    if (!loaded) return undefined
    const record = loaded.record
    let dirty = loaded.fromBackup
    let state: AgentTaskState = record.state
    let attempt = record.attempt
    let updatedAt = record.updatedAt
    let lastError = record.lastError
    let plan = record.plan
    const anchor = record.eventSeq
    let appliedSeq = anchor
    if (anchor !== undefined) {
      const events = scanLog(this.readLogRaw(taskId))
      for (let index = anchor; index < events.length; index += 1) {
        const event = events[index]
        if (event.type === 'state.changed' && event.to && event.from === state && canTransitionAgent(state, event.to)) {
          state = event.to
          if (event.at > updatedAt) updatedAt = event.at
          if (event.to === 'FAILED' && event.message) lastError = event.message
          dirty = true
        } else if (
          event.type === 'step.updated' &&
          plan &&
          event.stepId &&
          typeof event.message === 'string' &&
          STEP_STATUSES.has(event.message) &&
          plan.steps.some((step) => step.id === event.stepId && step.status !== event.message)
        ) {
          plan = {
            ...plan,
            steps: plan.steps.map((step) =>
              step.id === event.stepId ? { ...step, status: event.message as AgentStep['status'] } : step
            )
          }
          if (event.at > updatedAt) updatedAt = event.at
          dirty = true
        } else if (event.type === 'task.error') {
          const nextAttempt = Math.max(attempt, typeof event.attempt === 'number' ? event.attempt : attempt)
          const nextError = event.message ?? lastError
          if (nextAttempt !== attempt || nextError !== lastError) {
            attempt = nextAttempt
            lastError = nextError
            if (event.at > updatedAt) updatedAt = event.at
            dirty = true
          }
        }
      }
      if (events.length > anchor) appliedSeq = events.length
    }
    if (appliedSeq !== anchor) dirty = true
    if (!dirty) return record
    const repaired: AgentTaskRecord = {
      ...record,
      state,
      attempt,
      updatedAt,
      ...(lastError !== undefined ? { lastError } : {}),
      ...(plan ? { plan } : {}),
      ...(appliedSeq !== undefined ? { eventSeq: appliedSeq } : {})
    }
    try {
      this.saveSnapshot(repaired)
    } catch {
      // Return the in-memory repaired record; a later access retries persistence.
    }
    return repaired
  }

  get(taskId: string): AgentTaskRecord | undefined {
    return this.reconcile(taskId)
  }

  events(taskId: string): AgentTaskEvent[] {
    try {
      return scanLog(fs.readFileSync(this.eventsPath(taskId), 'utf8'))
    } catch {
      return []
    }
  }

  list(): AgentTaskRecord[] {
    return this.collect(true)
  }

  private collect(poll: boolean): AgentTaskRecord[] {
    if (!fs.existsSync(this.baseDir)) {
      this.snapshots.clear()
      return []
    }
    // Only polling uses cached content. Recovery and execution always read and reconcile current snapshots.
    const cache = poll ? { remaining: MAX_LIST_CACHE_BYTES, entries: new Map<string, CachedSnapshot>() } : undefined
    const result: AgentTaskRecord[] = []
    for (const entry of fs.readdirSync(this.baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const task = poll ? this.readSnapshot(entry.name, cache) : this.reconcile(entry.name)
      if (task) result.push(task)
    }
    if (cache) this.snapshots = cache.entries
    return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  /**
   * Reconciles the snapshot with the event log, then marks previously active
   * tasks as paused after a restart so they can be resumed explicitly instead
   * of silently continuing unknown work.
   */
  recoverInterrupted(): AgentTaskRecord[] {
    const recovered: AgentTaskRecord[] = []
    for (const task of this.collect(false)) {
      if (isAgentTerminal(task.state) || task.state === 'PAUSED') continue
      const at = this.now()
      const updated: AgentTaskRecord = {
        ...task,
        state: 'PAUSED',
        lastError: task.lastError ?? 'interrupted by process restart; explicit resume required',
        updatedAt: at
      }
      try {
        // Snapshot first: a failed write leaves the task untouched and retriable.
        this.save(updated)
        this.appendEvent(task.id, {
          type: 'state.changed',
          at,
          from: task.state,
          to: 'PAUSED',
          message: 'recovered after restart'
        })
        recovered.push(updated)
      } catch {
        this.onRecoveryError?.(task.id)
      }
    }
    return recovered
  }
}
