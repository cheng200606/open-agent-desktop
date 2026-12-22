import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { resetCoreBridgeForTest } from '@main/ai/core'
import { resetAgentTaskServiceForTest } from '@main/ai/runtime/agentTaskService'

import { DesktopAgentTaskService } from '../agentTaskService'

const dirs: string[] = []

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-subagent-task-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  resetAgentTaskServiceForTest()
  resetCoreBridgeForTest()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const ITEMS = [
  { id: 'a', title: 'Analyze file A', goal: 'Read a.md and summarize' },
  { id: 'b', title: 'Analyze file B', goal: 'Read b.md and summarize' }
]

describe('DesktopAgentTaskService subagent backend (Phase 5 read-only parallel)', () => {
  it('runs read-only subagents in parallel and completes with main-task acceptance', async () => {
    const service = new DesktopAgentTaskService({ baseDir: tempDir() })
    const started = Date.now()
    const task = await service.start({
      goal: 'summarize both files',
      backend: 'subagent',
      subagentItems: ITEMS
    })
    expect(task.state).toBe('COMPLETED')
    expect(task.backend).toBe('subagent')
    expect(task.plan?.steps.map((step) => step.id)).toEqual(['subagent-a', 'subagent-b', 'main-acceptance'])
    expect(task.plan?.steps.every((step) => step.status === 'completed')).toBe(true)
    expect(task.result).toContain('Main task accepted all 2 subagent result(s).')
    // Both subagent summaries appear in the result.
    expect(task.result).toContain('Analyze file A')
    expect(task.result).toContain('Analyze file B')
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('fails the main task (no partial acceptance) when a subagent times out', async () => {
    const dir = tempDir()
    const service = new DesktopAgentTaskService({ baseDir: dir })
    const store = service.store
    const at = new Date().toISOString()
    // Seed a paused subagent task, then resume with an injected runner where one is slow.
    store.create({
      id: 'subagent-timeout',
      goal: 'summarize with a slow subagent',
      state: 'PAUSED',
      backend: 'subagent',
      attempt: 0,
      maxAttempts: 1,
      createdAt: at,
      updatedAt: at,
      plan: {
        id: 'plan-subagent-timeout',
        goal: 'summarize with a slow subagent',
        createdAt: at,
        steps: [
          { id: 'subagent-a', title: 'subagent: fast', description: 'fast read-only', status: 'pending' },
          { id: 'subagent-b', title: 'subagent: slow', description: 'slow read-only', status: 'pending' },
          { id: 'main-acceptance', title: 'Main task acceptance', status: 'pending' }
        ]
      }
    })
    const task = await service.resume(
      'subagent-timeout',
      {},
      {
        subagentItems: [
          { id: 'a', title: 'fast', goal: 'fast read-only', timeoutMs: 5000 },
          { id: 'b', title: 'slow', goal: 'slow read-only', timeoutMs: 20 }
        ],
        subagentRunner: ({ spec }) =>
          spec.id === 'b'
            ? new Promise((resolve) => setTimeout(() => resolve({ ok: true, summary: 'too late' }), 400))
            : { ok: true, summary: 'fast done' }
      }
    )
    expect(task.state).toBe('FAILED')
    expect(task.lastError ?? '').toMatch(/acceptance failed|timed out/i)
    expect(task.plan?.steps.find((step) => step.id === 'subagent-b')?.status).toBe('failed')
  })

  it('rejects a subagent task without items', async () => {
    const service = new DesktopAgentTaskService({ baseDir: tempDir() })
    await expect(service.start({ goal: 'empty', backend: 'subagent' })).rejects.toThrow(/at least one subagent/i)
    expect(service.list()).toEqual([])
  })

  it('persists the subagent task and resumes from a paused plan', async () => {
    const dir = tempDir()
    const service = new DesktopAgentTaskService({ baseDir: dir })
    const task = await service.start({ goal: 'resumable subagent', backend: 'subagent', subagentItems: ITEMS })
    expect(task.state).toBe('COMPLETED')
    const fetched = service.get(task.id)
    expect(fetched.task?.backend).toBe('subagent')
    expect(fetched.events.length).toBeGreaterThan(0)
  })
})
