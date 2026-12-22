/**
 * Offline backup / verification / restore for Agent Runtime task data.
 *
 * Format (single JSON file, `openagent-backup` v1):
 *   { format, version, createdAt, appVersion?, tasks: [{ id, task, eventsText? }], manifest: { taskCount, fileCount, sha256 } }
 *
 * JSON is not encrypted. Goals, messages and results are private user data.
 * Run offline against an inactive profile, with no concurrent file writers.
 *
 * Safety rules:
 * - Creation only reads whitelisted files (`task.json` + optional `events.jsonl`)
 *   through single-link regular files; symlinks, junctions, hard links and
 *   directories are never followed.
 * - The backup file can never be written inside `tasksDir`.
 * - Restore verifies the checksum and every task id before writing anything,
 *   refuses link/reparse-point targets, skips by default, and on overwrite
 *   failures rolls the task directory back to its previous files without
 *   leaving `.tmp` files behind.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import type { AgentTaskRecord } from '@shared/ai/runtime/agentTask'
import { snapshotSchema } from '@shared/ai/runtime/agentTaskStore'

export const AGENT_BACKUP_FORMAT = 'openagent-backup'
export const AGENT_BACKUP_VERSION = 1

export interface AgentBackupTaskEntry {
  readonly id: string
  readonly task: AgentTaskRecord
  readonly eventsText?: string
}

export interface AgentBackupManifest {
  readonly taskCount: number
  readonly fileCount: number
  readonly sha256: string
}

export interface AgentDataBackupFile {
  readonly format: typeof AGENT_BACKUP_FORMAT
  readonly version: typeof AGENT_BACKUP_VERSION
  readonly createdAt: string
  readonly appVersion?: string
  readonly tasks: readonly AgentBackupTaskEntry[]
  readonly manifest: AgentBackupManifest
}

export interface AgentDataBackupCreateOptions {
  readonly tasksDir: string
  readonly destinationFile: string
  readonly now?: () => string
  readonly appVersion?: string
}

export interface AgentDataBackupSkippedTask {
  readonly id: string
  readonly reason: string
}

export interface AgentDataBackupCreateResult {
  readonly destinationFile: string
  readonly taskCount: number
  readonly fileCount: number
  readonly sha256: string
  readonly skipped: readonly AgentDataBackupSkippedTask[]
}

export interface AgentDataBackupSummary {
  readonly createdAt: string
  readonly appVersion?: string
  readonly taskCount: number
  readonly fileCount: number
  readonly sha256: string
}

export interface AgentDataBackupVerifyResult {
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly summary?: AgentDataBackupSummary
}

export type AgentDataBackupRestoreStrategy = 'skip' | 'overwrite'

export interface AgentDataBackupRestoreOptions {
  readonly backupFile: string
  readonly tasksDir: string
  /** What to do when a task already exists in `tasksDir`; defaults to `skip`. */
  readonly existing?: AgentDataBackupRestoreStrategy
  readonly dryRun?: boolean
}

export interface AgentDataBackupRestoreFailure {
  readonly id: string
  readonly error: string
}

export interface AgentDataBackupRestoreResult {
  readonly ok: boolean
  readonly dryRun: boolean
  readonly restored: readonly string[]
  readonly skipped: readonly string[]
  readonly failed: readonly AgentDataBackupRestoreFailure[]
  readonly errors: readonly string[]
}

const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const WINDOWS_RESERVED = /^(?:aux|con|nul|prn|com\d|lpt\d)(?:\.|$)/i
const TASK_FILE = 'task.json'
const EVENTS_FILE = 'events.jsonl'
const MIRROR_FILE = 'task.json.bak'

export function isSafeAgentTaskId(taskId: string): boolean {
  return (
    typeof taskId === 'string' &&
    TASK_ID_PATTERN.test(taskId) &&
    !taskId.endsWith('.') &&
    !WINDOWS_RESERVED.test(taskId) &&
    !taskId.includes('..')
  )
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeForCompare(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInsideOrSame(child: string, parent: string): boolean {
  const rel = path.relative(normalizeForCompare(parent), normalizeForCompare(child))
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))
}

