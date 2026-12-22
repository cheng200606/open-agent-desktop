import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AgentTaskRecord } from '@shared/ai/runtime/agentTask'

import { createAgentDataBackup, restoreAgentDataBackup, verifyAgentDataBackup } from '../agentDataBackup'

const renameHook = vi.hoisted(() => ({ active: false }))

// Simulate a disk failure after both copies of the task snapshot have been updated.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  const actualWithDefault = actual as typeof fs & { default?: typeof fs }
  const realDefault = actualWithDefault.default ?? actual
  const fakeDefault = {
    ...realDefault,
    renameSync: (
      from: Parameters<typeof realDefault.renameSync>[0],
      to: Parameters<typeof realDefault.renameSync>[1]
    ) => {
      if (renameHook.active && String(to).endsWith('events.jsonl')) throw new Error('simulated disk failure')
      return realDefault.renameSync(from, to)
    }
  }
  return { ...actual, default: fakeDefault }
})

const dirs: string[] = []

function tempDir(prefix = 'oa-backup-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeTask(id: string, overrides: Partial<AgentTaskRecord> = {}): AgentTaskRecord {
  return {
    id,
    goal: `goal for ${id}`,
    state: 'COMPLETED',
    attempt: 0,
    maxAttempts: 3,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:01:00.000Z',
    result: 'done',
    eventSeq: 2,
    ...overrides
  }
}

function writeTask(tasksDir: string, id: string, task: AgentTaskRecord, eventsText?: string): string {
  const dir = path.join(tasksDir, id)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(task, null, 2))
  if (eventsText !== undefined) fs.writeFileSync(path.join(dir, 'events.jsonl'), eventsText)
  return dir
}

function listTempFiles(dir: string): string[] {
  const result: string[] = []
  if (!fs.existsSync(dir)) return result
  for (const entry of fs.readdirSync(dir, { recursive: true })) {
    if (String(entry).endsWith('.tmp')) result.push(String(entry))
  }
  return result
}

describe('createAgentDataBackup', () => {
  it('backs up valid tasks with optional event logs and verifies the manifest', () => {
    const root = tempDir()
    const tasksDir = path.join(root, 'tasks')
    const backupFile = path.join(root, 'backups', 'bundle.json')
    writeTask(tasksDir, 'task-a', makeTask('task-a'), '{"type":"task.created","at":"2026-12-22T00:00:00.000Z"}\n')
    writeTask(tasksDir, 'task-b', makeTask('task-b', { state: 'PAUSED' }))

    const created = createAgentDataBackup({
      tasksDir,
      destinationFile: backupFile,
      now: () => '2026-12-22T08:00:00.000Z',
      appVersion: '0.1.0'
    })
    expect(created).toMatchObject({ destinationFile: backupFile, taskCount: 2, fileCount: 3, skipped: [] })
    expect(created.sha256).toMatch(/^[a-f0-9]{64}$/)

    const verified = verifyAgentDataBackup(backupFile)
    expect(verified).toEqual({
      ok: true,
      errors: [],
      summary: {
        createdAt: '2026-12-22T08:00:00.000Z',
        appVersion: '0.1.0',
        taskCount: 2,
        fileCount: 3,
        sha256: created.sha256
      }
    })

    const raw = JSON.parse(fs.readFileSync(backupFile, 'utf8'))
    expect(raw).toMatchObject({ format: 'openagent-backup', version: 1 })
    expect(raw.tasks.map((entry: { id: string }) => entry.id)).toEqual(['task-a', 'task-b'])
    expect(raw.tasks[0].eventsText).toContain('task.created')
    expect(raw.tasks[1].eventsText).toBeUndefined()
  })

  it('skips corrupted, missing and invalid task directories and reports why', () => {
    const root = tempDir()
    const tasksDir = path.join(root, 'tasks')
    writeTask(tasksDir, 'good-task', makeTask('good-task'))
    fs.mkdirSync(path.join(tasksDir, 'empty-task'))
    fs.mkdirSync(path.join(tasksDir, 'broken-json'))
    fs.writeFileSync(path.join(tasksDir, 'broken-json', 'task.json'), '{"id": "broken-json", ')
    fs.mkdirSync(path.join(tasksDir, 'wrong-id'))
    fs.writeFileSync(path.join(tasksDir, 'wrong-id', 'task.json'), JSON.stringify(makeTask('other-task')))
    fs.mkdirSync(path.join(tasksDir, 'bad id!'))
    fs.writeFileSync(path.join(tasksDir, 'loose-file.txt'), 'not a task')

    const backupFile = path.join(root, 'bundle.json')
    const created = createAgentDataBackup({ tasksDir, destinationFile: backupFile })
    expect(created.taskCount).toBe(1)
    expect(created.fileCount).toBe(1)
    const skipped = Object.fromEntries(created.skipped.map((item) => [item.id, item.reason]))
    expect(skipped['empty-task']).toContain('missing task.json')
    expect(skipped['broken-json']).toContain('not valid JSON')
    expect(skipped['wrong-id']).toContain('does not match')
    expect(skipped['bad id!']).toBe('invalid task id')
    expect(skipped['loose-file.txt']).toBe('task entry is not a regular directory')
    expect(verifyAgentDataBackup(backupFile).ok).toBe(true)
  })

  it('refuses a backup destination inside the task directory', () => {
    const root = tempDir()
    const tasksDir = path.join(root, 'tasks')
    writeTask(tasksDir, 'task-a', makeTask('task-a'))
    expect(() => createAgentDataBackup({ tasksDir, destinationFile: path.join(tasksDir, 'backup.json') })).toThrow(
      /outside the task directory/
    )
    expect(() =>
      createAgentDataBackup({ tasksDir, destinationFile: path.join(tasksDir, 'task-a', 'backup.json') })
    ).toThrow(/outside the task directory/)
    expect(fs.existsSync(path.join(tasksDir, 'backup.json'))).toBe(false)
  })

  it('does not follow hard-linked task files', () => {
    const root = tempDir()
    const tasksDir = path.join(root, 'tasks')
    const outside = path.join(root, 'linked.json')
    fs.writeFileSync(outside, JSON.stringify(makeTask('linked-task')))
    const dir = path.join(tasksDir, 'linked-task')
    fs.mkdirSync(dir, { recursive: true })
    fs.linkSync(outside, path.join(dir, 'task.json'))

    const backupFile = path.join(root, 'bundle.json')
    const created = createAgentDataBackup({ tasksDir, destinationFile: backupFile })
    expect(created.taskCount).toBe(0)
    expect(created.skipped).toEqual([{ id: 'linked-task', reason: 'task.json is a hard-linked file' }])
  })
})

