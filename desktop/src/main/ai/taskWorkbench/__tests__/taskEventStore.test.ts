import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { makeTaskEvent, type TaskState } from '@shared/ai/taskWorkbench'

import { TaskEventStore, TaskEventStoreError } from '../taskEventStore'

let baseDir: string
let store: TaskEventStore

const createInput = {
  id: 'task-1',
  requestId: 'req-1',
  sessionId: 'session-1',
  workspaceId: 'workspace-1',
  runtime: 'hermes' as const,
  model: 'deepseek-v4.1-flash',
  prompt: 'Summarize pending items into report.md'
}

function stateEvent(seq: number, from: TaskState, to: TaskState) {
  return makeTaskEvent('task-1', seq, 'state.changed', { from, to })
}

beforeEach(() => {
  baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oad-store-'))
  store = new TaskEventStore({ baseDir, now: () => '2026-12-20T00:00:00.000Z' })
})

afterEach(() => {
  fs.rmSync(baseDir, { recursive: true, force: true })
})

describe('TaskEventStore', () => {
  it('is idempotent for repeated task creation with the same requestId (double send)', () => {
    const first = store.createTask(createInput)
    const second = store.createTask({ ...createInput, id: 'task-2' })
    expect(first.created).toBe(true)
    expect(second.created).toBe(false)
    expect(second.task.id).toBe('task-1')
    expect(store.listTasks()).toHaveLength(1)
  })

  it('persists events in order and ignores duplicate deliveries', () => {
    store.createTask(createInput)
    const created = makeTaskEvent('task-1', 1, 'task.created', {
      requestId: 'req-1',
      sessionId: 'session-1',
      workspaceId: 'workspace-1',
      runtime: 'hermes',
      model: 'deepseek-v4.1-flash',
      inputHashes: [{ name: 'a.md', sha256: '1'.repeat(64) }]
    })
    expect(store.appendEvent(created).status).toBe('applied')
    const preparing = stateEvent(2, 'queued', 'preparing')
    expect(store.appendEvent(preparing).status).toBe('applied')

    const duplicate = store.appendEvent(preparing)
    expect(duplicate.status).toBe('duplicate')
    expect(duplicate.task.lastSeq).toBe(2)
    expect(store.appendEvent(created).status).toBe('duplicate')

    expect(store.readEvents('task-1').map((e) => e.seq)).toEqual([1, 2])
    expect(store.getTask('task-1')?.state).toBe('preparing')
    expect(store.getTask('task-1')?.inputHashes).toEqual([{ name: 'a.md', sha256: '1'.repeat(64) }])
  })

  it('rejects gaps without advancing and lets the caller backfill from the persisted log', () => {
    store.createTask(createInput)
    store.appendEvent(
      makeTaskEvent('task-1', 1, 'task.created', {
        requestId: 'req-1',
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        runtime: 'hermes',
        model: 'deepseek-v4.1-flash',
        inputHashes: []
      })
    )
    store.appendEvent(stateEvent(2, 'queued', 'preparing'))
    const gap = store.appendEvent(stateEvent(4, 'running', 'validating'))
    expect(gap.status).toBe('gap')
    if (gap.status === 'gap') expect(gap.missingFrom).toBe(3)
    expect(store.getTask('task-1')?.lastSeq).toBe(2)

    expect(store.readEvents('task-1', 3).map((e) => e.seq)).toEqual([])
    expect(store.appendEvent(stateEvent(3, 'preparing', 'running')).status).toBe('applied')
    expect(store.appendEvent(stateEvent(4, 'running', 'validating')).status).toBe('applied')
    expect(store.getTask('task-1')?.state).toBe('validating')
  })

  it('throws on a conflicting eventId for an already used seq', () => {
    store.createTask(createInput)
    store.appendEvent(stateEvent(1, 'queued', 'preparing'))
    const conflicting = { ...stateEvent(1, 'queued', 'preparing'), eventId: 'other-event' }
    expect(() => store.appendEvent(conflicting)).toThrow(TaskEventStoreError)
    try {
      store.appendEvent(conflicting)
    } catch (error) {
      expect((error as TaskEventStoreError).code).toBe('seq_conflict')
    }
  })

  it('keeps terminal state against late events and does not log stale events', () => {
    store.createTask(createInput)
    const events = [
      stateEvent(1, 'queued', 'preparing'),
      stateEvent(2, 'preparing', 'running'),
      stateEvent(3, 'running', 'validating'),
      stateEvent(4, 'validating', 'awaitingApproval'),
      stateEvent(5, 'awaitingApproval', 'cancelling'),
      stateEvent(6, 'cancelling', 'cancelled')
    ]
    for (const event of events) expect(store.appendEvent(event).status).toBe('applied')
    const late = makeTaskEvent('task-1', 7, 'commit.result', { ok: true, targetPath: 'report.md', sha256: 'x' })
    const stale = store.appendEvent(late)
    expect(stale.status).toBe('stale')
    expect(store.getTask('task-1')?.state).toBe('cancelled')
    expect(store.readEvents('task-1')).toHaveLength(6)
  })

  it('resumes appending after a torn log tail without damaging earlier multibyte events', () => {
    store.createTask(createInput)
    const created = makeTaskEvent('task-1', 1, 'task.created', {
      requestId: 'req-1',
      sessionId: 'session-1',
      workspaceId: 'workspace-1',
      runtime: 'hermes',
      model: 'deepseek-v4.1-flash',
      inputHashes: [{ name: '清单.md', sha256: 'f'.repeat(64) }]
    })
    store.appendEvent(created)
    store.appendEvent(stateEvent(2, 'queued', 'preparing'))
    fs.appendFileSync(path.join(baseDir, 'task-1', 'events.jsonl'), '{"taskId":"task-1","seq":3')

    const restarted = new TaskEventStore({ baseDir })
    expect(restarted.readEvents('task-1').map((e) => e.seq)).toEqual([1, 2])
    expect(restarted.listTasks().map((t) => t.id)).toEqual(['task-1'])
    expect(restarted.getTask('task-1')?.state).toBe('preparing')
    const interrupted = stateEvent(3, 'preparing', 'interrupted')
    expect(restarted.appendEvent(interrupted).status).toBe('applied')

    const next = new TaskEventStore({ baseDir })
    expect(next.readEvents('task-1')).toEqual([created, stateEvent(2, 'queued', 'preparing'), interrupted])
    expect(next.recoverTask('task-1')?.state).toBe('interrupted')
  })

  it('recovers a complete event that was persisted before the newline and snapshot', () => {
    store.createTask(createInput)
    store.appendEvent(stateEvent(1, 'queued', 'preparing'))
    expect(store.getTask('task-1')?.state).toBe('preparing')
    const running = stateEvent(2, 'preparing', 'running')
    fs.appendFileSync(path.join(baseDir, 'task-1', 'events.jsonl'), JSON.stringify(running))
    expect(store.getTask('task-1')?.state).toBe('running')
    store.appendEvent(stateEvent(3, 'running', 'interrupted'))
    const next = new TaskEventStore({ baseDir })
    expect(next.readEvents('task-1').map((event) => event.seq)).toEqual([1, 2, 3])
    expect(next.recoverTask('task-1')?.state).toBe('interrupted')
  })

  it('ignores a replaced snapshot claiming success without a corresponding event', () => {
    store.createTask(createInput)
    const { task } = store.appendEvent(stateEvent(1, 'queued', 'preparing'))
    expect(store.getTask(task.id)?.state).toBe('preparing')
    const file = path.join(baseDir, task.id, 'task.json')
    fs.writeFileSync(file, JSON.stringify({ ...task, state: 'succeeded' }))
    expect(store.getTask(task.id)?.state).toBe('preparing')
    expect(store.appendEvent(stateEvent(2, 'preparing', 'interrupted')).status).toBe('applied')
  })

  it('does not let an unreadable approval interrupt recovery of another task', () => {
    store.createTask(createInput)
    store.createTask({ ...createInput, id: 'task-2', requestId: 'req-2' })
    store.appendEvent(stateEvent(1, 'queued', 'preparing'))
    store.appendEvent(stateEvent(2, 'preparing', 'running'))
    store.appendEvent(stateEvent(3, 'running', 'validating'))
    store.appendEvent(stateEvent(4, 'validating', 'awaitingApproval'))
    const invalid = { ...stateEvent(5, 'awaitingApproval', 'committing'), type: 'approval.requested', payload: {} }
    fs.appendFileSync(path.join(baseDir, 'task-1', 'events.jsonl'), JSON.stringify(invalid) + '\n')
    const [first, second] = store.recoverAll().sort((a, b) => a.id.localeCompare(b.id))
    expect(first).toMatchObject({ id: 'task-1', state: 'failed' })
    expect(first.pendingApproval).toBeUndefined()
    expect(second).toMatchObject({ id: 'task-2', state: 'queued' })
  })

  it.each(['corrupt record', 'lost log suffix'])(
    'isolates a %s without hiding healthy tasks or allowing stale appends',
    (failure) => {
      store.createTask(createInput)
      store.createTask({ ...createInput, id: 'task-2', requestId: 'req-2' })
      store.appendEvent(stateEvent(1, 'queued', 'preparing'))
      store.appendEvent(stateEvent(2, 'preparing', 'running'))
      const file = path.join(baseDir, 'task-1', 'events.jsonl')
      const broken =
        failure === 'corrupt record'
          ? '{broken}\n' + JSON.stringify(stateEvent(2, 'preparing', 'running')) + '\n'
          : JSON.stringify(stateEvent(1, 'queued', 'preparing')) + '\n'
      fs.writeFileSync(file, broken)
      const list = store.listTasks()
      expect(list).toContainEqual(expect.objectContaining({ id: 'task-2', state: 'queued' }))
      expect(list).toContainEqual(
        expect.objectContaining({
          id: 'task-1',
          state: 'failed',
          error: expect.objectContaining({ code: 'internal_error' })
        })
      )
      expect(() => store.appendEvent(stateEvent(3, 'running', 'validating'))).toThrow(TaskEventStoreError)
      expect(fs.readFileSync(file, 'utf8')).toBe(broken)
    }
  )

  it('keeps each destination available across restart after removing transient approval details', () => {
    store.createTask(createInput)
    store.createTask({ ...createInput, id: 'task-2', requestId: 'req-2' })
    const target = path.join(baseDir, '已批准报告')
    store.saveTargetRoot('task-1', target)
    store.saveApprovalContext('task-1', {
      sourceRoot: baseDir,
      targetRoot: target,
      stagingRoot: baseDir,
      outputName: 'report.md'
    })
    store.clearApprovalContext('task-1')
    const next = new TaskEventStore({ baseDir })
    expect(next.getTargetRoot('task-1')).toBe(target)
    expect(next.getApprovalContext('task-1')).toBeUndefined()
    expect(next.getTargetRoot('task-2')).toBeUndefined()
    expect(() => next.saveTargetRoot('task-2', 'relative')).toThrow(TaskEventStoreError)
    expect(next.getTargetRoot('../task-1')).toBeUndefined()
  })

  it('rebuilds the snapshot from the log when the snapshot is missing or stale', () => {
    store.createTask(createInput)
    store.appendEvent(
      makeTaskEvent('task-1', 1, 'task.created', {
        requestId: 'req-1',
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        runtime: 'hermes',
        model: 'deepseek-v4.1-flash',
        inputHashes: []
      })
    )
    store.appendEvent(stateEvent(2, 'queued', 'preparing'))
    store.appendEvent(stateEvent(3, 'preparing', 'running'))
    fs.writeFileSync(path.join(baseDir, 'task-1', 'task.json'), '{broken')
    const recovered = store.recoverTask('task-1')
    expect(recovered?.state).toBe('running')
    expect(recovered?.lastSeq).toBe(3)
    expect(fs.readFileSync(path.join(baseDir, 'task-1', 'task.json'), 'utf8')).toContain('"state": "running"')
    // repeated recovery is stable
    expect(store.recoverAll()).toHaveLength(1)
    expect(store.getTask('task-1')?.state).toBe('running')
  })

  it('rejects unknown or unsafe task ids and lists newest first', () => {
    expect(store.getTask('../escape')).toBeUndefined()
    expect(() => store.appendEvent(stateEvent(1, 'queued', 'preparing'))).toThrow(/Unknown task|Invalid task/)
    const later = new TaskEventStore({ baseDir, now: () => '2026-12-21T00:00:00.000Z' })
    store.createTask(createInput)
    later.createTask({ ...createInput, id: 'task-2', requestId: 'req-2' })
    expect(store.listTasks().map((t) => t.id)).toEqual(['task-2', 'task-1'])
  })
})