/** Resolves symlinks on the deepest existing ancestor so containment checks cannot be tricked. */
function realResolve(target: string): string {
  const absolute = path.resolve(target)
  let current = absolute
  const tail: string[] = []
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current)
    if (parent === current) break
    tail.unshift(path.basename(current))
    current = parent
  }
  let real = current
  try {
    real = fs.realpathSync.native(current)
  } catch {
    // Keep the lexical path when the ancestor cannot be resolved.
  }
  return tail.length > 0 ? path.join(real, ...tail) : real
}

function checkPath(target: string): void {
  const absolute = path.resolve(target)
  let current = path.parse(absolute).root
  for (const part of absolute.slice(current.length).split(path.sep)) {
    if (!part) continue
    if (process.platform === 'win32' && (part.includes(':') || /[ .]$/.test(part) || WINDOWS_RESERVED.test(part)))
      throw new Error('Unsafe Windows path')
    current = path.join(current, part)
    const stat = lstatOrUndefined(current)
    if (stat?.isSymbolicLink()) throw new Error('Symbolic links and junctions are not supported')
  }
}

function unsupportedTargetReason(stat: fs.Stats): string | undefined {
  if (stat.isSymbolicLink()) return 'symbolic link or junction'
  if (!stat.isFile()) return 'not a regular file'
  if (stat.nlink !== 1) return 'hard-linked file'
  return undefined
}

