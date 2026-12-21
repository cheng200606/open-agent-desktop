import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { describe, expect, it, vi } from 'vitest'

import {
  buildUnifiedDiff,
  makeTaskEvent,
  type TaskEvent,
  type TaskEventApplyResult,
  type TaskFailureCode,
  type TaskRecord
} from '@shared/ai/taskWorkbench'
import { buildReplayEvents, replayInitialRecord } from '@shared/ai/taskWorkbenchReplay'

import { TASK_DATA_DESTINATION_NOTICE, TASK_ERROR_COPY, TASK_FAILURE_CODES, resolveArtifactHref } from '../copy'
import { TaskHistoryList, toTaskHistoryItem } from '../TaskHistoryList'
import { TaskWorkbenchPanel, type TaskWorkbenchPanelProps } from '../TaskWorkbenchPanel'
import { TaskWorkbenchPreview } from '../TaskWorkbenchPreview'
import { useTaskWorkbench, type UseTaskWorkbenchResult } from '../useTaskWorkbench'

const TASK_ID = 'replay-task-1'

function happyEvents(): TaskEvent[] {
  return buildReplayEvents({ scenario: 'happy' })
}

function LiveHarness(
  props: TaskWorkbenchPanelProps & {
    readonly onApi: (api: UseTaskWorkbenchResult) => void
  }
) {
  const { onApi, initialTask, initialEvents, ...rest } = props
  const api = useTaskWorkbench({ initialTask, initialEvents })
  useEffect(() => {
    onApi(api)
  })
  return <TaskWorkbenchPanel controller={api} {...rest} />
}

function failedTask(code: TaskFailureCode, message = `${code} failure`): TaskRecord {
  const base = replayInitialRecord({ scenario: 'happy' })
  return {
    ...base,
    state: 'failed',
    revision: 5,
    attempt: 1,
    lastSeq: 10,
    error: { code, message }
  }
}

