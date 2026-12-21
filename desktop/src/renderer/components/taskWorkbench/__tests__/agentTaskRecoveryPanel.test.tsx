import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentTaskRecoveryPanel } from '../AgentTaskRecoveryPanel'

const mocks = vi.hoisted(() => ({
  request: vi.fn()
}))

vi.mock('@renderer/ipc', () => ({ ipcApi: { request: mocks.request } }))

const pausedTask = {
  id: 'task-paused-1',
  goal: '恢复并总结周报',
  state: 'PAUSED' as const,
  attempt: 1,
  maxAttempts: 3,
  updatedAt: '2026-12-21T00:00:00.000Z',
  lastError: 'interrupted by process restart; explicit resume required',
  stepCount: 2,
  completedStepCount: 1
}

const doneTask = {
  ...pausedTask,
  id: 'task-done-1',
  goal: '已完成任务',
  state: 'COMPLETED' as const
}

describe('AgentTaskRecoveryPanel', () => {
  beforeEach(() => {
    mocks.request.mockReset()
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return [pausedTask, doneTask]
      if (route === 'agent_task.resume') {
        return {
          task: { ...pausedTask, state: 'COMPLETED', lastError: undefined },
          events: [{ type: 'state.changed', at: '2026-12-21T00:00:01.000Z', from: 'PAUSED', to: 'COMPLETED' }]
        }
      }
      if (route === 'agent_task.get') {
        return { task: pausedTask, events: [] }
      }
      throw new Error(`Unexpected route: ${route}`)
    })
  })

  it('lists tasks, exposes resume only for resumable states and resumes through IPC', async () => {
    render(<AgentTaskRecoveryPanel />)

    await waitFor(() => expect(screen.getAllByTestId('agent-task-row')).toHaveLength(2))
    expect(screen.getByTestId('agent-task-count').textContent).toContain('1 项可恢复')

    const resumeButtons = screen.getAllByTestId('agent-task-resume')
    expect(resumeButtons).toHaveLength(1)

    fireEvent.click(resumeButtons[0])
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('agent_task.resume', { taskId: 'task-paused-1' }))
    await waitFor(() => expect(screen.getByText('COMPLETED')).toBeTruthy())
  })

  it('offers a new-task composer when there are no generic agent tasks', async () => {
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return []
      if (route === 'agent_task.start') {
        return { task: { ...pausedTask, state: 'COMPLETED' }, events: [] }
      }
      throw new Error(`Unexpected route: ${route}`)
    })
    render(<AgentTaskRecoveryPanel />)
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('agent_task.list'))
    expect(screen.getByTestId('agent-task-count').textContent).toContain('0 项任务')

    fireEvent.click(screen.getByTestId('agent-task-new'))
    fireEvent.change(screen.getByTestId('agent-task-goal'), { target: { value: '新建一个任务' } })
    fireEvent.click(screen.getByTestId('agent-task-submit'))
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.start', { goal: '新建一个任务', backend: 'local' })
    )
  })

  it('runs the evaluator and displays the 8-metric report', async () => {
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return []
      if (route === 'agent_task.evaluate') {
        return {
          total: 4,
          passed: 3,
          failed: 1,
          metrics: {
            taskSuccessRate: 0.75,
            averageAttempts: 1.25,
            recoveryRate: 1,
            latencyMs: 20,
            toolAccuracy: 0.9,
            planningQuality: 0.8,
            memoryAccuracy: 0.7,
            executionCost: 5,
            safetyViolations: 0
          },
          cases: []
        }
      }
      throw new Error(`Unexpected route: ${route}`)
    })
    render(<AgentTaskRecoveryPanel />)
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('agent_task.list'))
    fireEvent.click(screen.getByTestId('agent-task-evaluate'))
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('agent_task.evaluate'))
    await waitFor(() => expect(screen.getByTestId('agent-eval-summary').textContent).toContain('3/4 通过'))
    expect(screen.getByTestId('agent-eval-metrics').textContent).toContain('工具准确率 90%')
  })

  it('can start a task with the model gateway backend', async () => {
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return []
      if (route === 'agent_task.start') return { task: { ...pausedTask, state: 'COMPLETED' }, events: [] }
      throw new Error(`Unexpected route: ${route}`)
    })
    render(<AgentTaskRecoveryPanel />)
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('agent_task.list'))
    fireEvent.click(screen.getByTestId('agent-task-new'))
    fireEvent.change(screen.getByTestId('agent-task-goal'), { target: { value: '模型任务' } })
    fireEvent.change(screen.getByTestId('agent-task-backend'), { target: { value: 'model' } })
    fireEvent.change(screen.getByTestId('agent-task-model'), { target: { value: 'test-model' } })
    fireEvent.change(screen.getByTestId('agent-task-apikey'), { target: { value: 'test-key' } })
    fireEvent.click(screen.getByTestId('agent-task-submit'))
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.start', {
        goal: '模型任务',
        backend: 'model',
        gatewayUrl: 'http://127.0.0.1:8787/v1',
        model: 'test-model',
        apiKey: 'test-key'
      })
    )
  })

  it('shows a stop button for a running task and calls cancel IPC', async () => {
    const runningTask = { ...pausedTask, state: 'RUNNING' as const }
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return [runningTask]
      if (route === 'agent_task.cancel') return { task: { ...runningTask, state: 'CANCELLED' }, events: [] }
      if (route === 'agent_task.get') return { task: runningTask, events: [] }
      throw new Error(`Unexpected route: ${route}`)
    })
    render(<AgentTaskRecoveryPanel />)
    await waitFor(() => expect(screen.getByTestId('agent-task-cancel')).toBeTruthy())
    expect(screen.queryByTestId('agent-task-resume')).toBeNull()
    fireEvent.click(screen.getByTestId('agent-task-cancel'))
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('agent_task.cancel', { taskId: 'task-paused-1' }))
  })
})
