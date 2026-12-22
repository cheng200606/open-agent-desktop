import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { AgentTaskEvent, AgentTaskRecord } from '@shared/ai/runtime/agentTask'
import { AgentTaskStore } from '@shared/ai/runtime/agentTaskStore'

import { AgentRuntime, createStaticPlanner } from '../agentRuntime'

const dirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-agent-store-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function runningTask(overrides: Partial<AgentTaskRecord> = {}): AgentTaskRecord {
  return {
    id: 'crash-task',
    goal: 'recover me',
    state: 'RUNNING',
    attempt: 0,
    maxAttempts: 3,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
    plan: {
      id: 'plan-1',
      goal: 'recover me',
      createdAt: '2026-12-22T00:00:00.000Z',
      steps: [{ id: 'step-1', title: 'first', status: 'running' }]
    },
    ...overrides
  }
}

describe('AgentTaskStore crash consistency', () => {
  it('replays events appended after the last snapshot and respects the terminal state', () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create(runningTask())
    const seeded = store.commit(runningTask(), [
      { type: 'state.changed', at: '2026-12-22T00:00:01.000Z', from: 'PLANNING', to: 'RUNNING' }
    ])
    expect(seeded.eventSeq).toBe(1)

    // Crash after the events were appended but before the next snapshot was written.
    store.appendEvent('crash-task', {
      type: 'step.updated',
      at: '2026-12-22T00:00:02.000Z',
      stepId: 'step-1',
      message: 'completed'
    })
    store.appendEvent('crash-task', {
      type: 'state.changed',
      at: '2026-12-22T00:00:03.000Z',
      from: 'RUNNING',
      to: 'COMPLETED'
    })

    const restarted = new AgentTaskStore({ baseDir: dir })
    // The log proves the task finished; recovery must not downgrade it to PAUSED.
    expect(restarted.recoverInterrupted()).toEqual([])
    const repaired = restarted.get('crash-task')
    expect(repaired?.state).toBe('COMPLETED')
    expect(repaired?.plan?.steps[0]?.status).toBe('completed')
    expect(repaired?.eventSeq).toBe(3)
    // The repaired snapshot is persisted, so a second store sees it without replaying again.
    const persisted = JSON.parse(fs.readFileSync(path.join(dir, 'crash-task', 'task.json'), 'utf8'))
    expect(persisted).toMatchObject({ state: 'COMPLETED', eventSeq: 3 })
    expect(restarted.events('crash-task')).toHaveLength(3)
  })

  it('keeps step progress replayed from the log when recovering an active task to PAUSED', () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create(runningTask())
    store.appendEvent('crash-task', {
      type: 'step.updated',
      at: '2026-12-22T00:00:02.000Z',
      stepId: 'step-1',
      message: 'completed'
    })

    const restarted = new AgentTaskStore({ baseDir: dir })
    const recovered = restarted.recoverInterrupted()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.state).toBe('PAUSED')
    expect(recovered[0]?.plan?.steps[0]?.status).toBe('completed')
    expect(restarted.events('crash-task').at(-1)).toMatchObject({ type: 'state.changed', to: 'PAUSED' })
  })

  it('repairs a task.error event (attempt and error message) that was not yet in the snapshot', () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create(runningTask({ id: 'error-task' }))
    store.appendEvent('error-task', {
      type: 'task.error',
      at: '2026-12-22T00:00:05.000Z',
      message: 'gateway timeout',
      attempt: 1
    })
    store.appendEvent('error-task', {
      type: 'task.error',
      at: '2026-12-22T00:00:06.000Z',
      message: 'gateway timeout',
      attempt: 2
    })

    const restarted = new AgentTaskStore({ baseDir: dir })
    const repaired = restarted.get('error-task')
    expect(repaired?.attempt).toBe(2)
    expect(repaired?.lastError).toBe('gateway timeout')
    expect(repaired?.eventSeq).toBe(2)
  })

  it('falls back to the last known-good snapshot when task.json is unreadable and repairs it', () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create(runningTask())
    store.save(runningTask({ attempt: 1, result: 'first step finished' }))

    fs.writeFileSync(path.join(dir, 'crash-task', 'task.json'), '{"id":"crash-task", truncated')
    const restarted = new AgentTaskStore({ baseDir: dir })
    // Polling never resurrects a corrupted snapshot.
    expect(restarted.list()).toEqual([])
    const recovered = restarted.get('crash-task')
    expect(recovered).toMatchObject({ id: 'crash-task', attempt: 1, state: 'RUNNING', result: 'first step finished' })
    // The repaired primary snapshot is readable again and the backup is never replaced by a torn primary.
    const repairedRaw = fs.readFileSync(path.join(dir, 'crash-task', 'task.json'), 'utf8')
    expect(JSON.parse(repairedRaw)).toMatchObject({ attempt: 1, state: 'RUNNING' })
    expect(restarted.recoverInterrupted().map((task) => task.state)).toEqual(['PAUSED'])
    expect(restarted.get('crash-task')?.attempt).toBe(1)
  })

  it('does not replay legacy snapshots that predate eventSeq', () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    const created = store.create(runningTask({ id: 'legacy-task' }))
    const legacy = { ...created }
    delete legacy.eventSeq
    fs.writeFileSync(path.join(dir, 'legacy-task', 'task.json'), JSON.stringify(legacy))
    store.appendEvent('legacy-task', {
      type: 'task.error',
      at: '2026-12-22T00:00:05.000Z',
      message: 'old error',
      attempt: 2
    })

    const restarted = new AgentTaskStore({ baseDir: dir })
    const record = restarted.get('legacy-task')
    expect(record?.attempt).toBe(0)
    expect(record?.lastError).toBeUndefined()
    expect(record?.eventSeq).toBeUndefined()
  })

  it('ignores a torn trailing event line and continues sequence numbering', () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create(runningTask())
    const first = store.appendEvent('crash-task', { type: 'plan.updated', at: '2026-12-22T00:00:01.000Z' })
    expect(first).toBe(1)
    fs.appendFileSync(path.join(dir, 'crash-task', 'events.jsonl'), '{"type":"step.updated","at":')

    const restarted = new AgentTaskStore({ baseDir: dir })
    const second = restarted.appendEvent('crash-task', {
      type: 'state.changed',
      at: '2026-12-22T00:00:02.000Z',
      from: 'RUNNING',
      to: 'COMPLETED'
    })
    expect(second).toBe(2)
    const events = restarted.events('crash-task')
    expect(events).toHaveLength(2)
    expect(events.map((event) => event.type)).toEqual(['plan.updated', 'state.changed'])
    expect(restarted.get('crash-task')?.state).toBe('COMPLETED')
  })
})