describe('verifyAgentDataBackup', () => {
  it('reports missing files, directories and malformed JSON without throwing', () => {
    const root = tempDir()
    const missing = verifyAgentDataBackup(path.join(root, 'missing.json'))
    expect(missing.ok).toBe(false)
    expect(missing.errors[0]).toContain('Cannot read backup file')

    const asDirectory = verifyAgentDataBackup(root)
    expect(asDirectory.ok).toBe(false)

    const invalidJson = path.join(root, 'invalid.json')
    fs.writeFileSync(invalidJson, '{not json')
    const invalid = verifyAgentDataBackup(invalidJson)
    expect(invalid.ok).toBe(false)
    expect(invalid.errors[0]).toContain('not valid JSON')
  })

  it('rejects wrong format or version and tampered checksums', () => {
    const root = tempDir()
    const tasksDir = path.join(root, 'tasks')
    writeTask(tasksDir, 'task-a', makeTask('task-a'), '{"type":"task.created","at":"2026-12-22T00:00:00.000Z"}\n')
    const backupFile = path.join(root, 'bundle.json')
    createAgentDataBackup({ tasksDir, destinationFile: backupFile })
    const original = JSON.parse(fs.readFileSync(backupFile, 'utf8'))

    const tampered = path.join(root, 'tampered.json')
    const modified = JSON.parse(JSON.stringify(original))
    modified.tasks[0].task.goal = 'changed after backup'
    fs.writeFileSync(tampered, JSON.stringify(modified))
    const tamperedResult = verifyAgentDataBackup(tampered)
    expect(tamperedResult.ok).toBe(false)
    expect(tamperedResult.errors.join(' ')).toContain('checksum mismatch')

    const wrongFormat = path.join(root, 'wrong-format.json')
    fs.writeFileSync(wrongFormat, JSON.stringify({ ...original, format: 'other', version: 2 }))
    const formatResult = verifyAgentDataBackup(wrongFormat)
    expect(formatResult.ok).toBe(false)
    expect(formatResult.errors.join(' ')).toContain('Unsupported backup format')
    expect(formatResult.errors.join(' ')).toContain('Unsupported backup version')

    const wrongCounts = path.join(root, 'wrong-counts.json')
    fs.writeFileSync(wrongCounts, JSON.stringify({ ...original, manifest: { ...original.manifest, taskCount: 9 } }))
    expect(verifyAgentDataBackup(wrongCounts).errors.join(' ')).toContain('taskCount mismatch')
  })
})

