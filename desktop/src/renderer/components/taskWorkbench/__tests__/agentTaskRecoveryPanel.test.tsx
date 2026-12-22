import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AgentTaskRecoveryPanel } from '../AgentTaskRecoveryPanel'

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  providers: vi.fn(),
  models: vi.fn()
}))

vi.mock('@renderer/ipc', () => ({ ipcApi: { request: mocks.request } }))
vi.mock('@renderer/hooks/useProvider', () => ({ useProviders: mocks.providers }))
vi.mock('@renderer/hooks/useModel', () => ({ useModels: mocks.models }))

const configured = { providerId: 'saved', model: 'saved::text' }
const textModel = {
  id: configured.model,
  providerId: configured.providerId,
  name: 'Text',
  apiModelId: 'remote-id',
  isEnabled: true,
  capabilities: []
}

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
    mocks.providers.mockReturnValue({
      providers: [
        { id: 'saved', name: 'Saved', isEnabled: true },
        { id: 'cli', name: 'CLI', isEnabled: true, authMethods: ['external-cli'] }
      ]
    })
    mocks.models.mockReturnValue({
      models: [
        textModel,
        { ...textModel, id: 'saved::img', outputModalities: ['image'] },
        { ...textModel, id: 'saved::off', isEnabled: false },
        { ...textModel, id: 'cli::text', providerId: 'cli' },
        { ...textModel, id: 'gone::text', providerId: 'gone' }
      ]
    })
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
    expect(screen.getByTestId('agent-task-count').textContent).toMatch(/(恢复|resume).*1|1.*(恢复|resume)/i)

    const resumeButtons = screen.getAllByTestId('agent-task-resume')
    expect(resumeButtons).toHaveLength(1)

    fireEvent.click(resumeButtons[0])
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.resume', { background: true, taskId: 'task-paused-1' })
    )
    await waitFor(() => expect(screen.getByTestId('agent-task-details')).toHaveAttribute('data-state', 'COMPLETED'))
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
    expect(screen.getByTestId('agent-task-count').textContent).toMatch(/0/)

    fireEvent.click(screen.getByTestId('agent-task-new'))
    fireEvent.change(screen.getByTestId('agent-task-goal'), { target: { value: '新建一个任务' } })
    fireEvent.click(screen.getByTestId('agent-task-submit'))
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.start', {
        background: true,
        goal: '新建一个任务',
        backend: 'local'
      })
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
    await waitFor(() => expect(screen.getByTestId('agent-eval-summary').textContent).toContain('3/4'))
    expect(screen.getByTestId('agent-eval-metrics').textContent).toContain('90%')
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
        background: true,
        goal: '模型任务',
        backend: 'model',
        gatewayUrl: 'http://127.0.0.1:8787/v1',
        model: 'test-model',
        apiKey: 'test-key'
      })
    )
  })

  it('starts a read-only subagent task with parsed subagent items', async () => {
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return []
      if (route === 'agent_task.start') return { task: { ...pausedTask, state: 'COMPLETED' }, events: [] }
      throw new Error(`Unexpected route: ${route}`)
    })
    render(<AgentTaskRecoveryPanel />)
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('agent_task.list'))
    fireEvent.click(screen.getByTestId('agent-task-new'))
    fireEvent.change(screen.getByTestId('agent-task-goal'), { target: { value: '并行分析两个文件' } })
    fireEvent.change(screen.getByTestId('agent-task-backend'), { target: { value: 'subagent' } })
    fireEvent.change(screen.getByTestId('agent-task-subagent-items'), {
      target: { value: '分析 A | 读取 a.md 并总结\n读取 b.md 并总结' }
    })
    fireEvent.click(screen.getByTestId('agent-task-submit'))
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.start', {
        background: true,
        goal: '并行分析两个文件',
        backend: 'subagent',
        subagentItems: [
          { id: 'subagent-1', title: '分析 A', goal: '读取 a.md 并总结' },
          { id: 'subagent-2', title: '读取 b.md 并总结', goal: '读取 b.md 并总结' }
        ]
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

  it('polls a newly started task through cancellation until terminal state without manual refresh', async () => {
    let active = false
    let aborted = false
    let readsAfterAbort = 0
    const running = { ...pausedTask, state: 'PENDING', running: true }
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.start') {
        active = true
        return { task: running, events: [], running: true }
      }
      const task = readsAfterAbort > 0 ? { ...running, state: 'CANCELLED', running: false } : running
      if (route === 'agent_task.list') return active ? [task] : []
      if (route === 'agent_task.cancel') {
        aborted = true
        return { task: running, events: [], running: true }
      }
      if (route === 'agent_task.get') {
        if (aborted) readsAfterAbort++
        return { task, events: [], running: task.running }
      }
      throw new Error(route)
    })
    render(<AgentTaskRecoveryPanel />)
    fireEvent.click(screen.getByTestId('agent-task-new'))
    fireEvent.change(screen.getByTestId('agent-task-goal'), { target: { value: 'cancel this' } })
    fireEvent.click(screen.getByTestId('agent-task-submit'))
    fireEvent.click(await screen.findByTestId('agent-task-cancel'))
    await waitFor(() => expect(screen.getByTestId('agent-task-details')).toHaveAttribute('data-state', 'CANCELLED'), {
      timeout: 2500
    })
    expect(readsAfterAbort).toBeGreaterThanOrEqual(2)
    expect(screen.queryByTestId('agent-task-resume')).toBeNull()
  })

  it('requires individual confirmation for uncertain steps and never confirms completed ones', async () => {
    const paused = {
      ...pausedTask,
      backend: 'local',
      plan: {
        steps: [
          { id: 'one', title: 'done', status: 'completed' },
          { id: 'two', title: 'check output', status: 'running' },
          { id: 'three', title: 'verify', status: 'failed' }
        ]
      }
    }
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return [paused]
      if (route === 'agent_task.get') return { task: paused, events: [] }
      if (route === 'agent_task.resume') return { task: doneTask, events: [] }
      throw new Error(route)
    })
    render(<AgentTaskRecoveryPanel />)
    fireEvent.click(await screen.findByTestId('agent-task-resume'))
    const confirm = await screen.findByTestId('agent-task-confirm-resume')
    expect(screen.queryByTestId('agent-task-confirm-step-one')).toBeNull()
    fireEvent.click(screen.getByTestId('agent-task-confirm-step-three'))
    expect(confirm).toBeDisabled()
    expect(mocks.request.mock.calls.some(([route]) => route === 'agent_task.resume')).toBe(false)
    fireEvent.click(screen.getByTestId('agent-task-confirm-step-two'))
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.resume', {
        background: true,
        taskId: paused.id,
        confirmStepIds: ['two', 'three']
      })
    )
  })

  it('passes only the saved model identity even after switching away from a manual gateway', async () => {
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return []
      if (route === 'agent_task.start') return { task: doneTask, events: [] }
      throw new Error(route)
    })
    render(<AgentTaskRecoveryPanel />)
    fireEvent.click(screen.getByTestId('agent-task-new'))
    fireEvent.change(screen.getByTestId('agent-task-goal'), { target: { value: 'test' } })
    fireEvent.change(screen.getByTestId('agent-task-backend'), { target: { value: 'model' } })
    fireEvent.change(screen.getByTestId('agent-task-apikey'), { target: { value: 'manual-key' } })
    const select = screen.getByTestId('agent-task-configured-model')
    expect(select.querySelectorAll('option')).toHaveLength(2)
    fireEvent.change(select, { target: { value: configured.model } })
    expect(screen.queryByTestId('agent-task-apikey')).toBeNull()
    expect(mocks.request).not.toHaveBeenCalledWith('agent_task.start', expect.anything())
    fireEvent.click(screen.getByTestId('agent-task-submit'))
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.start', {
        background: true,
        goal: 'test',
        backend: 'model',
        ...configured
      })
    )
    fireEvent.click(screen.getByTestId('agent-task-new'))
    expect(screen.getByTestId('agent-task-backend')).toHaveValue('local')
  })

  it('requires the original configured model to be enabled and confirmed for resume', async () => {
    const task = { ...pausedTask, backend: 'model', ...configured }
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return [task]
      if (route === 'agent_task.get') return { task, events: [] }
      if (route === 'agent_task.resume') return { task: doneTask, events: [] }
      throw new Error(route)
    })
    mocks.models.mockReturnValue({ models: [] })
    const { rerender } = render(<AgentTaskRecoveryPanel />)
    fireEvent.click(await screen.findByTestId('agent-task-resume'))
    const confirm = await screen.findByTestId('agent-task-confirm-resume')
    expect(confirm).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(configured.model)
    expect(screen.queryByTestId('agent-task-apikey')).toBeNull()
    mocks.models.mockReturnValue({ models: [textModel] })
    rerender(<AgentTaskRecoveryPanel />)
    expect(screen.getByTestId('agent-task-configured-model')).toBeDisabled()
    expect(confirm).toBeEnabled()
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.resume', {
        taskId: task.id,
        background: true,
        ...configured
      })
    )
  })

  it('requires fresh credentials for a model resume and does not carry a key across gateways', async () => {
    const task = { ...pausedTask, backend: 'model', model: 'original-model' }
    mocks.request.mockImplementation(async (route: string) => {
      if (route === 'agent_task.list') return [task]
      if (route === 'agent_task.get') return { task, events: [] }
      if (route === 'agent_task.resume') return { task: doneTask, events: [] }
      throw new Error(route)
    })
    render(<AgentTaskRecoveryPanel />)
    fireEvent.click(await screen.findByTestId('agent-task-resume'))
    const confirm = await screen.findByTestId('agent-task-confirm-resume')
    expect(confirm).toBeDisabled()
    expect(screen.getByTestId('agent-task-model')).toBeDisabled()
    expect(screen.queryByTestId('agent-task-configured-model')).toBeNull()
    const apiKey = screen.getByTestId('agent-task-apikey')
    fireEvent.change(apiKey, { target: { value: 'stale' } })
    fireEvent.change(screen.getByTestId('agent-task-gateway'), { target: { value: 'https://example.invalid/v1' } })
    expect(apiKey).toHaveValue('')
    fireEvent.change(apiKey, { target: { value: 'replacement' } })
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith('agent_task.resume', {
        taskId: task.id,
        background: true,
        model: 'original-model',
        gatewayUrl: 'https://example.invalid/v1',
        apiKey: 'replacement'
      })
    )
  })
})