function lstatOrUndefined(target: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function readRegularFile(target: string): { readonly stat: fs.Stats; readonly text: string } | undefined {
  const stat = lstatOrUndefined(target)
  if (!stat) return undefined
  const reason = unsupportedTargetReason(stat)
  if (reason) throw new Error(`${path.basename(target)} is a ${reason}`)
  return { stat, text: fs.readFileSync(target, 'utf8') }
}

function atomicWriteFile(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temp = `${filePath}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true })
    fs.renameSync(temp, filePath)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // Preserve the original error.
    }
    throw error
  }
}

function computeChecksum(tasks: readonly AgentBackupTaskEntry[]): string {
  const canonical = JSON.stringify(
    tasks.map((entry) => ({ id: entry.id, task: entry.task, eventsText: entry.eventsText ?? null }))
  )
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex')
}

function countFiles(tasks: readonly AgentBackupTaskEntry[]): number {
  return tasks.reduce((total, entry) => total + 1 + (entry.eventsText !== undefined ? 1 : 0), 0)
}

function looksLikeTaskRecord(value: unknown, id: string): value is AgentTaskRecord {
  const parsed = snapshotSchema.safeParse(value)
  return parsed.success && parsed.data.id === id && isDeepStrictEqual(parsed.data, value)
}

const eventKeys = new Set(['type', 'at', 'from', 'to', 'stepId', 'toolName', 'message', 'attempt'])
function validEvents(text: string): boolean {
  try {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      const event: unknown = JSON.parse(line)
      if (!isPlainObject(event) || typeof event.type !== 'string' || typeof event.at !== 'string') return false
      if (
        !Object.entries(event).every(
          ([key, value]) =>
            eventKeys.has(key) && (key === 'attempt' ? Number.isSafeInteger(value) : typeof value === 'string')
        )
      )
        return false
    }
    return true
  } catch {
    return false
  }
}
/**
 * Creates one JSON backup file from `<tasksDir>/<taskId>/{task.json,events.jsonl}`.
 * Corrupted or unsafe task directories are skipped and reported, never followed.
 */
export function createAgentDataBackup(options: AgentDataBackupCreateOptions): AgentDataBackupCreateResult {
  const tasksDir = path.resolve(options.tasksDir)
  const destinationFile = path.resolve(options.destinationFile)
  checkPath(tasksDir)
  checkPath(destinationFile)
  const existing = lstatOrUndefined(destinationFile)
  if (existing && unsupportedTargetReason(existing))
    throw new Error('Backup destination must be a single-link regular file')
  const dirStat = fs.lstatSync(tasksDir)
  if (!dirStat.isDirectory()) throw new Error(`Task directory is not a directory: ${tasksDir}`)

  const realTasksDir = fs.realpathSync.native(tasksDir)
  const realDestination = realResolve(destinationFile)
  if (isInsideOrSame(realDestination, realTasksDir) || isInsideOrSame(destinationFile, tasksDir)) {
    throw new Error(`Backup destination must be outside the task directory: ${destinationFile}`)
  }

  const entries: AgentBackupTaskEntry[] = []
  const skipped: AgentDataBackupSkippedTask[] = []
  const dirents = fs.readdirSync(tasksDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))

  for (const dirent of dirents) {
    const id = dirent.name
    if (!isSafeAgentTaskId(id)) {
      skipped.push({ id, reason: 'invalid task id' })
      continue
    }
    const taskDir = path.join(tasksDir, id)
    let taskDirStat: fs.Stats
    try {
      taskDirStat = fs.lstatSync(taskDir)
    } catch (error) {
      skipped.push({ id, reason: error instanceof Error ? error.message : String(error) })
      continue
    }
    if (taskDirStat.isSymbolicLink() || !taskDirStat.isDirectory()) {
      skipped.push({ id, reason: 'task entry is not a regular directory' })
      continue
    }

    let taskText: string
    try {
      const snapshot = readRegularFile(path.join(taskDir, TASK_FILE))
      if (!snapshot) {
        skipped.push({ id, reason: 'missing task.json' })
        continue
      }
      taskText = snapshot.text
    } catch (error) {
      skipped.push({ id, reason: error instanceof Error ? error.message : String(error) })
      continue
    }

    let record: unknown
    try {
      record = JSON.parse(taskText)
    } catch {
      skipped.push({ id, reason: 'task.json is not valid JSON' })
      continue
    }
    if (!looksLikeTaskRecord(record, id)) {
      skipped.push({ id, reason: 'task.json does not match the task snapshot contract' })
      continue
    }

    let eventsText: string | undefined
    try {
      const events = readRegularFile(path.join(taskDir, EVENTS_FILE))
      if (events && !validEvents(events.text)) throw new Error('Invalid task event data')
      if (events) eventsText = events.text
    } catch (error) {
      skipped.push({ id, reason: error instanceof Error ? error.message : String(error) })
      continue
    }

    entries.push(eventsText !== undefined ? { id, task: record, eventsText } : { id, task: record })
  }

  if (new Set(entries.map(({ id }) => id.toLowerCase())).size !== entries.length)
    throw new Error('Case-insensitive task IDs must be unique for a portable backup')
  const createdAt = (options.now ?? (() => new Date().toISOString()))()
  const sha256 = computeChecksum(entries)
  const fileCount = countFiles(entries)
  const backup: AgentDataBackupFile = {
    format: AGENT_BACKUP_FORMAT,
    version: AGENT_BACKUP_VERSION,
    createdAt,
    ...(options.appVersion ? { appVersion: options.appVersion } : {}),
    tasks: entries,
    manifest: { taskCount: entries.length, fileCount, sha256 }
  }

  atomicWriteFile(destinationFile, `${JSON.stringify(backup, null, 2)}\n`)
  return { destinationFile, taskCount: entries.length, fileCount, sha256, skipped }
}

interface ParsedBackup {
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly value?: AgentDataBackupFile
}

function parseBackupText(raw: string): ParsedBackup {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return {
      ok: false,
      errors: ['Backup is not valid JSON']
    }
  }
  if (!isPlainObject(parsed)) return { ok: false, errors: ['Backup root must be a JSON object'] }

  const errors: string[] = []
  if (parsed.format !== AGENT_BACKUP_FORMAT) errors.push(`Unsupported backup format: ${String(parsed.format)}`)
  if (parsed.version !== AGENT_BACKUP_VERSION) errors.push(`Unsupported backup version: ${String(parsed.version)}`)
  if (typeof parsed.createdAt !== 'string' || parsed.createdAt.trim().length === 0) {
    errors.push('Backup createdAt must be a non-empty string')
  }
  if (parsed.appVersion !== undefined && typeof parsed.appVersion !== 'string') {
    errors.push('Backup appVersion must be a string when present')
  }
  if (!Array.isArray(parsed.tasks)) {
    errors.push('Backup tasks must be an array')
    return { ok: false, errors }
  }

  const tasks: AgentBackupTaskEntry[] = []
  const seen = new Set<string>()
  parsed.tasks.forEach((entry, index) => {
    if (!isPlainObject(entry)) {
      errors.push(`tasks[${index}] must be an object`)
      return
    }
    const id = entry.id
    if (typeof id !== 'string' || !isSafeAgentTaskId(id)) {
      errors.push(`tasks[${index}] has an unsafe task id`)
      return
    }
    if (seen.has(id.toLowerCase())) {
      errors.push(`Duplicate task id in backup: ${id}`)
      return
    }
    seen.add(id.toLowerCase())
    if (!looksLikeTaskRecord(entry.task, id)) {
      errors.push(`Task "${id}" does not match the task snapshot contract`)
      return
    }
    if (entry.eventsText !== undefined && (typeof entry.eventsText !== 'string' || !validEvents(entry.eventsText))) {
      errors.push(`Task "${id}" eventsText must contain valid task events`)
      return
    }
    tasks.push(
      entry.eventsText !== undefined ? { id, task: entry.task, eventsText: entry.eventsText } : { id, task: entry.task }
    )
  })

  const manifest = parsed.manifest
  if (!isPlainObject(manifest)) {
    errors.push('Backup manifest must be an object')
    return { ok: false, errors }
  }
  if (typeof manifest.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.sha256)) {
    errors.push('Backup manifest sha256 is missing or malformed')
  } else if (manifest.sha256 !== computeChecksum(tasks)) {
    errors.push('Backup checksum mismatch: the task payload was modified or corrupted')
  }
  if (manifest.taskCount !== tasks.length) {
    errors.push(`Backup manifest taskCount mismatch: expected ${String(manifest.taskCount)}, found ${tasks.length}`)
  }
  const fileCount = countFiles(tasks)
  if (manifest.fileCount !== fileCount) {
    errors.push(`Backup manifest fileCount mismatch: expected ${String(manifest.fileCount)}, found ${fileCount}`)
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    errors: [],
    value: {
      format: AGENT_BACKUP_FORMAT,
      version: AGENT_BACKUP_VERSION,
      createdAt: parsed.createdAt as string,
      ...(typeof parsed.appVersion === 'string' ? { appVersion: parsed.appVersion } : {}),
      tasks,
      manifest: { taskCount: tasks.length, fileCount, sha256: manifest.sha256 as string }
    }
  }
}

function readBackupFile(filePath: string): { readonly raw?: string; readonly error?: string } {
  try {
    checkPath(filePath)
    const file = readRegularFile(filePath)
    if (!file) return { error: 'Cannot read backup file' }
    return { raw: file.text }
  } catch (error) {
    return { error: `Cannot read backup file: ${error instanceof Error ? error.message : String(error)}` }
  }
}

/** Verifies structure, manifest counts and sha256; never throws. */
export function verifyAgentDataBackup(filePath: string): AgentDataBackupVerifyResult {
  try {
    const read = readBackupFile(filePath)
    if (read.error !== undefined || read.raw === undefined)
      return { ok: false, errors: [read.error ?? 'Cannot read backup file'] }
    const parsed = parseBackupText(read.raw)
    if (!parsed.ok || !parsed.value) return { ok: false, errors: parsed.errors }
    const { createdAt, appVersion, manifest } = parsed.value
    return {
      ok: true,
      errors: [],
      summary: {
        createdAt,
        ...(appVersion ? { appVersion } : {}),
        taskCount: manifest.taskCount,
        fileCount: manifest.fileCount,
        sha256: manifest.sha256
      }
    }
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : String(error)] }
  }
}

/**
 * Restores tasks from a verified backup into `tasksDir`.
 * Nothing is written when verification fails or `dryRun` is true.
 */
export function restoreAgentDataBackup(options: AgentDataBackupRestoreOptions): AgentDataBackupRestoreResult {
  const strategy = options.existing ?? 'skip'
  const dryRun = options.dryRun === true
  const errors: string[] = []
  const restored: string[] = []
  const skipped: string[] = []
  const failed: AgentDataBackupRestoreFailure[] = []
  const tasksDir = path.resolve(options.tasksDir)
  const backupFile = path.resolve(options.backupFile)

  const read = readBackupFile(backupFile)
  if (read.error !== undefined || read.raw === undefined) {
    errors.push(read.error ?? 'Cannot read backup file')
    return { ok: false, dryRun, restored, skipped, failed, errors }
  }
  const parsed = parseBackupText(read.raw)
  if (!parsed.ok || !parsed.value) {
    errors.push(...parsed.errors)
    return { ok: false, dryRun, restored, skipped, failed, errors }
  }

  // The tasks directory may not exist yet; verify its nearest existing ancestor is usable.
  try {
    checkPath(tasksDir)
    if (strategy !== 'skip' && strategy !== 'overwrite') throw new Error('Invalid restore strategy')
    if (isInsideOrSame(realResolve(backupFile), realResolve(tasksDir)))
      throw new Error('Backup must be outside task directory')
    if (fs.existsSync(tasksDir)) {
      const stat = fs.lstatSync(tasksDir)
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        errors.push(`Task directory is not a regular directory: ${tasksDir}`)
        return { ok: false, dryRun, restored, skipped, failed, errors }
      }
    } else if (!dryRun) {
      fs.mkdirSync(tasksDir, { recursive: true })
    }
  } catch (error) {
    errors.push(`Cannot prepare task directory: ${error instanceof Error ? error.message : String(error)}`)
    return { ok: false, dryRun, restored, skipped, failed, errors }
  }
  const realTasksDir = fs.existsSync(tasksDir) ? fs.realpathSync.native(tasksDir) : realResolve(tasksDir)

  for (const entry of parsed.value.tasks) {
    const id = entry.id
    if (!isSafeAgentTaskId(id)) {
      failed.push({ id, error: 'Unsafe task id' })
      continue
    }
    const targetDir = path.join(tasksDir, id)
    if (
      !isInsideOrSame(realResolve(targetDir), realTasksDir) ||
      path.dirname(path.resolve(targetDir)) !== path.resolve(tasksDir)
    ) {
      failed.push({ id, error: 'Task path escapes the task directory' })
      continue
    }

    let targetStat: fs.Stats | undefined
    try {
      targetStat = lstatOrUndefined(targetDir)
    } catch (error) {
      failed.push({ id, error: error instanceof Error ? error.message : String(error) })
      continue
    }
    if (targetStat && (targetStat.isSymbolicLink() || !targetStat.isDirectory())) {
      failed.push({ id, error: 'Existing target is not a regular directory' })
      continue
    }
    const exists = targetStat !== undefined
    if (exists && strategy === 'skip') {
      skipped.push(id)
      continue
    }

    const old = new Map<string, Buffer>()
    const changed: string[] = []
    let createdDir = false
    try {
      if (exists) {
        for (const name of [TASK_FILE, MIRROR_FILE, EVENTS_FILE]) {
          const file = path.join(targetDir, name)
          const stat = lstatOrUndefined(file)
          if (!stat) continue
          const reason = unsupportedTargetReason(stat)
          if (reason) throw new Error(name + ' is a ' + reason)
          old.set(file, fs.readFileSync(file))
        }
      }
      if (!dryRun) {
        if (!exists) {
          fs.mkdirSync(targetDir, { mode: 0o700 })
          createdDir = true
        }
        const snapshot = JSON.stringify(entry.task, null, 2) + '\n'
        const events = entry.eventsText
        const writes = new Map<string, string | undefined>([
          [TASK_FILE, snapshot],
          [MIRROR_FILE, snapshot],
          [EVENTS_FILE, events === undefined || events.endsWith('\n') ? events : events + '\n']
        ])
        for (const [name, data] of writes) {
          const file = path.join(targetDir, name)
          if (data !== undefined) atomicWriteFile(file, data)
          else if (old.has(file)) fs.unlinkSync(file)
          else continue
          changed.push(file)
        }
      }
      restored.push(id)
    } catch (error) {
      let incomplete = false
      for (const file of changed.reverse()) {
        try {
          const previous = old.get(file)
          if (previous !== undefined) atomicWriteFile(file, previous)
          else fs.rmSync(file, { force: true })
        } catch {
          incomplete = true
        }
      }
      if (createdDir) {
        try {
          fs.rmdirSync(targetDir)
        } catch {
          incomplete = true
        }
      }
      const message = error instanceof Error ? error.message : String(error)
      failed.push({ id, error: incomplete ? message + ' (rollback incomplete)' : message })
    }
  }
  return { ok: failed.length === 0, dryRun, restored, skipped, failed, errors }
}