describe('restoreAgentDataBackup', () => {
  it('round-trips tasks and event logs into a fresh directory without leftover temp files', () => {
    const root = tempDir()
    const sourceDir = path.join(root, 'source')
    const targetDir = path.join(root, 'target')
    const events =
      '{"type":"task.created","at":"2026-12-22T00:00:00.000Z"}\n{"type":"state.changed","at":"2026-12-22T00:01:00.000Z","from":"RUNNING","to":"COMPLETED"}\n'
    writeTask(sourceDir, 'task-a', makeTask('task-a'), events)
    writeTask(sourceDir, 'task-b', makeTask('task-b', { state: 'FAILED', lastError: 'boom' }))
    const backupFile = path.join(root, 'bundle.json')
    createAgentDataBackup({ tasksDir: sourceDir, destinationFile: backupFile })

    const restored = restoreAgentDataBackup({ backupFile, tasksDir: targetDir, existing: 'skip' })
    expect(restored).toEqual({
      ok: true,
      dryRun: false,
      restored: ['task-a', 'task-b'],
      skipped: [],
      failed: [],
      errors: []
    })
    expect(fs.readFileSync(path.join(targetDir, 'task-a', 'events.jsonl'), 'utf8')).toBe(events)
    expect(JSON.parse(fs.readFileSync(path.join(targetDir, 'task-a', 'task.json'), 'utf8'))).toEqual(makeTask('task-a'))
    expect(JSON.parse(fs.readFileSync(path.join(targetDir, 'task-b', 'task.json'), 'utf8'))).toMatchObject({
      state: 'FAILED',
      lastError: 'boom'
    })
    expect(fs.existsSync(path.join(targetDir, 'task-b', 'events.jsonl'))).toBe(false)
    expect(listTempFiles(targetDir)).toEqual([])
  })

  it('does not touch anything when the backup fails verification', () => {
    const root = tempDir()
    const sourceDir = path.join(root, 'source')
    const targetDir = path.join(root, 'target')
    writeTask(sourceDir, 'task-a', makeTask('task-a'))
    const backupFile = path.join(root, 'bundle.json')
    createAgentDataBackup({ tasksDir: sourceDir, destinationFile: backupFile })
    const raw = JSON.parse(fs.readFileSync(backupFile, 'utf8'))
    raw.tasks[0].task.goal = 'tampered'
    fs.writeFileSync(backupFile, JSON.stringify(raw))

    const result = restoreAgentDataBackup({ backupFile, tasksDir: targetDir, existing: 'overwrite' })
    expect(result.ok).toBe(false)
    expect(result.restored).toEqual([])
    expect(result.errors.join(' ')).toContain('checksum mismatch')
    expect(fs.existsSync(targetDir)).toBe(false)
  })

  it('rejects backups containing unsafe task ids', () => {
    const root = tempDir()
    const backupFile = path.join(root, 'evil.json')
    const emptySha = crypto.createHash('sha256').update('[]', 'utf8').digest('hex')
    fs.writeFileSync(
      backupFile,
      JSON.stringify({
        format: 'openagent-backup',
        version: 1,
        createdAt: '2026-12-22T00:00:00.000Z',
        tasks: [
          { id: '../evil', task: makeTask('../evil') },
          { id: 'CON', task: makeTask('CON') }
        ],
        manifest: { taskCount: 2, fileCount: 2, sha256: emptySha }
      })
    )
    const verify = verifyAgentDataBackup(backupFile)
    expect(verify.ok).toBe(false)
    expect(verify.errors.filter((error) => error.includes('unsafe task id'))).toHaveLength(2)
    const result = restoreAgentDataBackup({ backupFile, tasksDir: path.join(root, 'tasks') })
    expect(result.ok).toBe(false)
    expect(result.restored).toEqual([])
    expect(fs.existsSync(path.join(root, 'evil'))).toBe(false)
  })

  it('skips existing tasks by default and overwrites them on request (dropping stale events)', () => {
    const root = tempDir()
    const sourceDir = path.join(root, 'source')
    const targetDir = path.join(root, 'target')
    writeTask(sourceDir, 'task-a', makeTask('task-a', { goal: 'fresh' }))
    writeTask(sourceDir, 'task-b', makeTask('task-b', { goal: 'fresh-b' }))
    const backupFile = path.join(root, 'bundle.json')
    createAgentDataBackup({ tasksDir: sourceDir, destinationFile: backupFile })

    writeTask(
      targetDir,
      'task-a',
      makeTask('task-a', { goal: 'old' }),
      '{"type":"task.created","at":"2026-12-22T00:00:00.000Z"}\n'
    )

    const skipped = restoreAgentDataBackup({ backupFile, tasksDir: targetDir })
    expect(skipped).toMatchObject({ ok: true, restored: ['task-b'], skipped: ['task-a'], failed: [] })
    expect(JSON.parse(fs.readFileSync(path.join(targetDir, 'task-a', 'task.json'), 'utf8')).goal).toBe('old')

    const dryRun = restoreAgentDataBackup({ backupFile, tasksDir: targetDir, existing: 'overwrite', dryRun: true })
    expect(dryRun).toEqual({
      ok: true,
      dryRun: true,
      restored: ['task-a', 'task-b'],
      skipped: [],
      failed: [],
      errors: []
    })
    expect(JSON.parse(fs.readFileSync(path.join(targetDir, 'task-a', 'task.json'), 'utf8')).goal).toBe('old')

    const overwritten = restoreAgentDataBackup({ backupFile, tasksDir: targetDir, existing: 'overwrite' })
    expect(overwritten).toEqual({
      ok: true,
      dryRun: false,
      restored: ['task-a', 'task-b'],
      skipped: [],
      failed: [],
      errors: []
    })
    expect(JSON.parse(fs.readFileSync(path.join(targetDir, 'task-a', 'task.json'), 'utf8')).goal).toBe('fresh')
    // Backup has no log for task-a, so the stale events file must not survive the overwrite.
    expect(fs.existsSync(path.join(targetDir, 'task-a', 'events.jsonl'))).toBe(false)
    expect(listTempFiles(targetDir)).toEqual([])
  })

  it('refuses to overwrite a task directory whose task.json is hard-linked to another file', () => {
    const root = tempDir()
    const sourceDir = path.join(root, 'source')
    const targetDir = path.join(root, 'target')
    writeTask(sourceDir, 'task-a', makeTask('task-a', { goal: 'fresh' }))
    const backupFile = path.join(root, 'bundle.json')
    createAgentDataBackup({ tasksDir: sourceDir, destinationFile: backupFile })

    const outside = path.join(root, 'outside.json')
    fs.writeFileSync(outside, JSON.stringify(makeTask('task-a', { goal: 'outside' })))
    fs.mkdirSync(path.join(targetDir, 'task-a'), { recursive: true })
    fs.linkSync(outside, path.join(targetDir, 'task-a', 'task.json'))

    const result = restoreAgentDataBackup({ backupFile, tasksDir: targetDir, existing: 'overwrite' })
    expect(result.ok).toBe(false)
    expect(result.restored).toEqual([])
    expect(result.failed).toHaveLength(1)
    expect(result.failed[0]).toMatchObject({ id: 'task-a' })
    expect(result.failed[0]?.error).toContain('hard-linked file')
    expect(JSON.parse(fs.readFileSync(outside, 'utf8')).goal).toBe('outside')
  })

  it('rolls an overwritten task back to its previous files when a later write fails', () => {
    const root = tempDir()
    const sourceDir = path.join(root, 'source')
    const targetDir = path.join(root, 'target')
    writeTask(
      sourceDir,
      'task-a',
      makeTask('task-a', { goal: 'new' }),
      '{"type":"task.created","at":"2026-12-22T00:00:00.000Z"}\n'
    )
    const backupFile = path.join(root, 'bundle.json')
    createAgentDataBackup({ tasksDir: sourceDir, destinationFile: backupFile })

    const oldTask = makeTask('task-a', { goal: 'old' })
    writeTask(targetDir, 'task-a', oldTask, '{"type":"task.created","at":"2025-01-01T00:00:00.000Z"}\n')

    const mirror = path.join(targetDir, 'task-a', 'task.json.bak')
    const originalBytes = Buffer.from([0xff, 0x00, 0x41])
    fs.writeFileSync(mirror, originalBytes)
    renameHook.active = true
    let result
    try {
      result = restoreAgentDataBackup({ backupFile, tasksDir: targetDir, existing: 'overwrite' })
    } finally {
      renameHook.active = false
    }
    expect(result?.ok).toBe(false)
    expect(result?.restored).toEqual([])
    expect(result?.failed).toHaveLength(1)
    expect(result?.failed[0]?.error).toContain('simulated disk failure')
    expect(fs.readFileSync(mirror)).toEqual(originalBytes)
    // The old snapshot and event log remain intact and no temp files leak.
    expect(JSON.parse(fs.readFileSync(path.join(targetDir, 'task-a', 'task.json'), 'utf8')).goal).toBe('old')
    expect(fs.readFileSync(path.join(targetDir, 'task-a', 'events.jsonl'), 'utf8')).toBe(
      '{"type":"task.created","at":"2025-01-01T00:00:00.000Z"}\n'
    )
    expect(listTempFiles(targetDir)).toEqual([])
  })
})

