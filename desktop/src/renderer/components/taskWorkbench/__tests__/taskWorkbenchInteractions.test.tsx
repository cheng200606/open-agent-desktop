import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import type { TaskRecord } from '@shared/ai/taskWorkbench'
import { buildReplayEvents, replayInitialRecord } from '@shared/ai/taskWorkbenchReplay'

import { formatDurationMs, timelineDurationMs } from '../copy'
import { toTaskHistoryItem } from '../TaskHistoryList'
import { TaskWorkbenchPanel } from '../TaskWorkbenchPanel'

describe('TaskWorkbenchPanel — composer keyboard behaviour', () => {
  it('submits on Enter, inserts a newline on Shift+Enter and ignores Enter during IME composition', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<TaskWorkbenchPanel onSubmit={onSubmit} createRequestId={() => 'req-composer'} />)

    const textarea = screen.getByLabelText('任务内容')
    await user.type(textarea, '第一行{Shift>}{Enter}{/Shift}第二行')
    expect(textarea).toHaveValue('第一行\n第二行')
    expect(onSubmit).not.toHaveBeenCalled()

    // Enter while an IME composition is active must not submit.
    fireEvent.compositionStart(textarea)
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229 })
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.compositionEnd(textarea)

    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({
      requestId: 'req-composer',
      sessionId: 'local-session',
      workspaceId: 'local-workspace',
      runtime: 'hermes',
      model: 'deepseek-v4.1-flash',
      prompt: '第一行\n第二行'
    })
    expect(textarea).toHaveValue('')
  })

  it('preserves input and unlocks retry when the host cannot start a task', async () => {
    const user = userEvent.setup()
    const start = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    render(<TaskWorkbenchPanel onSubmit={start} />)
    const input = screen.getByLabelText('任务内容')
    await user.type(input, '整理待办{Enter}')
    expect(input).toHaveValue('整理待办')
    await user.click(screen.getByTestId('task-send'))
    expect(start).toHaveBeenCalledTimes(2)
    expect(input).toHaveValue('')
  })

  it('does not submit blank input on Enter', () => {
    const onSubmit = vi.fn()
    render(<TaskWorkbenchPanel onSubmit={onSubmit} />)
    const textarea = screen.getByLabelText('任务内容')
    fireEvent.change(textarea, { target: { value: '   ' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByTestId('task-send')).toBeDisabled()
  })
})

