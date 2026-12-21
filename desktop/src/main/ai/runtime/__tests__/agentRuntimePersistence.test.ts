import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { getCoreToolDispatcher, registerCoreTool, resetCoreBridgeForTest } from '@main/ai/core'
import { AgentTaskStore } from '@shared/ai/runtime/agentTaskStore'

import { AgentRuntime } from '../agentRuntime'
import { createExplicitStepPlanner, createCoreToolExecutor, listRuntimeTools } from '../localToolRuntime'
import { createPersistedRuntime, type RunningFixture } from './helpers/runtimeFixture'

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
    expect(store.recoverInterrupted().map((task) => task.id)).toEqual(['task-interrupted'])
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
    registerCoreTool({ name: 'echo_sum', description: 'sum' }, (input) => {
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

describe('AgentTaskStore crash tail tolerance', () => {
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
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
