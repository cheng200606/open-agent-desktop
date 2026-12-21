/**
 * Phase 2 durable Agent Task store.
 *
 * Mirrors the TaskEventStore approach used by the file task workbench:
 * one directory per task, an atomic JSON snapshot, and a small JSONL log.
 * It is intentionally storage-agnostic (no SQLite/Electron) so the generic
 * runtime and tests can persist/recover without the desktop app.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import * as z from 'zod'

import { AGENT_TASK_TRANSITIONS, isAgentTerminal, type AgentTaskEvent, type AgentTaskRecord } from './agentTask'

const stepSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  description: z.string().optional(),
  toolName: z.string().optional(),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'skipped'])
})

const snapshotSchema = z.object({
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
  backend: z.enum(['local', 'model', 'hermes']).optional(),
  model: z.string().optional(),
  providerId: z.string().optional(),
  endpointHash: z.string().optional(),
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

const MAX_LIST_CACHE_BYTES = 8 * 1024 * 1024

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
    return this.taskFile(taskId, 'task.json')
  }

  private eventsPath(taskId: string): string {
    return this.taskFile(taskId, 'events.jsonl')
  }

  create(task: AgentTaskRecord): AgentTaskRecord {
    const dir = this.taskDir(task.id)
    if (fs.existsSync(dir)) throw new Error(`Agent task already exists: ${task.id}`)
    fs.mkdirSync(dir)
    atomicWrite(this.eventsPath(task.id), '')
    atomicWrite(this.snapshotPath(task.id), JSON.stringify(task, null, 2))
    this.snapshots.delete(task.id)
    return task
  }

  save(task: AgentTaskRecord): AgentTaskRecord {
    atomicWrite(this.snapshotPath(task.id), JSON.stringify(task, null, 2))
    this.snapshots.delete(task.id)
    return task
  }

  appendEvent(taskId: string, event: AgentTaskEvent): void {
    const file = this.eventsPath(taskId)
    const fd = fs.openSync(file, 'a+', 0o600)
    try {
      // A crash can leave a valid record without LF or a torn suffix. Isolate it before appending.
      const { size } = fs.fstatSync(fd)
      const tail = Buffer.alloc(1)
      if (size > 0) fs.readSync(fd, tail, 0, 1, size - 1)
      fs.writeFileSync(fd, `${size && tail[0] !== 10 ? '\n' : ''}${JSON.stringify(event)}\n`)
    } finally {
      fs.closeSync(fd)
    }
  }

  private readSnapshot(
    taskId: string,
    cache?: { remaining: number; entries: Map<string, CachedSnapshot> }
  ): AgentTaskRecord | undefined {
    try {
      const dir = this.taskDir(taskId)
      const log = fs.lstatSync(path.join(dir, 'events.jsonl'), { throwIfNoEntry: false })
      if (log && (!log.isFile() || log.nlink !== 1)) return undefined
      const file = path.join(dir, 'task.json')
      const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
      if (!stat?.isFile() || stat.nlink !== 1n) return undefined
      const stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.birthtimeNs}`
      const previous = cache && this.snapshots.get(taskId)
      const record =
        previous?.stamp === stamp ? previous.record : snapshotSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')))
      if (record.id !== taskId) return undefined
      if (cache && stat.size <= cache.remaining) {
        cache.remaining -= Number(stat.size)
        cache.entries.set(taskId, { stamp, record })
        const plan = record.plan
        return plan ? { ...record, plan: { ...plan, steps: plan.steps.map((step) => ({ ...step })) } } : { ...record }
      }
      return record
    } catch {
      // Missing/unreadable snapshot.
    }
    return undefined
  }

  get(taskId: string): AgentTaskRecord | undefined {
    return this.readSnapshot(taskId)
  }

  events(taskId: string): AgentTaskEvent[] {
    try {
      const raw = fs.readFileSync(this.eventsPath(taskId), 'utf8')
      const events: AgentTaskEvent[] = []
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try {
          const event = JSON.parse(line)
          if (typeof event?.type === 'string' && typeof event.at === 'string') events.push(event)
        } catch {
          // Ignore a partial trailing line written before a crash.
        }
      }
      return events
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
    // Only polling uses cached content. Recovery and execution always read the current snapshot.
    const cache = poll ? { remaining: MAX_LIST_CACHE_BYTES, entries: new Map<string, CachedSnapshot>() } : undefined
    const result: AgentTaskRecord[] = []
    for (const entry of fs.readdirSync(this.baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const task = this.readSnapshot(entry.name, cache)
      if (task) result.push(task)
    }
    if (cache) this.snapshots = cache.entries
    return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  /**
   * Marks previously active tasks as paused after a restart so they
   * can be resumed explicitly instead of silently continuing unknown work.
   */
  recoverInterrupted(): AgentTaskRecord[] {
    const recovered: AgentTaskRecord[] = []
    for (const task of this.collect(false)) {
      if (isAgentTerminal(task.state) || task.state === 'PAUSED') continue
      const updated: AgentTaskRecord = {
        ...task,
        state: 'PAUSED',
        lastError: task.lastError ?? 'interrupted by process restart; explicit resume required',
        updatedAt: this.now()
      }
      try {
        this.save(updated)
        recovered.push(updated)
        this.appendEvent(task.id, {
          type: 'state.changed',
          at: updated.updatedAt,
          from: task.state,
          to: 'PAUSED',
          message: 'recovered after restart'
        })
      } catch {
        this.onRecoveryError?.(task.id)
      }
    }
    return recovered
  }
}
