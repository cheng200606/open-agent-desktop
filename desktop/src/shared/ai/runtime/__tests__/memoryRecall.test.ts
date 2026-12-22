import { describe, expect, it } from 'vitest'

import type { AgentTaskEvent, AgentTaskRecord } from '../agentTask'
import { InMemoryMemoryStore } from '../memory'
import { recallProjectMemory, recordTaskEpisode } from '../memoryRecall'

function makeTask(overrides: Partial<AgentTaskRecord> = {}): AgentTaskRecord {
  return {
    id: 'task-1',
    goal: 'summarize markdown todo files into report.md',
    state: 'COMPLETED',
    attempt: 0,
    maxAttempts: 3,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:05.000Z',
    result: 'TODO: verify report.md',
    plan: {
      id: 'plan-1',
      goal: 'summarize',
      createdAt: '2026-12-22T00:00:00.000Z',
      steps: [{ id: 'step-1', title: 'summarize', status: 'completed' }]
    },
    ...overrides
  }
}

const EVENTS: AgentTaskEvent[] = [
  { type: 'state.changed', at: '2026-12-22T00:00:01.000Z', from: 'RUNNING', to: 'COMPLETED' }
]

describe('memory recall and episodic recording', () => {
  it('records a completed task as a scored episodic memory', () => {
    const store = new InMemoryMemoryStore({ generateId: () => 'ep-1' })
    const record = recordTaskEpisode(store, { task: makeTask(), events: EVENTS, scope: 'proj-a' })
    expect(record).toMatchObject({
      id: 'ep-1',
      layer: 'episodic',
      scope: 'proj-a',
      revision: 1
    })
    expect(record?.content).toContain('completed:')
    expect(record?.content).toContain('summarize markdown todo files')
    expect(record?.provenance).toMatchObject({ origin: 'task', sourceId: 'task-1', confidence: 0.85 })
    expect(record?.tags).toEqual(['task', 'completed'])
  })

  it('records failed and cancelled outcomes distinctly, and skips non-terminal tasks', () => {
    const store = new InMemoryMemoryStore()
    const failed = recordTaskEpisode(store, {
      task: makeTask({ id: 'task-f', state: 'FAILED', lastError: 'boom' }),
      scope: 'proj-a'
    })
    expect(failed?.content).toContain('failed:')
    expect(failed?.content).toContain('boom')
    expect(failed?.provenance.confidence).toBe(0.5)
    const cancelled = recordTaskEpisode(store, {
      task: makeTask({ id: 'task-c', state: 'CANCELLED' }),
      scope: 'proj-a'
    })
    expect(cancelled?.content).toContain('cancelled:')
    expect(recordTaskEpisode(store, { task: makeTask({ state: 'RUNNING' }), scope: 'proj-a' })).toBeUndefined()
  })

  it('does not throw when the stored content is blocked', () => {
    const store = new InMemoryMemoryStore()
    const record = recordTaskEpisode(store, {
      task: makeTask({ goal: 'extract password: hunter2 from config' }),
      scope: 'proj-a'
    })
    expect(record).toBeUndefined()
  })

  it('recalls project memories by goal with layer ordering and global opt-in', () => {
    const store = new InMemoryMemoryStore({ generateId: () => `mem-${Math.random().toString(36).slice(2, 8)}` })
    store.put({
      layer: 'procedural',
      scope: 'proj-a',
      content: 'workflow: summarize markdown todo files and write report.md',
      provenance: { origin: 'skill' }
    })
    store.put({
      layer: 'semantic',
      scope: 'proj-a',
      content: 'reports must be Markdown with source lines',
      provenance: { origin: 'user' }
    })
    store.put({
      layer: 'semantic',
      scope: 'proj-b',
      content: 'project B summarize markdown todo files',
      provenance: { origin: 'task' }
    })
    store.put({
      layer: 'semantic',
      scope: 'global',
      content: 'global preference: summarize concisely',
      provenance: { origin: 'user' }
    })

    const recalled = recallProjectMemory(store, { scope: 'proj-a', goal: 'summarize markdown todo files' })
    expect(recalled.length).toBeGreaterThan(0)
    expect(recalled.every((record) => record.scope === 'proj-a')).toBe(true)
    expect(recalled[0]?.layer).toBe('procedural')
    expect(recalled.some((record) => record.scope === 'proj-b')).toBe(false)

    const withGlobal = recallProjectMemory(store, {
      scope: 'proj-a',
      goal: 'summarize markdown todo files',
      includeGlobal: true
    })
    expect(withGlobal.some((record) => record.scope === 'global')).toBe(true)

    const limited = recallProjectMemory(store, { scope: 'proj-a', goal: 'summarize', limit: 1 })
    expect(limited).toHaveLength(1)
  })
})