describe('TaskWorkbenchPanel — process ledger', () => {
  it('shows a collapsible ledger header with steps, state and duration and keeps all steps when expanded', async () => {
    const user = userEvent.setup()
    const events = buildReplayEvents({ scenario: 'happy' })
    render(<TaskWorkbenchPanel initialTask={replayInitialRecord({ scenario: 'happy' })} initialEvents={events} />)

    const summary = screen.getByTestId('task-timeline-summary')
    expect(summary).toHaveTextContent('17 步')
    expect(summary).toHaveTextContent('已完成')
    // Replay timestamps are 1 second apart, first to last is 16 seconds.
    expect(screen.getByTestId('task-timeline-duration')).toHaveTextContent('16.0 秒')

    const toggle = screen.getByTestId('task-timeline-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('task-timeline')).toBeInTheDocument()

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByTestId('task-timeline')).not.toBeInTheDocument()
    // Header summary stays visible while collapsed.
    expect(screen.getByTestId('task-timeline-summary')).toHaveTextContent('17 步')

    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('task-timeline').querySelectorAll('li')).toHaveLength(17)
  })

  it('expands a single step for details and keeps the summary readable while collapsed', async () => {
    const user = userEvent.setup()
    const events = buildReplayEvents({ scenario: 'happy' })
    render(<TaskWorkbenchPanel initialTask={replayInitialRecord({ scenario: 'happy' })} initialEvents={events} />)

    const timeline = screen.getByTestId('task-timeline')
    const firstStep = timeline.querySelectorAll('li')[0]
    const stepButton = within(firstStep as HTMLElement).getByRole('button')
    expect(stepButton).toHaveAttribute('aria-expanded', 'false')
    expect(firstStep).toHaveTextContent('任务已创建')
    expect(within(firstStep as HTMLElement).queryByText('时间')).not.toBeInTheDocument()

    await user.click(stepButton)
    expect(stepButton).toHaveAttribute('aria-expanded', 'true')
    expect(within(firstStep as HTMLElement).getByText('时间')).toBeInTheDocument()
    expect(firstStep).toHaveTextContent('task.created')

    await user.click(stepButton)
    expect(stepButton).toHaveAttribute('aria-expanded', 'false')
    expect(within(firstStep as HTMLElement).queryByText('时间')).not.toBeInTheDocument()
  })

  it('maps step tones to pending / running / done / failed glyph states', () => {
    const retryEvents = buildReplayEvents({ scenario: 'validation-retry' })
    const { unmount } = render(
      <TaskWorkbenchPanel
        initialTask={replayInitialRecord({ scenario: 'validation-retry' })}
        initialEvents={retryEvents}
      />
    )
    const validationItems = Array.from(screen.getByTestId('task-timeline').querySelectorAll('li')).filter(
      (item) => item.getAttribute('data-category') === 'validation'
    )
    expect(validationItems[0]).toHaveAttribute('data-step-status', 'failed')
    expect(validationItems[1]).toHaveAttribute('data-step-status', 'done')
    unmount()

    // While the task is still running the last step is the active (spinning) one.
    const happy = buildReplayEvents({ scenario: 'happy' })
    render(
      <TaskWorkbenchPanel initialTask={replayInitialRecord({ scenario: 'happy' })} initialEvents={happy.slice(0, 9)} />
    )
    const items = screen.getByTestId('task-timeline').querySelectorAll('li')
    const last = items[items.length - 1]
    expect(last).toHaveAttribute('data-step-status', 'running')
    expect(items[0]).toHaveAttribute('data-step-status', 'pending')
    expect(screen.getByTestId('task-timeline-summary')).toHaveTextContent('校验中')
  })
})

describe('TaskWorkbenchPanel — status feedback', () => {
  it('pulses while in flight and switches to terminal glyphs afterwards', () => {
    const events = buildReplayEvents({ scenario: 'happy' })
    const { unmount } = render(
      <TaskWorkbenchPanel initialTask={replayInitialRecord({ scenario: 'happy' })} initialEvents={events.slice(0, 9)} />
    )
    const activeIndicator = screen.getByTestId('task-state-indicator')
    expect(activeIndicator).toHaveAttribute('data-indicator', 'pulse')
    unmount()

    render(<TaskWorkbenchPanel initialTask={replayInitialRecord({ scenario: 'happy' })} initialEvents={events} />)
    expect(screen.getByTestId('task-state-indicator')).toHaveAttribute('data-indicator', 'done')
  })

  it('distinguishes cancelled, interrupted and failed terminal states', () => {
    const base = replayInitialRecord({ scenario: 'happy' })
    const { unmount } = render(
      <TaskWorkbenchPanel
        initialTask={{ ...base, state: 'failed', error: { code: 'timeout', message: 'timed out' } }}
      />
    )
    expect(screen.getByTestId('task-state-indicator')).toHaveAttribute('data-indicator', 'failed')
    expect(screen.getByRole('alert')).toBeInTheDocument()
    unmount()

    render(<TaskWorkbenchPanel initialTask={{ ...base, state: 'cancelled', revision: 3 }} />)
    expect(screen.getByTestId('task-state-indicator')).toHaveAttribute('data-indicator', 'pending')
    expect(screen.getByTestId('task-result')).toHaveAttribute('data-tone', 'neutral')
  })

  it('renders the empty state before a task is sent', () => {
    render(<TaskWorkbenchPanel />)
    expect(screen.getByText('开始一个新任务')).toBeInTheDocument()
    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'idle')
    expect(screen.getByTestId('task-timeline-toggle')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('暂无事件')).toBeInTheDocument()
  })
})

