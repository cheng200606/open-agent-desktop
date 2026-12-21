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

import type { AgentTaskEvent, AgentTaskRecord } from './agentTask'

export interface AgentTaskStoreOptions {
  readonly baseDir: string
  readonly now?: () => string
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
      // Preserve original error.
    }
    throw error
  }
}

function safeTaskId(taskId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(taskId)) {
    throw new Error(`Invalid agent task id: ${taskId}`)
  }
  return taskId
}

export class AgentTaskStore {
  private readonly baseDir: string
  private readonly now: () => string

  constructor(options: AgentTaskStoreOptions) {
    this.baseDir = path.resolve(options.baseDir)
    this.now = options.now ?? (() => new Date().toISOString())
    fs.mkdirSync(this.baseDir, { recursive: true })
  }

  private taskDir(taskId: string): string {
    return path.join(this.baseDir, safeTaskId(taskId))
  }

  private snapshotPath(taskId: string): string {
    return path.join(this.taskDir(taskId), 'task.json')
  }

  private eventsPath(taskId: string): string {
    return path.join(this.taskDir(taskId), 'events.jsonl')
  }

  create(task: AgentTaskRecord): AgentTaskRecord {
    const dir = this.taskDir(task.id)
    if (fs.existsSync(dir)) throw new Error(`Agent task already exists: ${task.id}`)
    fs.mkdirSync(dir, { recursive: true })
    atomicWrite(this.eventsPath(task.id), '')
    atomicWrite(this.snapshotPath(task.id), JSON.stringify(task, null, 2))
    return task
  }

  save(task: AgentTaskRecord): AgentTaskRecord {
    atomicWrite(this.snapshotPath(task.id), JSON.stringify(task, null, 2))
    return task
  }

  appendEvent(taskId: string, event: AgentTaskEvent): void {
    this.taskDir(taskId)
    fs.mkdirSync(this.taskDir(taskId), { recursive: true })
    fs.appendFileSync(this.eventsPath(taskId), `${JSON.stringify(event)}\n`, 'utf8')
  }

  get(taskId: string): AgentTaskRecord | undefined {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.snapshotPath(taskId), 'utf8'))
      if (parsed?.id === taskId && typeof parsed.state === 'string' && typeof parsed.goal === 'string') {
        return parsed as AgentTaskRecord
      }
    } catch {
      // Missing/unreadable snapshot.
    }
    return undefined
  }

  events(taskId: string): AgentTaskEvent[] {
    try {
      const raw = fs.readFileSync(this.eventsPath(taskId), 'utf8')
      const events: AgentTaskEvent[] = []
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try {
          events.push(JSON.parse(line) as AgentTaskEvent)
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
    if (!fs.existsSync(this.baseDir)) return []
    const result: AgentTaskRecord[] = []
    for (const entry of fs.readdirSync(this.baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const task = this.get(entry.name)
      if (task) result.push(task)
    }
    return result.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  /**
   * Marks previously active tasks as interrupted/failed after a restart so they
   * can be resumed explicitly instead of silently continuing unknown work.
   */
  recoverInterrupted(): AgentTaskRecord[] {
    const recovered: AgentTaskRecord[] = []
    for (const task of this.list()) {
      if (task.state === 'COMPLETED' || task.state === 'FAILED' || task.state === 'CANCELLED') continue
      const updated: AgentTaskRecord = {
        ...task,
        state: 'PAUSED',
        lastError: task.lastError ?? 'interrupted by process restart; explicit resume required',
        updatedAt: this.now()
      }
      this.save(updated)
      this.appendEvent(task.id, {
        type: 'state.changed',
        at: updated.updatedAt,
        from: task.state,
        to: 'PAUSED',
        message: 'recovered after restart'
      })
      recovered.push(updated)
    }
    return recovered
  }
}