describe('TaskWorkbenchPanel — happy path & approval', () => {
  it('renders the completed happy replay with artifact link, short sha256 and disabled stop', () => {
    render(
      <TaskWorkbenchPanel initialTask={replayInitialRecord({ scenario: 'happy' })} initialEvents={happyEvents()} />
    )

    const state = screen.getByTestId('task-state')
    expect(state).toHaveTextContent('已完成')
    expect(state).toHaveAttribute('data-state', 'succeeded')

    // Timeline carries runtime / tool / validation summaries.
    const timeline = screen.getByTestId('task-timeline')
    expect(timeline).toHaveTextContent('Runtime preflight passed')
    expect(timeline).toHaveTextContent('read_file')
    expect(timeline).toHaveTextContent('校验通过')
    expect(timeline.querySelectorAll('li').length).toBe(17)

    // No approval dialog once resolved.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Artifact area.
    expect(screen.getByTestId('artifact-name')).toHaveTextContent('report.md')
    expect(screen.getByTestId('artifact-sha256').textContent).toBe('aaaaaaaaaaaa')
    const link = screen.getByRole('link', { name: '打开报告' })
    expect(link).toHaveAttribute('href', './report.md')

    expect(screen.getByTestId('task-stop')).toBeDisabled()
  })

  it('shows a restart notice when an approval was re-issued after restart revalidation', () => {
    const events = happyEvents()
      .slice(0, 12)
      .map((event) =>
        event.type === 'approval.requested'
          ? { ...event, payload: { ...event.payload, reason: 'restart_revalidation' as const } }
          : event
      )

    render(<TaskWorkbenchPanel initialTask={replayInitialRecord({ scenario: 'happy' })} initialEvents={events} />)

    const notice = screen.getByTestId('approval-restart-notice')
    expect(notice).toHaveTextContent('旧批准已失效')
    expect(notice).toHaveTextContent('重新核对下方差异与哈希')
  })

  it('keeps history viewable but disables every action when readOnly (feature flag off)', () => {
    render(
      <TaskWorkbenchPanel
        readOnly
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={happyEvents().slice(0, 12)}
      />
    )

    expect(screen.getByTestId('task-workbench')).toHaveAttribute('data-readonly', 'true')
    expect(screen.getByLabelText('任务内容')).toBeDisabled()
    expect(screen.getByTestId('task-send')).toBeDisabled()
    expect(screen.getByTestId('task-stop')).toBeDisabled()
    expect(screen.getByRole('button', { name: '批准写入' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '拒绝写入' })).toBeDisabled()
    expect(screen.getByTestId('approval-content')).toHaveTextContent('a.md: Check invoice 842')
  })

  it('shows approval details, focuses approve, calls onApprove, then reveals artifact after success', async () => {
    const events = happyEvents()
    const user = userEvent.setup()
    const onApprove = vi.fn()
    const onReject = vi.fn()
    let api!: UseTaskWorkbenchResult

    render(
      <LiveHarness
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={events.slice(0, 12)}
        onApi={(value) => {
          api = value
        }}
        onApprove={onApprove}
        onReject={onReject}
      />
    )

    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'awaitingApproval')
    expect(screen.getByTestId('task-state')).toHaveTextContent('等待审批')

    // Before commit succeeds there is no openable artifact even though artifact.ready was seen at seq 13 later.
    expect(screen.queryByRole('link', { name: '打开报告' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('task-artifact')).not.toBeInTheDocument()

    const dialog = screen.getByRole('dialog', { name: '写入审批' })
    expect(within(dialog).queryByTestId('approval-restart-notice')).not.toBeInTheDocument()
    expect(dialog).toHaveAttribute('data-approval-id', 'approval-replay-task-1-1')
    expect(within(dialog).getByTestId('approval-target-path')).toHaveTextContent('report.md')
    expect(within(dialog).getByTestId('approval-base')).toHaveTextContent('新建')
    expect(within(dialog).getByTestId('approval-content')).toHaveTextContent('a.md: Check invoice 842')
    const diff = within(dialog).getByTestId('approval-diff')
    expect(diff).toHaveTextContent('--- /dev/null')
    expect(diff).toHaveTextContent('+a.md: Check invoice 842')
    expect(diff).toHaveTextContent('+b.md: Schedule demo 625')

    const sources = within(dialog).getByTestId('approval-sources')
    const sourceItems = within(sources).getAllByRole('listitem')
    expect(sourceItems).toHaveLength(2)
    expect(sourceItems[0]).toHaveAttribute('data-source-name', 'a.md')
    expect(sourceItems[0]).toHaveTextContent('111111111111')
    expect(sourceItems[1]).toHaveAttribute('data-source-name', 'b.md')
    expect(sourceItems[1]).toHaveTextContent('222222222222')

    // Focus lands inside the approval dialog as soon as it appears.
    const approveButton = within(dialog).getByRole('button', { name: '批准写入' })
    expect(document.activeElement).toBe(approveButton)
    expect(within(dialog).getByRole('button', { name: '拒绝写入' })).toBeInTheDocument()

    await user.click(approveButton)
    expect(onApprove).toHaveBeenCalledTimes(1)
    expect(onApprove).toHaveBeenCalledWith({
      taskId: TASK_ID,
      expectedRevision: 4,
      approvalId: 'approval-replay-task-1-1'
    })
    expect(onReject).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // Host delivers the remaining events (artifact.ready → resolved → committing → commit.result).
    act(() => {
      api.applyEvents(events.slice(12))
    })

    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'succeeded')
    expect(screen.getByTestId('artifact-name')).toHaveTextContent('report.md')
    expect(screen.getByTestId('artifact-sha256').textContent).toBe('aaaaaaaaaaaa')
    expect(screen.getByRole('link', { name: '打开报告' })).toHaveAttribute('href', './report.md')
    expect(screen.getByTestId('task-stop')).toBeDisabled()
  })

  it('keeps the full artifact hash accessible while rendering a compact value in the review rail', () => {
    render(
      <TaskWorkbenchPanel
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={happyEvents()}
        onOpenArtifact={vi.fn()}
      />
    )

    const hash = screen.getByTestId('artifact-sha256')
    expect(hash).toHaveTextContent('aaaaaaaaaaaa')
    expect(hash).toHaveAttribute('title', `完整 SHA-256：${'a'.repeat(64)}`)
    expect(hash).toHaveAttribute('aria-label', `完整 SHA-256：${'a'.repeat(64)}`)
  })

  it('shows existing base hash instead of 新建 when the target already exists', () => {
    const baseHash = 'c'.repeat(64)
    const events = buildReplayEvents({ scenario: 'happy', baseHash })
    render(<TaskWorkbenchPanel initialEvents={events.slice(0, 12)} />)

    const dialog = screen.getByRole('dialog', { name: '写入审批' })
    expect(within(dialog).getByTestId('approval-base')).toHaveTextContent('已有目标')
    expect(within(dialog).getByTestId('approval-base')).toHaveTextContent('cccccccccccc')
    expect(within(dialog).getByTestId('approval-base')).not.toHaveTextContent('新建')
  })
})