describe('offline restore boundaries', () => {
  it('refreshes recovery mirrors and refuses linked mirrors even in dry-run', () => {
    const root = tempDir()
    const source = path.join(root, 'source')
    const tasksDir = path.join(root, 'target')
    const backupFile = path.join(root, 'bundle.json')
    writeTask(source, 'a', makeTask('a'))
    createAgentDataBackup({ tasksDir: source, destinationFile: backupFile })
    const dir = writeTask(tasksDir, 'a', makeTask('a', { goal: 'obsolete' }))
    const mirror = path.join(dir, 'task.json.bak')
    fs.writeFileSync(mirror, 'stale')
    expect(restoreAgentDataBackup({ backupFile, tasksDir, existing: 'overwrite' }).ok).toBe(true)
    expect(fs.readFileSync(mirror, 'utf8')).toBe(fs.readFileSync(path.join(dir, 'task.json'), 'utf8'))
    fs.linkSync(mirror, path.join(root, 'outside'))
    expect(restoreAgentDataBackup({ backupFile, tasksDir, existing: 'overwrite', dryRun: true }).ok).toBe(false)
  })

  it('does not read from or create files through a directory junction', () => {
    const root = tempDir()
    const tasksDir = path.join(root, 'tasks')
    const alias = path.join(root, 'alias')
    writeTask(tasksDir, 'a', makeTask('a'))
    const backupFile = path.join(root, 'bundle.json')
    createAgentDataBackup({ tasksDir, destinationFile: backupFile })
    fs.symlinkSync(tasksDir, alias, 'junction')
    expect(restoreAgentDataBackup({ backupFile, tasksDir: path.join(alias, 'new') }).ok).toBe(false)
    expect(fs.existsSync(path.join(tasksDir, 'new'))).toBe(false)
    expect(() => createAgentDataBackup({ tasksDir: alias, destinationFile: backupFile })).toThrow()
  })

  it('rejects linked backup files and never echoes malformed payloads in verification errors', () => {
    const root = tempDir()
    const tasksDir = path.join(root, 'tasks')
    const backupFile = path.join(root, 'bundle.json')
    writeTask(tasksDir, 'a', makeTask('a'))
    createAgentDataBackup({ tasksDir, destinationFile: backupFile })
    fs.linkSync(backupFile, path.join(root, 'outside'))
    expect(verifyAgentDataBackup(backupFile).ok).toBe(false)
    fs.unlinkSync(backupFile)
    fs.writeFileSync(backupFile, 'SECRET_TOKEN missing json')
    expect(verifyAgentDataBackup(backupFile).errors.join(' ')).not.toContain('SECRET_TOKEN')
  })

  it('skips task snapshots and events with undeclared credential fields', () => {
    const root = tempDir()
    const tasksDir = path.join(root, 'tasks')
    const backupFile = path.join(root, 'bundle.json')
    const task = { ...makeTask('a'), apiKey: 'SECRET_TOKEN' }
    writeTask(tasksDir, 'a', task)
    writeTask(tasksDir, 'b', makeTask('b'), '{"type":"task.error","at":"now","apiKey":"SECRET_TOKEN"}')
    expect(createAgentDataBackup({ tasksDir, destinationFile: backupFile }).skipped).toHaveLength(2)
    expect(fs.readFileSync(backupFile, 'utf8')).not.toContain('SECRET_TOKEN')
  })
})
