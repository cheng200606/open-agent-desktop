import { render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import TaskWorkspace from '../TaskWorkspace'

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  applyEvents: vi.fn(),
  reset: vi.fn(),
  task: {
    id: 'task-running',
    sessionId: 'session-1',
    state: 'running',
    lastSeq: 0,
    runtime: 'hermes',
    model: 'test-model',
    updatedAt: '2026-12-21T00:00:00.000Z',
    inputHashes: []
  }
}))

vi.mock('@renderer/ipc', () => ({ ipcApi: { request: mocks.request } }))
vi.mock('../useTaskWorkbench', () => ({
  useTaskWorkbench: () => ({
    task: mocks.task,
    reset: mocks.reset,
    applyEvents: mocks.applyEvents
  })
}))
vi.mock('../TaskWorkbenchPanel', () => ({
  TaskWorkbenchPanel: () => <div data-testid="task-panel" />
}))
vi.mock('../TaskWorkbenchHermesSettings', () => ({
  TaskWorkbenchHermesSettings: () => null
}))

describe('TaskWorkspace polling', () => {
  beforeEach(() => {
    mocks.request.mockReset()
    mocks.applyEvents.mockReset()
    mocks.reset.mockReset()
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'task_workbench.info') {
        return { featureFlagEnabled: true, mode: 'replay', reason: 'test replay' }
      }
      if (route === 'task_workbench.list') return []
      if (route === 'task_workbench.get') {
        return {
          task: mocks.task,
          targetRoot: 'D:\\workspace',
          // A duplicate/no-op batch does not change the mocked controller state.
          events: [{ seq: mocks.task.lastSeq, type: 'status', summary: 'duplicate' }]
        }
      }
      throw new Error(`Unexpected IPC route: ${route}`)
    })
  })

  it('continues polling after an event batch that does not change controller state', async () => {
    render(<TaskWorkspace sessionId="session-1" />)

    await waitFor(() => expect(mocks.applyEvents).toHaveBeenCalledTimes(1), { timeout: 2_000 })
    await waitFor(
      () => {
        const reads = mocks.request.mock.calls.filter(([route]) => route === 'task_workbench.get')
        expect(reads.length).toBeGreaterThanOrEqual(2)
      },
      { timeout: 2_000 }
    )
    expect(mocks.applyEvents).toHaveBeenCalledTimes(2)
  })
})
