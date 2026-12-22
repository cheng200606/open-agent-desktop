import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { getCoreToolDispatcher, registerCoreTool, resetCoreBridgeForTest } from '@main/ai/core'
import { createAgentTask } from '@shared/ai/runtime/agentTask'
import { AgentTaskStore } from '@shared/ai/runtime/agentTaskStore'

import { AgentRuntime } from '../agentRuntime'
import { createExplicitStepPlanner, createCoreToolExecutor, listRuntimeTools } from '../localToolRuntime'
import { createPersistedRuntime, type RunningFixture } from './helpers/runtimeFixture'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, default: { ...actual } }
})

const fixtures: RunningFixture[] = []

afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.cleanup()
  resetCoreBridgeForTest()
})

describe('AgentRuntime persistence and recovery', () => {
  it('persists task snapshot and event log during a run', async () => {
    const fixture = createPersistedRuntime({ steps: ['one', 'two'] })
    fixtures.push(fixture)
    const result = await fixture.runtime.run('persist me')
    expect(result.succeeded).toBe(true)

    const persisted = fixture.store.get(result.task.id)
    expect(persisted).toMatchObject({ id: result.task.id, goal: 'persist me', state: 'COMPLETED' })
    expect(persisted?.plan?.steps.map((step) => step.status)).toEqual(['completed', 'completed'])
    const events = fixture.store.events(result.task.id)
    expect(events.length).toBeGreaterThan(0)
    expect(events.some((event) => event.type === 'plan.updated')).toBe(true)
    expect(fixture.store.list().map((task) => task.id)).toContain(result.task.id)
  })

  it('marks an interrupted non-terminal task PAUSED on restart recovery', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-agent-store-'))
    const store = new AgentTaskStore({ baseDir: dir })
    const interrupted = {
      id: 'task-interrupted',
      goal: 'resume me',
      state: 'RUNNING' as const,
      attempt: 1,
      maxAttempts: 3,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z'
    }
    store.create(interrupted)
    store.appendEvent(interrupted.id, {
      type: 'state.changed',
      at: '2026-12-21T00:00:01.000Z',
      from: 'PLANNING',
      to: 'RUNNING'
    })

    const recovered = store.recoverInterrupted()
    expect(recovered).toHaveLength(1)
    expect(recovered[0]?.state).toBe('PAUSED')
    expect(store.get(interrupted.id)?.state).toBe('PAUSED')
    expect(store.events(interrupted.id).at(-1)).toMatchObject({ type: 'state.changed', to: 'PAUSED' })
    // A completed task is never touched by recovery.
    store.create({ ...interrupted, id: 'task-done', state: 'COMPLETED' })
    const restarted = new AgentTaskStore({ baseDir: dir })
    expect(restarted.recoverInterrupted()).toEqual([])
    expect(restarted.events(interrupted.id)).toHaveLength(2)
    expect(restarted.get('task-done')?.state).toBe('COMPLETED')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('resumes a persisted PAUSED task with the same task id and preserves events', async () => {
    const fixture = createPersistedRuntime({ steps: ['resume-step'] })
    fixtures.push(fixture)
    const paused = fixture.store.create({
      id: 'resume-task',
      goal: 'resume me',
      state: 'PAUSED',
      attempt: 1,
      maxAttempts: 3,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
      lastError: 'interrupted by process restart; explicit resume required'
    })
    const resumed = await fixture.runtime.run(paused.goal, paused)
    expect(resumed.succeeded).toBe(true)
    expect(resumed.task.id).toBe('resume-task')
    expect(resumed.task.state).toBe('COMPLETED')
    const persisted = fixture.store.get('resume-task')
    expect(persisted?.state).toBe('COMPLETED')
    expect(fixture.store.events('resume-task').length).toBeGreaterThan(0)
  })
})

describe('local tool-backed runtime integration', () => {
  it('executes registered Core tools through the AgentRuntime planner/executor', async () => {
    registerCoreTool({ name: 'echo_sum', description: 'sum', readOnly: true }, (input) => {
      const value = input as { a?: number; b?: number }
      return { sum: (value.a ?? 0) + (value.b ?? 0) }
    })
    expect(listRuntimeTools().tools).toContain('echo_sum')

    const runtime = new AgentRuntime({
      planner: createExplicitStepPlanner([{ title: 'compute sum', toolName: 'echo_sum' }]),
      executor: createCoreToolExecutor({ stepInputs: { echo_sum: { a: 2, b: 3 } } })
    })
    const result = await runtime.run('add numbers')
    expect(result.succeeded).toBe(true)
    expect(result.task.plan?.steps[0]?.status).toBe('completed')
    expect(
      getCoreToolDispatcher()
        .list()
        .map((tool) => tool.name)
    ).toContain('echo_sum')
  })

  it('fails the agent task when the named tool is not registered and reports the error', async () => {
    const runtime = new AgentRuntime({
      planner: createExplicitStepPlanner([{ title: 'missing', toolName: 'no_such_tool' }]),
      executor: createCoreToolExecutor(),
      maxAttempts: 1
    })
    const result = await runtime.run('use missing tool')
    expect(result.succeeded).toBe(false)
    expect(result.task.state).toBe('FAILED')
    expect(result.task.lastError).toMatch(/not registered/i)
  })
})

describe('AgentTaskStore polling and crash recovery', () => {
  it('reads only the changed snapshot on the next poll of a 200-task history', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-store-bulk-'))
    try {
      const store = new AgentTaskStore({ baseDir: dir })
      const task = createAgentTask({ id: 'bulk', goal: 'history' })
      const plan = {
        id: 'plan',
        goal: task.goal,
        createdAt: task.createdAt,
        steps: Array.from({ length: 20 }, (_, i) => ({
          id: String(i),
          title: 'step ' + i,
          status: 'completed' as const
        }))
      }
      for (let i = 0; i < 200; i++)
        store.create({ ...task, id: 'task-' + i, state: 'COMPLETED', result: 'x'.repeat(4096), plan })
      const reads = vi.spyOn(fs, 'readFileSync')
      try {
        const records = store.list()
        const snapshots = () => reads.mock.calls.filter(([file]) => path.basename(String(file)) === 'task.json')
        expect(snapshots()).toHaveLength(200)
        new AgentTaskStore({ baseDir: dir }).save({ ...records[0], goal: 'updated' })
        // Only the polling reads are counted; the external save above also validates the previous snapshot.
        reads.mockClear()
        const refreshed = store.list()
        expect(refreshed).toHaveLength(200)
        expect(refreshed.filter((record) => record.goal === 'updated')).toHaveLength(1)
        expect(snapshots()).toHaveLength(1)
      } finally {
        reads.mockRestore()
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 15000)

  it('polls unchanged snapshots without re-reading and invalidates modified, linked or removed files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-store-poll-'))
    try {
      const store = new AgentTaskStore({ baseDir: dir })
      const task = { ...createAgentTask({ id: 'tracked', goal: 'first' }), providerId: 'configured' }
      store.create(task)
      const file = path.join(dir, task.id, 'task.json')
      const [first] = store.list()
      expect(first).toMatchObject({ providerId: 'configured' })
      Object.assign(first, { goal: 'caller mutation' })
      const reads = vi.spyOn(fs, 'readFileSync')
      try {
        expect(store.list()[0]?.goal).toBe('first')
        expect(reads.mock.calls.filter(([name]) => name === file)).toHaveLength(0)
      } finally {
        reads.mockRestore()
      }
      const external = new AgentTaskStore({ baseDir: dir })
      external.save({ ...task, goal: 'other' })
      expect(store.list()[0]?.goal).toBe('other')
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('other', 'third'))
      expect(store.list()[0]?.goal).toBe('third')
      const alias = path.join(dir, 'alias')
      for (const name of ['task.json', 'events.jsonl']) {
        fs.linkSync(path.join(dir, task.id, name), alias)
        expect(store.list()).toEqual([])
        fs.unlinkSync(alias)
        expect(store.list()[0]?.goal).toBe('third')
      }
      fs.writeFileSync(file, '{')
      expect(store.list()).toEqual([])
      external.save(task)
      expect(store.list()[0]?.goal).toBe('first')
      fs.unlinkSync(file)
      expect(store.list()).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('recovers remaining tasks after one snapshot cannot be written', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-store-locked-'))
    try {
      const onRecoveryError = vi.fn()
      const store = new AgentTaskStore({ baseDir: dir, onRecoveryError })
      store.create(createAgentTask({ id: 'first', goal: 'locked', createdAt: '2025' }))
      store.create(createAgentTask({ id: 'next', goal: 'available', createdAt: '2026' }))
      const save = vi.spyOn(store, 'save').mockImplementationOnce(() => {
        throw new Error('access denied')
      })
      expect(store.recoverInterrupted().map((task) => task.id)).toEqual(['next'])
      expect(onRecoveryError).toHaveBeenCalledWith('first')
      expect(store.get('first')?.state).toBe('PENDING')
      save.mockRestore()
      expect(store.recoverInterrupted().map((task) => task.id)).toEqual(['first'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects directory junctions, hard-linked event logs and Windows device names', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-store-links-'))
    try {
      const baseDir = path.join(dir, 'tasks')
      const outside = path.join(dir, 'outside')
      fs.mkdirSync(outside)
      const store = new AgentTaskStore({ baseDir })
      const task = createAgentTask({ id: 'redirect', goal: 'never redirect' })
      fs.symlinkSync(outside, path.join(baseDir, task.id), 'junction')
      expect(() => store.save(task)).toThrow()
      expect(fs.readdirSync(outside)).toEqual([])
      for (const id of ['NUL', 'com1.txt', 'trailing.']) expect(() => store.create({ ...task, id })).toThrow()
      store.create({ ...task, id: 'linked' })
      const external = path.join(outside, 'external')
      fs.linkSync(path.join(baseDir, 'linked', 'events.jsonl'), external)
      expect(() => store.appendEvent('linked', { type: 'plan.updated', at: task.createdAt })).toThrow()
      store.create({ ...task, id: 'healthy' })
      expect(store.recoverInterrupted().map((record) => record.id)).toEqual(['healthy'])
      expect(store.get('linked')).toBeUndefined()
      expect(fs.readFileSync(external, 'utf8')).toBe('')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('isolates a malformed task instead of breaking the entire history', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-store-history-'))
    try {
      const store = new AgentTaskStore({ baseDir: dir })
      store.create(createAgentTask({ id: 'healthy', goal: 'retained' }))
      const broken = store.create(createAgentTask({ id: 'bad', goal: 'broken' }))
      fs.writeFileSync(path.join(dir, 'bad', 'task.json'), JSON.stringify({ ...broken, plan: { steps: null } }))
      expect(store.list().map((t) => t.id)).toEqual(['healthy'])
      expect(store.recoverInterrupted().map((t) => t.id)).toEqual(['healthy'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('ignores a partial trailing JSON line left by a crash', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-agent-crash-'))
    try {
      const store = new AgentTaskStore({ baseDir: dir })
      store.create({
        id: 'crashed-task',
        goal: 'crash tail',
        state: 'RUNNING',
        attempt: 0,
        maxAttempts: 2,
        createdAt: '2026-12-21T00:00:00.000Z',
        updatedAt: '2026-12-21T00:00:00.000Z'
      })
      store.appendEvent('crashed-task', {
        type: 'state.changed',
        at: '2026-12-21T00:00:01.000Z',
        from: 'PLANNING',
        to: 'RUNNING'
      })

      // Simulate a torn trailing record.
      const eventsFile = path.join(dir, 'crashed-task', 'events.jsonl')
      fs.appendFileSync(eventsFile, '{"type":"state.changed","at":"2026-12-21T00:00:02.000Z"', 'utf8')

      const events = store.events('crashed-task')
      expect(events).toHaveLength(1)
      expect(events[0]?.to).toBe('RUNNING')
      const recovered = store.recoverInterrupted()
      expect(recovered.map((task) => task.id)).toContain('crashed-task')
      expect(store.get('crashed-task')?.state).toBe('PAUSED')
      expect(store.events('crashed-task').map((event) => event.to)).toEqual(['RUNNING', 'PAUSED'])
      const event = { type: 'plan.updated' as const, at: '2026-12-21T00:00:03.000Z', message: '测试' }
      fs.appendFileSync(eventsFile, JSON.stringify(event))
      store.appendEvent('crashed-task', { ...event, message: 'after restart' })
      expect(store.events('crashed-task').slice(-2)).toEqual([event, { ...event, message: 'after restart' }])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
