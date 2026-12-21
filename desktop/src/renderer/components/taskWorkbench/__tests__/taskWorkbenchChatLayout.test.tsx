import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { makeTaskEvent, type TaskEvent, type TaskRecord, type TaskState } from '@shared/ai/taskWorkbench'
import { buildReplayEvents, replayInitialRecord } from '@shared/ai/taskWorkbenchReplay'

import { TASK_STAGES, deriveTaskStages, historyBucket, taskStageOfFailure, taskStageOfState } from '../copy'
import { TaskHistoryList, toTaskHistoryItem, type TaskHistoryItem } from '../TaskHistoryList'
import { TaskWorkbenchPanel } from '../TaskWorkbenchPanel'

function recordIn(state: TaskState, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return { ...replayInitialRecord({ scenario: 'happy' }), state, ...overrides }
}

function historyItems(): TaskHistoryItem[] {
  const today = new Date().toISOString()
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const older = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
  return [
    { ...toTaskHistoryItem(recordIn('succeeded'), '整理待办'), id: 'task-a', updatedAt: today },
    { ...toTaskHistoryItem(recordIn('rejected'), '写入被拒绝'), id: 'task-b', updatedAt: yesterday },
    { ...toTaskHistoryItem(recordIn('failed'), '校验失败'), id: 'task-c', updatedAt: older }
  ]
}

describe('deriveTaskStages — structured progress without invented data', () => {
  it('marks every stage done for a succeeded task', () => {
    const view = deriveTaskStages(recordIn('succeeded'), [])
    expect(view.currentId).toBe('done')
    expect(view.stages).toHaveLength(TASK_STAGES.length)
    expect(view.stages.every((entry) => entry.status === 'done')).toBe(true)
  })

  it('highlights the active stage and leaves later stages pending while running', () => {
    const events: TaskEvent[] = [
      makeTaskEvent('t', 1, 'state.changed', { from: 'queued', to: 'preparing' }),
      makeTaskEvent('t', 2, 'state.changed', { from: 'preparing', to: 'running' })
    ]
    const view = deriveTaskStages(recordIn('running'), events)
    expect(view.currentId).toBe('running')
    expect(view.stages.map((entry) => entry.status)).toEqual([
      'done',
      'done',
      'active',
      'pending',
      'pending',
      'pending',
      'pending'
    ])
  })

  it('keeps the last observed stage when a task was cancelled mid-flight', () => {
    const events: TaskEvent[] = [
      makeTaskEvent('t', 1, 'state.changed', { from: 'queued', to: 'preparing' }),
      makeTaskEvent('t', 2, 'state.changed', { from: 'preparing', to: 'running' }),
      makeTaskEvent('t', 3, 'state.changed', { from: 'running', to: 'validating' }),
      makeTaskEvent('t', 4, 'state.changed', { from: 'validating', to: 'cancelling', reason: 'user_stop' }),
      makeTaskEvent('t', 5, 'state.changed', { from: 'cancelling', to: 'cancelled' })
    ]
    const view = deriveTaskStages(recordIn('cancelled'), events)
    expect(view.currentId).toBe('validating')
    expect(view.stages.find((entry) => entry.stage.id === 'validating')?.status).toBe('skipped')
    expect(view.stages.find((entry) => entry.stage.id === 'committing')?.status).toBe('pending')
  })

  it('maps a failure code to the stage that stopped', () => {
    const view = deriveTaskStages(recordIn('failed', { error: { code: 'validation_failed', message: 'bad' } }), [])
    expect(view.currentId).toBe('validating')
    expect(view.stages.find((entry) => entry.stage.id === 'validating')?.status).toBe('failed')
    expect(taskStageOfFailure('write_failed')).toBe('committing')
    expect(taskStageOfFailure('approval_rejected')).toBe('approval')
    expect(taskStageOfFailure('gateway_offline')).toBe('preparing')
    expect(taskStageOfFailure('timeout')).toBe('running')
  })

  it('returns an idle rail when there is no task', () => {
    const view = deriveTaskStages(null, [])
    expect(view.currentId).toBeNull()
    expect(view.stages.every((entry) => entry.status === 'pending')).toBe(true)
  })

  it('maps states to stages and leaves cancelling / terminal failures unmapped', () => {
    expect(taskStageOfState('awaitingApproval')).toBe('approval')
    expect(taskStageOfState('committing')).toBe('committing')
    expect(taskStageOfState('cancelling')).toBeNull()
    expect(taskStageOfState('failed')).toBeNull()
  })
})

describe('historyBucket', () => {
  const now = Date.parse('2026-12-21T12:00:00.000Z')

  it('classifies recent timestamps into 今天 / 昨天 / 本周 / 更早', () => {
    expect(historyBucket('2026-12-21T02:00:00.000Z', now)).toBe('today')
    expect(historyBucket('2026-12-20T02:00:00.000Z', now)).toBe('yesterday')
    expect(historyBucket('2026-12-18T02:00:00.000Z', now)).toBe('week')
    expect(historyBucket('2026-11-01T02:00:00.000Z', now)).toBe('older')
  })

  it('reports unparseable timestamps instead of guessing', () => {
    expect(historyBucket('not-a-date', now)).toBe('unknown')
  })
})