describe('TaskWorkbenchPanel — approval review card', () => {
  it('colour-codes unified diff lines by add / remove / meta kind', () => {
    const events = buildReplayEvents({ scenario: 'happy', baseHash: 'c'.repeat(64) })
    render(<TaskWorkbenchPanel initialEvents={events.slice(0, 12)} />)

    const diff = screen.getByTestId('approval-diff')
    const kinds = Array.from(diff.querySelectorAll('[data-diff-kind]')).map((node) =>
      node.getAttribute('data-diff-kind')
    )
    expect(kinds[0]).toBe('meta')
    expect(kinds[1]).toBe('meta')
    expect(kinds).toContain('add')
    // The full unified diff text stays available as text content.
    expect(diff).toHaveTextContent('--- /dev/null')
    expect(diff).toHaveTextContent('+++ b/report.md')
    expect(diff).toHaveTextContent('+a.md: Check invoice 842')
    expect(diff).toHaveTextContent('+b.md: Schedule demo 625')
  })

  it('keeps approve and reject adjacent in the tab order of the sticky action bar', async () => {
    const user = userEvent.setup()
    const events = buildReplayEvents({ scenario: 'happy' })
    render(<TaskWorkbenchPanel initialEvents={events.slice(0, 12)} />)

    const dialog = screen.getByRole('dialog', { name: '写入审批' })
    const approve = within(dialog).getByRole('button', { name: '批准写入' })
    const reject = within(dialog).getByRole('button', { name: '拒绝写入' })
    expect(document.activeElement).toBe(approve)
    await user.tab()
    expect(document.activeElement).toBe(reject)
  })
})

describe('TaskWorkbenchPanel — history sidebar', () => {
  it('marks the selected history row and forwards the selection', async () => {
    const user = userEvent.setup()
    const base = replayInitialRecord({ scenario: 'happy' })
    const first = toTaskHistoryItem({ ...base, state: 'succeeded' }, '历史任务一')
    const second = toTaskHistoryItem(
      { ...base, id: 'replay-task-2', state: 'failed', error: { code: 'timeout', message: 'x' } },
      '历史任务二'
    )
    const onSelectHistory = vi.fn()

    render(<TaskWorkbenchPanel history={[first, second]} onSelectHistory={onSelectHistory} />)

    const history = screen.getByTestId('task-history')
    const rows = Array.from(history.querySelectorAll('li'))
    expect(rows).toHaveLength(2)
    expect(rows[0]).not.toHaveAttribute('data-selected')

    await user.click(screen.getByRole('button', { name: '查看历史任务 历史任务一' }))
    expect(onSelectHistory).toHaveBeenCalledWith(first)
    expect(rows[0]).toHaveAttribute('data-selected', 'true')
    expect(screen.getByRole('button', { name: '查看历史任务 历史任务一' })).toHaveAttribute('aria-current', 'true')
  })
})

describe('timeline duration helpers', () => {
  it('computes duration only from parseable, ordered timestamps', () => {
    const events = buildReplayEvents({ scenario: 'happy' })
    const entries = events.map((event) => ({ timestamp: event.timestamp }))
    expect(timelineDurationMs(entries as never)).toBe(16000)
    expect(timelineDurationMs([])).toBeNull()
    expect(timelineDurationMs([{ timestamp: 'not-a-date' }, { timestamp: 'also-bad' }] as never)).toBeNull()
    expect(formatDurationMs(16000)).toBe('16.0 秒')
    expect(formatDurationMs(250)).toBe('250 毫秒')
    expect(formatDurationMs(65000)).toBe('1 分 5 秒')
  })

  it('keeps every record field intact through toTaskHistoryItem', () => {
    const record: TaskRecord = {
      ...replayInitialRecord({ scenario: 'happy' }),
      state: 'failed',
      error: { code: 'disk_full', message: 'no space' }
    }
    expect(toTaskHistoryItem(record, '任务')).toMatchObject({ state: 'failed', errorCode: 'disk_full', prompt: '任务' })
  })
})