describe('AgentRuntime with a commit-capable durable store', () => {
  it('commits snapshot + events and flushes the completion event', async () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'one' }, { title: 'two' }]),
      executor: async () => ({ ok: true, summary: 'done' }),
      store
    })
    const result = await runtime.run('commit path')
    expect(result.succeeded).toBe(true)

    const persisted = store.get(result.task.id)
    expect(persisted?.state).toBe('COMPLETED')
    const events = store.events(result.task.id)
    expect(events.length).toBeGreaterThan(3)
    expect(events.at(-1)).toMatchObject({ type: 'state.changed', to: 'COMPLETED' })
    expect(persisted?.eventSeq).toBe(events.length)
    // A restart does not re-pause or duplicate anything.
    const restarted = new AgentTaskStore({ baseDir: dir })
    expect(restarted.recoverInterrupted()).toEqual([])
    expect(restarted.events(result.task.id)).toHaveLength(events.length)
    expect(restarted.get(result.task.id)?.state).toBe('COMPLETED')
  })

  it('still refuses to report completion when the commit-capable store rejects the terminal snapshot', async () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    const failingStore = {
      create: store.create.bind(store),
      save: store.save.bind(store),
      appendEvent: store.appendEvent.bind(store),
      commit(task: AgentTaskRecord, events: readonly AgentTaskEvent[] = []) {
        if (task.state === 'COMPLETED') throw new Error('disk full')
        return store.commit(task, events)
      }
    }
    const runtime = new AgentRuntime({
      planner: createStaticPlanner([{ title: 'complete' }]),
      executor: async () => ({ ok: true }),
      store: failingStore
    })
    const result = await runtime.run('terminal failure')
    expect(result.task.state).toBe('FAILED')
    expect(result.events.some((event) => event.to === 'COMPLETED')).toBe(false)
    const persisted = store.get(result.task.id)
    expect(persisted?.state).toBe('FAILED')
    expect(store.events(result.task.id).some((event) => event.to === 'COMPLETED')).toBe(false)
  })
})