describe('TaskWorkbenchPanel — ChatGPT-style layout', () => {
  it('renders the stage rail for a running task and hides it without a task', () => {
    const { unmount } = render(<TaskWorkbenchPanel initialTask={recordIn('running')} />)
    const rail = screen.getByTestId('task-stage-rail')
    expect(within(rail).getAllByRole('listitem')).toHaveLength(TASK_STAGES.length)
    expect(rail.querySelector('[data-stage="running"]')).toHaveAttribute('data-stage-status', 'active')
    expect(rail.querySelector('[data-stage="approval"]')).toHaveAttribute('data-stage-status', 'pending')
    expect(screen.getByTestId('task-stage-hint')).toHaveTextContent('执行')
    unmount()

    render(<TaskWorkbenchPanel />)
    expect(screen.queryByTestId('task-stage-rail')).toBeNull()
  })

  it('marks the approval stage as failed for a rejected task', () => {
    render(
      <TaskWorkbenchPanel
        initialTask={recordIn('rejected', {
          error: { code: 'approval_rejected', message: 'no' }
        })}
        initialEvents={buildReplayEvents({ scenario: 'reject' })}
      />
    )
    expect(screen.getByTestId('task-stage-rail').querySelector('[data-stage="approval"]')).toHaveAttribute(
      'data-stage-status',
      'failed'
    )
  })

  it('prefills the composer from a starter chip without submitting', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<TaskWorkbenchPanel onSubmit={onSubmit} />)

    const textarea = screen.getByLabelText('任务内容')
    expect(textarea).toHaveValue('')

    await user.click(screen.getByRole('button', { name: /列出未完成事项/ }))
    expect(textarea).toHaveValue('列出所有未完成事项，按来源文件分组。')
    expect(document.activeElement).toBe(textarea)
    expect(onSubmit).not.toHaveBeenCalled()

    await user.click(screen.getByTestId('tw-template'))
    expect(textarea).not.toHaveValue('')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('toggles the ledger between detailed and compact rows', async () => {
    const user = userEvent.setup()
    render(
      <TaskWorkbenchPanel
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={buildReplayEvents({ scenario: 'happy' })}
      />
    )

    const density = screen.getByTestId('task-timeline-density')
    expect(density).toHaveAttribute('aria-pressed', 'false')

    const timeline = screen.getByTestId('task-timeline')
    const detailed = within(timeline.querySelectorAll('li')[0] as HTMLElement).getByRole('button').textContent ?? ''

    await user.click(density)
    expect(density).toHaveAttribute('aria-pressed', 'true')
    const compactTimeline = screen.getByTestId('task-timeline')
    expect(compactTimeline.querySelectorAll('li')).toHaveLength(17)
    const compact =
      within(compactTimeline.querySelectorAll('li')[0] as HTMLElement).getByRole('button').textContent ?? ''
    expect(compact.length).toBeLessThan(detailed.length)
  })

  it('collapses and reopens the task rail', async () => {
    const user = userEvent.setup()
    render(<TaskWorkbenchPanel history={historyItems()} />)

    expect(screen.getByTestId('task-history-pane')).toBeInTheDocument()
    const toggle = screen.getByTestId('tw-history-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')

    await user.click(toggle)
    expect(screen.queryByTestId('task-history-pane')).toBeNull()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    await user.click(toggle)
    expect(screen.getByTestId('task-history-pane')).toBeInTheDocument()
  })

  it('does not render a jump-to-bottom control while the stream is at the end', () => {
    render(
      <TaskWorkbenchPanel
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={buildReplayEvents({ scenario: 'happy' })}
      />
    )
    expect(screen.queryByTestId('task-scroll-bottom')).toBeNull()
  })

  it('requests a new task from the rail', async () => {
    const user = userEvent.setup()
    const onNewTask = vi.fn()
    render(<TaskWorkbenchPanel history={historyItems()} onNewTask={onNewTask} />)

    await user.click(screen.getByTestId('task-history-new'))
    expect(onNewTask).toHaveBeenCalledTimes(1)
  })

  it('toggles the rail with Ctrl+\\ and ignores the binding without a rail', () => {
    const { unmount } = render(<TaskWorkbenchPanel history={historyItems()} />)
    fireEvent.keyDown(document, { key: '\\', ctrlKey: true })
    expect(screen.queryByTestId('task-history-pane')).toBeNull()
    fireEvent.keyDown(document, { key: '\\', ctrlKey: true })
    expect(screen.getByTestId('task-history-pane')).toBeInTheDocument()
    unmount()

    render(<TaskWorkbenchPanel />)
    fireEvent.keyDown(document, { key: '\\', ctrlKey: true })
    expect(screen.queryByTestId('task-history-pane')).toBeNull()
  })
})

describe('TaskHistoryList — Recents-style rail', () => {
  it('groups consecutive rows by time without reordering them', () => {
    render(<TaskHistoryList items={historyItems()} groupByTime />)

    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('整理待办')
    expect(rows[2]).toHaveTextContent('校验失败')
    expect(screen.getByText('今天')).toBeInTheDocument()
    expect(screen.getByText('更早')).toBeInTheDocument()
  })

  it('filters rows by prompt, state label and failure reason', async () => {
    const user = userEvent.setup()
    render(<TaskHistoryList items={historyItems()} searchable />)

    const search = screen.getByTestId('task-history-search')
    await user.type(search, '被拒绝')
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    expect(screen.getByRole('listitem')).toHaveTextContent('写入被拒绝')

    await user.clear(search)
    await user.type(search, '不存在')
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    expect(screen.getByText('没有匹配的任务')).toBeInTheDocument()
  })

  it('keeps the plain list contract when the optional rail features are off', () => {
    render(<TaskHistoryList items={historyItems()} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(screen.queryByTestId('task-history-search')).toBeNull()
    expect(screen.queryByTestId('task-history-new')).toBeNull()
  })
})