describe('TaskWorkbenchPanel — reject', () => {
  it('shows rejected state and hides the approval card from the replay log', () => {
    render(
      <TaskWorkbenchPanel
        initialTask={replayInitialRecord({ scenario: 'reject' })}
        initialEvents={buildReplayEvents({ scenario: 'reject' })}
      />
    )

    const state = screen.getByTestId('task-state')
    expect(state).toHaveAttribute('data-state', 'rejected')
    expect(state).toHaveTextContent('已拒绝')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '打开报告' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('task-artifact')).not.toBeInTheDocument()

    const error = screen.getByTestId('task-error')
    expect(error).toHaveAttribute('data-error-code', 'approval_rejected')
    expect(error).toHaveTextContent(TASK_ERROR_COPY.approval_rejected.title)
    expect(screen.getByTestId('task-error-hint')).toHaveTextContent(TASK_ERROR_COPY.approval_rejected.hint)
    expect(screen.getByTestId('task-stop')).toBeDisabled()
  })

  it('dismisses the approval on reject and never re-opens the same approvalId', async () => {
    const events = happyEvents()
    const approval = (events[11] as Extract<TaskEvent, { type: 'approval.requested' }>).payload.approval
    const user = userEvent.setup()
    const onReject = vi.fn()
    const onApprove = vi.fn()
    let api!: UseTaskWorkbenchResult

    render(
      <LiveHarness
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={events.slice(0, 12)}
        onApi={(value) => {
          api = value
        }}
        onReject={onReject}
        onApprove={onApprove}
      />
    )

    const dialog = screen.getByRole('dialog', { name: '写入审批' })
    await user.click(within(dialog).getByRole('button', { name: '拒绝写入' }))

    expect(onReject).toHaveBeenCalledTimes(1)
    expect(onReject).toHaveBeenCalledWith({
      taskId: TASK_ID,
      expectedRevision: 4,
      approvalId: approval.approvalId
    })
    expect(onApprove).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // A replayed approval.requested with the same approvalId must not re-open the card.
    act(() => {
      api.applyEvent(makeTaskEvent(TASK_ID, 13, 'approval.requested', { approval }))
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    // The record itself may still carry the replayed request, but the UI must stay closed.
    expect(api.task?.state).toBe('awaitingApproval')
    expect(api.pendingApproval).toBeNull()

    // Host then resolves the rejection and fails the task as approval_rejected.
    act(() => {
      api.applyEvents([
        makeTaskEvent(TASK_ID, 14, 'approval.resolved', { approvalId: approval.approvalId, approved: false }),
        makeTaskEvent(TASK_ID, 15, 'task.failed', { code: 'approval_rejected', message: 'Write rejected by user' })
      ])
    })
    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'rejected')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('TaskWorkbenchPanel — stop / cancel / failure / timeout', () => {
  it('calls onStop with the task id and revision and distinguishes cancelled from failed', () => {
    const events = buildReplayEvents({ scenario: 'cancel' })
    const onStop = vi.fn()
    let api!: UseTaskWorkbenchResult

    render(
      <LiveHarness
        initialTask={replayInitialRecord({ scenario: 'cancel' })}
        initialEvents={events.slice(0, 9)}
        onApi={(value) => {
          api = value
        }}
        onStop={onStop}
      />
    )

    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'validating')
    const stop = screen.getByTestId('task-stop')
    expect(stop).toBeEnabled()
    fireEvent.click(stop)
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(onStop).toHaveBeenCalledWith({ taskId: TASK_ID, expectedRevision: 3 })

    act(() => {
      api.applyEvents(events.slice(9))
    })

    const state = screen.getByTestId('task-state')
    expect(state).toHaveAttribute('data-state', 'cancelled')
    expect(state).toHaveAttribute('data-tone', 'neutral')
    expect(state).toHaveTextContent('已取消')
    const result = screen.getByTestId('task-result')
    expect(result).toHaveTextContent('已取消')
    expect(result).toHaveTextContent('没有写入或提交任何更改')
    expect(result).toHaveAttribute('data-tone', 'neutral')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByTestId('task-stop')).toBeDisabled()

    // Stopping again is a no-op once terminal.
    fireEvent.click(screen.getByTestId('task-stop'))
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('shows recovery copy for process_exited and a distinct message for timeout', () => {
    const { unmount } = render(
      <TaskWorkbenchPanel
        initialTask={replayInitialRecord({ scenario: 'process-exit' })}
        initialEvents={buildReplayEvents({ scenario: 'process-exit' })}
      />
    )
    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'failed')
    expect(screen.getByTestId('task-state')).toHaveAttribute('data-tone', 'danger')
    const exitError = screen.getByTestId('task-error')
    expect(exitError).toHaveAttribute('data-error-code', 'process_exited')
    expect(exitError).toHaveTextContent(TASK_ERROR_COPY.process_exited.title)
    expect(screen.getByTestId('task-error-hint')).toHaveTextContent(TASK_ERROR_COPY.process_exited.hint)
    expect(screen.getByTestId('task-error-retryable')).toBeInTheDocument()
    expect(screen.getByTestId('task-stop')).toBeDisabled()
    const exitText = screen.getByTestId('task-error').textContent
    unmount()

    render(
      <TaskWorkbenchPanel
        initialTask={replayInitialRecord({ scenario: 'timeout' })}
        initialEvents={buildReplayEvents({ scenario: 'timeout' })}
      />
    )
    const timeoutError = screen.getByTestId('task-error')
    expect(timeoutError).toHaveAttribute('data-error-code', 'timeout')
    expect(timeoutError).toHaveTextContent(TASK_ERROR_COPY.timeout.title)
    expect(timeoutError.textContent).not.toBe(exitText)
  })

  it('keeps interrupted visually and textually distinct from failed and cancelled', () => {
    const base = replayInitialRecord({ scenario: 'happy' })
    const { unmount } = render(<TaskWorkbenchPanel initialTask={{ ...base, state: 'interrupted', revision: 3 }} />)
    const interrupted = screen.getByTestId('task-result')
    expect(interrupted).toHaveAttribute('data-state', 'interrupted')
    expect(interrupted).toHaveAttribute('data-tone', 'warning')
    expect(interrupted).toHaveTextContent('已中断')
    expect(screen.getByTestId('task-state')).toHaveTextContent('已中断')
    unmount()

    render(<TaskWorkbenchPanel initialTask={{ ...base, state: 'cancelled', revision: 3 }} />)
    const cancelled = screen.getByTestId('task-result')
    expect(cancelled).toHaveTextContent('已取消')
    expect(cancelled).toHaveAttribute('data-tone', 'neutral')
  })

  it('renders readable reason + recovery hint for every TaskFailureCode', () => {
    expect(TASK_FAILURE_CODES).toHaveLength(22)
    for (const code of TASK_FAILURE_CODES) {
      const copy = TASK_ERROR_COPY[code]
      expect(copy, `missing copy for ${code}`).toBeTruthy()
      expect(copy.title.length).toBeGreaterThan(0)
      expect(copy.hint.length).toBeGreaterThan(0)
    }

    for (const code of [
      'gateway_offline',
      'context_window_insufficient',
      'validation_failed',
      'disk_full',
      'approval_stale'
    ] as const) {
      const { unmount } = render(<TaskWorkbenchPanel initialTask={failedTask(code)} />)
      const error = screen.getByTestId('task-error')
      expect(error).toHaveAttribute('data-error-code', code)
      expect(error).toHaveTextContent(TASK_ERROR_COPY[code].title)
      expect(screen.getByTestId('task-error-hint')).toHaveTextContent(TASK_ERROR_COPY[code].hint)
      expect(error).toHaveTextContent(`${code} failure`)
      unmount()
    }
  })
})

describe('TaskWorkbenchPanel — validation retry', () => {
  it('records the failed validation and the automatic correction retry in the timeline', () => {
    const events = buildReplayEvents({ scenario: 'validation-retry' })
    render(
      <TaskWorkbenchPanel initialTask={replayInitialRecord({ scenario: 'validation-retry' })} initialEvents={events} />
    )

    const timeline = screen.getByTestId('task-timeline')
    const items = Array.from(timeline.querySelectorAll('li'))
    const validationItems = items.filter((item) => item.getAttribute('data-category') === 'validation')
    expect(validationItems).toHaveLength(2)
    expect(validationItems[0]).toHaveTextContent('校验失败（第 1 次')
    expect(validationItems[0]).toHaveTextContent('Missing line for b.md')
    expect(validationItems[0]).toHaveAttribute('data-tone', 'danger')
    expect(validationItems[1]).toHaveTextContent('校验通过')

    const retryEntry = items.find((item) => item.textContent?.includes('自动修正重试'))
    expect(retryEntry).toBeTruthy()
    expect(retryEntry).toHaveTextContent('校验中 → 执行中')

    // The retried task still completes and shows its artifact.
    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'succeeded')
    expect(screen.getByRole('link', { name: '打开报告' })).toHaveAttribute('href', './report.md')
  })
})

describe('TaskWorkbenchPanel — sending', () => {
  it('shows runtime/model/data-destination info and submits only once on rapid double click', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const createRequestId = vi.fn(() => 'req-fixed-1')

    render(<TaskWorkbenchPanel onSubmit={onSubmit} createRequestId={createRequestId} />)

    expect(screen.getByTestId('runtime-label')).toHaveTextContent('Hermes')
    expect(screen.getByTestId('model-label')).toHaveTextContent('deepseek-v4.1-flash')
    expect(screen.getByTestId('data-destination')).toHaveTextContent(TASK_DATA_DESTINATION_NOTICE)
    expect(TASK_DATA_DESTINATION_NOTICE).toBe('经本机网关转发到外部模型服务')

    const textarea = screen.getByLabelText('任务内容')
    await user.type(textarea, '  整理本周待办  ')
    const send = screen.getByRole('button', { name: '发送任务' })
    expect(send).toBeEnabled()

    // Two clicks in the same tick must still produce a single task.
    fireEvent.click(send)
    fireEvent.click(send)

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(createRequestId).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({
      requestId: 'req-fixed-1',
      sessionId: 'local-session',
      workspaceId: 'local-workspace',
      runtime: 'hermes',
      model: 'deepseek-v4.1-flash',
      prompt: '整理本周待办'
    })
    expect(textarea).toHaveValue('')
    expect(send).toBeDisabled()
  })

  it('tracks the DeepSeek Harness runtime label when selected', () => {
    render(<TaskWorkbenchPanel runtime="dsh" model="deepseek-v4.1-flash" />)
    expect(screen.getByTestId('runtime-label')).toHaveTextContent('DeepSeek Harness')
  })

  it('supports keyboard-only send, stop and approval decisions', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const onStop = vi.fn()
    const onReject = vi.fn()

    const { unmount } = render(
      <TaskWorkbenchPanel onSubmit={onSubmit} onStop={onStop} createRequestId={() => 'req-keyboard'} />
    )
    const textarea = screen.getByLabelText('任务内容')
    textarea.focus()
    await user.keyboard('整理待办{Tab}')
    const send = screen.getByRole('button', { name: '发送任务' })
    expect(document.activeElement).toBe(send)
    await user.keyboard('{Enter}')
    expect(onSubmit).toHaveBeenCalledTimes(1)
    unmount()

    // Stop via keyboard.
    const events = happyEvents()
    const { unmount: unmountStop } = render(
      <TaskWorkbenchPanel
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={events.slice(0, 9)}
        onStop={onStop}
      />
    )
    const stop = screen.getByTestId('task-stop')
    stop.focus()
    await user.keyboard('{Enter}')
    expect(onStop).toHaveBeenCalledTimes(1)
    expect(onStop).toHaveBeenCalledWith({ taskId: TASK_ID, expectedRevision: 3 })
    unmountStop()

    // Approval dialog focus + Tab to reject + Enter.
    render(
      <LiveHarness
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={events.slice(0, 12)}
        onApi={() => undefined}
        onReject={onReject}
      />
    )
    const dialog = screen.getByRole('dialog', { name: '写入审批' })
    const approve = within(dialog).getByRole('button', { name: '批准写入' })
    const reject = within(dialog).getByRole('button', { name: '拒绝写入' })
    expect(document.activeElement).toBe(approve)
    await user.tab()
    expect(document.activeElement).toBe(reject)
    await user.keyboard('{Enter}')
    expect(onReject).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('TaskWorkbenchPanel — artifact href safety', () => {
  it('only converts relative paths to safe hrefs and never allows javascript: URLs', () => {
    expect(resolveArtifactHref('report.md')).toBe('./report.md')
    expect(resolveArtifactHref('./report.md')).toBe('./report.md')
    expect(resolveArtifactHref('nested/报告.md')).toBe('./nested/%E6%8A%A5%E5%91%8A.md')
    expect(resolveArtifactHref('https://example.com/report.md')).toBe('https://example.com/report.md')
    expect(resolveArtifactHref('javascript:alert(1)')).toBeNull()
    expect(resolveArtifactHref('JavaScript:alert(1)')).toBeNull()
    expect(resolveArtifactHref(' javascript:alert(1)')).toBeNull()
    expect(resolveArtifactHref('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(resolveArtifactHref('vbscript:msgbox(1)')).toBeNull()
    expect(resolveArtifactHref('file:///C:/secret.md')).toBeNull()
    expect(resolveArtifactHref('C:\\Users\\secret.md')).toBeNull()
    expect(resolveArtifactHref('/etc/passwd')).toBeNull()
    expect(resolveArtifactHref('../escape.md')).toBeNull()
    expect(resolveArtifactHref('a/../../escape.md')).toBeNull()
    expect(resolveArtifactHref('   ')).toBeNull()
  })

  it('renders a non-clickable fallback instead of a dangerous artifact link', () => {
    const base = replayInitialRecord({ scenario: 'happy' })
    const record: TaskRecord = {
      ...base,
      state: 'succeeded',
      revision: 6,
      lastSeq: 17,
      artifact: { name: 'evil.md', path: 'javascript:alert(1)', sha256: 'b'.repeat(64), bytes: 12 }
    }
    render(<TaskWorkbenchPanel initialTask={record} />)

    expect(screen.queryByRole('link', { name: '打开报告' })).not.toBeInTheDocument()
    expect(screen.getByTestId('artifact-link-unavailable')).toHaveTextContent('路径不受支持')
    expect(screen.getByTestId('artifact-sha256').textContent).toBe('bbbbbbbbbbbb')
  })
})

describe('useTaskWorkbench — live events, gaps and dedupe', () => {
  it('buffers out-of-order events, exposes the gap, and backfills once the missing seq arrives', () => {
    const events = happyEvents()
    let api!: UseTaskWorkbenchResult
    render(
      <LiveHarness
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={events.slice(0, 2)}
        onApi={(value) => {
          api = value
        }}
      />
    )

    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'queued')

    // Deliver seq 4 ahead of seq 3.
    act(() => {
      api.applyEvent(events[3])
    })
    expect(screen.getByTestId('task-gap')).toBeInTheDocument()
    expect(api.bufferedSeqs).toEqual([4])
    expect(screen.getByTestId('task-gap')).toHaveTextContent('已暂存乱序事件 #4')
    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'queued')

    // Backfill seq 3, then buffered seq 4 applies automatically.
    act(() => {
      api.applyEvent(events[2])
    })
    expect(screen.queryByTestId('task-gap')).not.toBeInTheDocument()
    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'preparing')
    expect(screen.getByTestId('task-timeline')).toHaveTextContent('Hermes session created')

    // Duplicate delivery is a no-op.
    const results: Array<TaskEventApplyResult | null> = []
    act(() => {
      results.push(api.applyEvent(events[2]))
    })
    expect(results[0]?.status).toBe('duplicate')
    expect(api.task?.lastSeq).toBe(4)
  })

  it('applies a mixed out-of-order batch once and ignores events from another task', () => {
    const events = happyEvents()
    let api!: UseTaskWorkbenchResult
    render(
      <LiveHarness
        initialTask={replayInitialRecord({ scenario: 'happy' })}
        initialEvents={events.slice(0, 2)}
        onApi={(value) => {
          api = value
        }}
      />
    )
    const otherTaskEvent = makeTaskEvent('another-task', 3, 'runtime.event', {
      kind: 'status',
      summary: 'must not appear'
    })

    act(() => {
      api.applyEvents([events[4], otherTaskEvent, events[2], events[3], events[2]])
    })

    expect(api.task?.lastSeq).toBe(5)
    expect(api.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5])
    expect(api.bufferedSeqs).toEqual([])
    expect(screen.getByTestId('task-timeline')).not.toHaveTextContent('must not appear')
  })

  it('keeps the terminal record unchanged when late events arrive', () => {
    const events = buildReplayEvents({ scenario: 'cancel' })
    let api!: UseTaskWorkbenchResult
    render(
      <LiveHarness
        initialTask={replayInitialRecord({ scenario: 'cancel' })}
        initialEvents={events}
        onApi={(value) => {
          api = value
        }}
      />
    )
    expect(api.task?.state).toBe('cancelled')

    act(() => {
      api.applyEvent(
        makeTaskEvent(TASK_ID, events.length + 1, 'commit.result', {
          ok: true,
          targetPath: 'report.md',
          sha256: 'd'.repeat(64)
        })
      )
    })
    expect(api.task?.state).toBe('cancelled')
    expect(screen.queryByRole('link', { name: '打开报告' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('task-artifact')).not.toBeInTheDocument()
  })

  it('builds a unified diff preview that matches the approval contract', () => {
    const diff = buildUnifiedDiff('report.md', null, 'a.md: Check invoice 842\nb.md: Schedule demo 625')
    expect(diff).toContain('--- /dev/null')
    expect(diff).toContain('+++ b/report.md')
    expect(diff).toContain('+a.md: Check invoice 842')
  })
})

describe('TaskHistoryList & preview', () => {
  it('renders history rows with state, artifact and error summary and supports selection', async () => {
    const user = userEvent.setup()
    const succeeded = happyEvents()
    const happyTask: TaskRecord = {
      ...replayInitialRecord({ scenario: 'happy' }),
      state: 'succeeded',
      revision: 6,
      lastSeq: succeeded.length,
      artifact: {
        name: 'report.md',
        path: 'report.md',
        sha256: 'a'.repeat(64),
        bytes: 120
      }
    }
    const rejectedTask: TaskRecord = {
      ...replayInitialRecord({ taskId: 'rejected-task', scenario: 'reject' }),
      state: 'rejected',
      revision: 6,
      lastSeq: 15,
      error: { code: 'approval_rejected', message: 'Write rejected by user' }
    }
    const items = [toTaskHistoryItem(happyTask, '整理待办'), toTaskHistoryItem(rejectedTask)]
    const onSelect = vi.fn()

    render(<TaskHistoryList items={items} onSelect={onSelect} />)
    expect(screen.getByRole('region', { name: '历史任务' })).toBeInTheDocument()
    expect(items[0]).toMatchObject({ id: TASK_ID, prompt: '整理待办', artifactName: 'report.md', state: 'succeeded' })
    expect(items[1]).toMatchObject({ errorCode: 'approval_rejected', state: 'rejected' })

    const rows = screen.getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveAttribute('data-state', 'succeeded')
    expect(rows[1]).toHaveAttribute('data-state', 'rejected')
    expect(rows[1]).toHaveTextContent('写入已被拒绝')

    await user.click(screen.getByRole('button', { name: '查看历史任务 整理待办' }))
    expect(onSelect).toHaveBeenCalledWith(items[0])
  })

  it('shows an empty hint and renders the history list inside the panel', () => {
    const { unmount } = render(<TaskHistoryList items={[]} />)
    expect(screen.getByText('暂无历史任务')).toBeInTheDocument()
    unmount()

    const base = replayInitialRecord({ scenario: 'happy' })
    render(
      <TaskWorkbenchPanel
        initialTask={{ ...base, state: 'succeeded', revision: 6, lastSeq: 17 }}
        history={[toTaskHistoryItem({ ...base, state: 'succeeded' }, '历史任务一')]}
      />
    )
    expect(screen.getByTestId('task-history')).toBeInTheDocument()
    expect(screen.getByTestId('task-history')).toHaveTextContent('历史任务一')
    expect(screen.getByTestId('task-history')).toHaveTextContent('已完成')
  })

  it('preview entry renders replay scenarios offline without callbacks', () => {
    const { rerender } = render(<TaskWorkbenchPreview scenario="happy" />)
    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'succeeded')
    expect(screen.getByRole('link', { name: '打开报告' })).toHaveAttribute('href', './report.md')

    rerender(<TaskWorkbenchPreview scenario="reject" />)
    expect(screen.getByTestId('task-state')).toHaveAttribute('data-state', 'rejected')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
