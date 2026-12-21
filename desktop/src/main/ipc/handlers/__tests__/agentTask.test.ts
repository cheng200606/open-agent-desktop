import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { resetCoreBridgeForTest } from '@main/ai/core'
import { DesktopAgentTaskService, resetAgentTaskServiceForTest } from '@main/ai/runtime/agentTaskService'
import { AgentTaskStore } from '@shared/ai/runtime/agentTaskStore'

import { agentTaskHandlers } from '../agentTask'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-agent-ipc-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  resetAgentTaskServiceForTest()
  resetCoreBridgeForTest()
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('DesktopAgentTaskService recovery', () => {
  it('recovers interrupted tasks to PAUSED, lists them and resumes with the same id', async () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create({
      id: 'task-ipc-1',
      goal: 'recover me',
      state: 'RUNNING',
      attempt: 1,
      maxAttempts: 3,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z'
    })
    const service = new DesktopAgentTaskService({ baseDir: dir })

    const listed = service.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: 'task-ipc-1', state: 'PAUSED', attempt: 1 })

    const resumed = await service.resume('task-ipc-1')
    expect(resumed.id).toBe('task-ipc-1')
    expect(resumed.state).toBe('COMPLETED')
    expect(service.get('task-ipc-1').task?.state).toBe('COMPLETED')
    expect(service.get('task-ipc-1').events.some((event) => event.type === 'state.changed')).toBe(true)
  })

  it('resumes through an injected Hermes-compatible bridge when useHermes is set', async () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create({
      id: 'task-hermes',
      goal: 'hermes resume',
      state: 'PAUSED',
      attempt: 0,
      maxAttempts: 2,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z'
    })
    const turns: string[] = []
    const bridge = {
      async acquireSession() {
        return { key: 'k1', runtime: 'hermes', model: 'm', workspaceId: 'w', projectId: 'p', session: {}, alive: true }
      },
      async runTurn(_lease: unknown, prompt: string) {
        turns.push(prompt)
        return { ok: true, sessionId: 's1', draft: 'done' }
      }
    }
    const service = new DesktopAgentTaskService({ baseDir: dir })
    const resumed = await service.resume(
      'task-hermes',
      {},
      {
        useHermes: true,
        hermes: {
          bridge: bridge as never,
          model: 'm',
          cwd: dir,
          projectId: 'agent-task:task-hermes'
        }
      }
    )
    expect(resumed.state).toBe('COMPLETED')
    expect(turns).toHaveLength(1)
    expect(turns[0]).toContain('hermes resume')
  })

  it('rejects resuming terminal tasks and unknown task ids', async () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create({
      id: 'task-done',
      goal: 'done',
      state: 'COMPLETED',
      attempt: 0,
      maxAttempts: 2,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z'
    })
    const service = new DesktopAgentTaskService({ baseDir: dir })
    await expect(service.resume('task-done')).rejects.toThrow(/terminal/i)
    await expect(service.resume('missing-task')).rejects.toThrow(/not found/i)
  })

  it('resumes through an injected planner/executor override', async () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create({
      id: 'task-custom',
      goal: 'custom plan',
      state: 'PAUSED',
      attempt: 0,
      maxAttempts: 2,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z'
    })
    const service = new DesktopAgentTaskService({ baseDir: dir })
    const steps: string[] = []
    const resumed = await service.resume('task-custom', {
      planner: () => ({
        id: 'plan-custom',
        goal: 'custom plan',
        createdAt: '2026-12-21T00:00:00.000Z',
        steps: [{ id: 's1', title: 'custom step', status: 'pending' }]
      }),
      executor: async ({ step }) => {
        steps.push(step.id)
        return { ok: true }
      }
    })
    expect(resumed.state).toBe('COMPLETED')
    expect(steps).toEqual(['s1'])
  })
})

describe('DesktopAgentTaskService.start', () => {
  it('creates and runs a local task with explicit steps', async () => {
    const dir = tempDir()
    const service = new DesktopAgentTaskService({ baseDir: dir })
    const task = await service.start({ goal: 'local start', backend: 'local', steps: ['first', 'second'] })
    expect(task.state).toBe('COMPLETED')
    expect(task.plan?.steps.map((step) => step.status)).toEqual(['completed', 'completed'])
    expect(service.get(task.id).task?.state).toBe('COMPLETED')
    expect(service.list().map((item) => item.id)).toContain(task.id)
  })

  it('runs a model-backend task against a fake OpenAI-compatible fetch', async () => {
    const dir = tempDir()
    const service = new DesktopAgentTaskService({ baseDir: dir })
    const originalFetch = globalThis.fetch
    const responses = [
      JSON.stringify({ choices: [{ message: { content: '{"steps":[{"title":"reason"},{"title":"conclude"}]}' } }] }),
      JSON.stringify({ choices: [{ message: { content: 'reasoning result' } }] }),
      JSON.stringify({ choices: [{ message: { content: 'final conclusion' } }] })
    ]
    let index = 0
    globalThis.fetch = async () =>
      new Response(responses[Math.min(index++, responses.length - 1)], { status: 200 })
    try {
      const task = await service.start({
        goal: 'model start',
        backend: 'model',
        gatewayUrl: 'http://127.0.0.1:8787/v1',
        model: 'fake-model'
      })
      expect(task.state).toBe('COMPLETED')
      expect(task.plan?.steps.map((step) => step.title)).toEqual(['reason', 'conclude'])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('rejects a model task without gateway/model configuration', async () => {
    const service = new DesktopAgentTaskService({ baseDir: tempDir() })
    await expect(service.start({ goal: 'bad', backend: 'model' })).rejects.toThrow(/gatewayUrl and model/i)
  })
})

describe('agentTaskHandlers', () => {
  it('exposes list/get/resume over IPC with the shared service', async () => {
    // The handler uses the cached default service rooted at app.userdata; only verify
    // the route wiring returns an array and a null-get for an unknown id without throwing.
    const list = await agentTaskHandlers['agent_task.list'](undefined, { senderId: null })
    expect(Array.isArray(list)).toBe(true)
    const view = await agentTaskHandlers['agent_task.get']({ taskId: 'definitely-missing-id' }, { senderId: null })
    expect(view.task).toBeNull()
    expect(view.events).toEqual([])
  })
})

describe('AgentTaskService cancellation and locking', () => {
  it('cancels a running task via signal and transitions it to CANCELLED', async () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create({
      id: 'task-cancel-me',
      goal: 'long running',
      state: 'PAUSED',
      attempt: 0,
      maxAttempts: 2,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z'
    })
    const service = new DesktopAgentTaskService({ baseDir: dir })
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = service.resume('task-cancel-me', {
      executor: async () => {
        await gate
        return { ok: true }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(service.isRunning('task-cancel-me')).toBe(true)
    service.cancel('task-cancel-me')
    release?.()
    const task = await first
    expect(task.state).toBe('CANCELLED')
    expect(service.isRunning('task-cancel-me')).toBe(false)
  })

  it('rejects a concurrent resume of the same task', async () => {
    const dir = tempDir()
    const store = new AgentTaskStore({ baseDir: dir })
    store.create({
      id: 'task-concurrent',
      goal: 'concurrent',
      state: 'PAUSED',
      attempt: 0,
      maxAttempts: 2,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z'
    })
    const service = new DesktopAgentTaskService({ baseDir: dir })
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = service.resume('task-concurrent', {
      executor: async () => {
        await gate
        return { ok: true }
      }
    })
    await expect(service.resume('task-concurrent')).rejects.toThrow(/already running/i)
    release?.()
    await first
  })
})
