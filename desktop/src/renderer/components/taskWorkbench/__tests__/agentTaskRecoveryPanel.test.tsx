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
    fireEvent.click(screen.getByTestId('agent-task-submit'))
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.start', { goal: '模型任务', backend: 'model' })
    )
  })
})
