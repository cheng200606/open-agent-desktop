import {
  ArrowDown,
  ArrowUpRight,
  FileCheck2,
  Files,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw
} from 'lucide-react'
import { useEffect, useImperativeHandle, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@cherrystudio/ui'
import { isTerminalTaskState } from '@shared/ai/taskWorkbench'
import type {
  TaskApprovalRequest,
  TaskCreateRequest,
  TaskDecisionRequest,
  TaskEvent,
  TaskRecord,
  TaskRuntimeId,
  TaskState,
  TaskStopRequest
} from '@shared/ai/taskWorkbench'

import {
  RUNTIME_LABELS,
  TASK_DATA_DESTINATION_NOTICE,
  TASK_STATE_HINTS,
  TASK_STATE_LABELS,
  TASK_SUGGESTIONS,
  cx,
  deriveTaskStages,
  errorCopyFor,
  formatBytes,
  formatDurationMs,
  resolveArtifactHref,
  shortHash,
  taskStatePulses,
  taskStateTone,
  timelineDurationMs,
  type TaskStageState,
  type TaskTone,
  type TaskTimelineEntry
} from './copy'
import { TaskHistoryList, type TaskHistoryItem } from './TaskHistoryList'
import { useTaskWorkbench, type UseTaskWorkbenchResult } from './useTaskWorkbench'

import './task-workbench.css'

export interface TaskWorkbenchPanelProps {
  /** Persisted record to resume from (optional; inferred from events otherwise). */
  readonly initialTask?: TaskRecord | null
  /** Offline replay / historical event log applied on mount. */
  readonly initialEvents?: readonly TaskEvent[]
  readonly runtime?: TaskRuntimeId
  readonly model?: string
  readonly sessionId?: string
  readonly workspaceId?: string
  readonly insertTemplateRef?: RefObject<((text: string) => void) | null>
  readonly onSubmit?: (request: TaskCreateRequest) => void | Promise<boolean>
  readonly targetRoot?: string
  readonly taskPrompt?: string
  readonly dataDestination?: string
  readonly busy?: boolean
  readonly onOpenArtifact?: (taskId: string) => void
  readonly onApprove?: (request: TaskDecisionRequest) => void
  readonly onReject?: (request: TaskDecisionRequest) => void
  readonly onStop?: (request: TaskStopRequest) => void
  /** Optional history rows rendered under the panel so past tasks stay reviewable. */
  readonly history?: readonly TaskHistoryItem[]
  readonly onSelectHistory?: (item: TaskHistoryItem) => void
  /** Clears the current task view so a fresh task can be started from the rail. */
  readonly onNewTask?: () => void
  readonly newTaskDisabled?: boolean
  /** Injectable id generator for deterministic dedupe tests. */
  readonly createRequestId?: () => string
  /** Optional externally owned hook instance (for hosts that push events live). */
  readonly controller?: UseTaskWorkbenchResult
  /** Feature-flag off mode: only viewing history is allowed; every action is disabled. */
  readonly readOnly?: boolean
  readonly className?: string
}

const TONE_CLASSES: Record<TaskTone, string> = {
  neutral: 'border-border bg-muted text-muted-foreground',
  info: 'border-info-border bg-info-subtle text-info-subtle-foreground',
  success: 'border-success-border bg-success-subtle text-success-subtle-foreground',
  warning: 'border-warning-border bg-warning-subtle text-warning-subtle-foreground',
  danger: 'border-error-border bg-error-subtle text-error-subtle-foreground'
}

type StepStatus = 'pending' | 'running' | 'done' | 'failed'

const STEP_STATUS_CLASSES: Record<StepStatus, string> = {
  pending: 'text-foreground-tertiary',
  running: 'text-info',
  done: 'text-success',
  failed: 'text-error'
}

const STAGE_STATUS_CLASSES: Record<TaskStageState['status'], string> = {
  pending: 'text-foreground-tertiary',
  active: 'text-info',
  done: 'text-success',
  failed: 'text-error',
  skipped: 'text-foreground-tertiary'
}

let fallbackRequestCounter = 0

function generateRequestId(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID()
  fallbackRequestCounter += 1
  return `req-${Date.now().toString(36)}-${fallbackRequestCounter}`
}

/** Compact stroke icons inherit the surrounding semantic color through currentColor. */
function Glyph({ kind, className }: { readonly kind: StepStatus; readonly className?: string }) {
  const common = {
    viewBox: '0 0 16 16',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.6,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
    focusable: 'false' as const,
    className: cx('size-3.5 shrink-0', className)
  }
  switch (kind) {
    case 'done':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6.25" />
          <path d="M5.1 8.2l2 2 3.8-4.3" />
        </svg>
      )
    case 'failed':
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6.25" />
          <path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4" />
        </svg>
      )
    case 'running':
      return (
        <svg {...common} className={cx(common.className, 'motion-safe:animate-spin motion-reduce:animate-none')}>
          <circle cx="8" cy="8" r="6.25" strokeOpacity="0.3" />
          <path d="M14.25 8A6.25 6.25 0 0 0 8 1.75" />
        </svg>
      )
    case 'pending':
    default:
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6.25" />
        </svg>
      )
  }
}

function ShieldIcon({ className }: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={cx('size-4 shrink-0', className)}>
      <path d="M8 1.75l5 2v3.6c0 3-2 5.3-5 6.9-3-1.6-5-3.9-5-6.9v-3.6l5-2z" />
      <path d="M8 5.4v2.8M8 10.6h.01" />
    </svg>
  )
}

function ChevronIcon({ open }: { readonly open: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={cx('size-3.5 shrink-0 text-muted-foreground transition-transform duration-150', open && 'rotate-90')}>
      <path d="M6 3.5L10.5 8 6 12.5" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className="size-4">
      <path d="M8 12.5V3.5M4 7.2L8 3.2l4 4" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false" className="size-3">
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
    </svg>
  )
}

function StateBadge({
  tone,
  children,
  testId,
  stateAttr
}: {
  readonly tone: TaskTone
  readonly children: ReactNode
  readonly testId?: string
  readonly stateAttr?: string
}) {
  const pulsing = stateAttr != null && taskStatePulses(stateAttr as TaskState)
  let indicator: StepStatus | 'pulse' = 'pending'
  if (pulsing) indicator = 'pulse'
  else if (tone === 'success') indicator = 'done'
  else if (tone === 'danger') indicator = 'failed'
  else if (tone === 'warning') indicator = 'pending'
  else if (tone === 'info') indicator = 'running'

  return (
    <span
      data-testid={testId}
      data-state={stateAttr}
      data-tone={tone}
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium',
        TONE_CLASSES[tone]
      )}>
      <span
        data-testid="task-state-indicator"
        data-indicator={indicator}
        aria-hidden="true"
        className={cx(
          'inline-flex shrink-0 items-center',
          indicator === 'pulse' ? undefined : STEP_STATUS_CLASSES[indicator]
        )}>
        {indicator === 'pulse' ? (
          <span className="size-1.5 rounded-full bg-current motion-safe:animate-pulse motion-reduce:animate-none" />
        ) : (
          <Glyph kind={indicator} className="size-3" />
        )}
      </span>
      {children}
    </span>
  )
}

/**
 * Stage rail: the structured "what is happening / what comes next" strip that sits above the
 * conversation. Derived from observed state transitions only (see `deriveTaskStages`).
 */
function StageRail({ stages, attempt }: { readonly stages: readonly TaskStageState[]; readonly attempt?: number }) {
  const current = stages.find(
    (entry) => entry.status === 'active' || entry.status === 'failed' || entry.status === 'skipped'
  )
  return (
    <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-1">
      <ol
        aria-label="任务阶段"
        data-testid="task-stage-rail"
        className="oad-tw-stage-rail flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1 text-xs">
        {stages.map(({ stage, status }) => (
          <li
            key={stage.id}
            data-stage={stage.id}
            data-stage-status={status}
            title={stage.hint}
            className={cx(
              'inline-flex min-w-0 items-center gap-1 rounded-full px-2 py-0.5',
              STAGE_STATUS_CLASSES[status]
            )}>
            <Glyph
              kind={
                status === 'done'
                  ? 'done'
                  : status === 'failed'
                    ? 'failed'
                    : status === 'active'
                      ? 'running'
                      : 'pending'
              }
              className="size-3"
            />
            <span className="truncate">{stage.label}</span>
          </li>
        ))}
      </ol>
      {current ? (
        <p data-testid="task-stage-hint" className="text-xs text-muted-foreground">
          当前阶段：{current.stage.label} · {current.stage.hint}
          {attempt && attempt > 1 ? `（第 ${attempt} 次尝试）` : ''}
        </p>
      ) : null}
    </div>
  )
}

function stepStatus(entry: TaskTimelineEntry, isCurrent: boolean): StepStatus {
  if (entry.tone === 'danger') return 'failed'
  if (entry.tone === 'success') return 'done'
  if (isCurrent && (entry.tone === 'info' || entry.tone === 'warning')) return 'running'
  return 'pending'
}

function TimelineStep({
  entry,
  isCurrent,
  compact
}: {
  readonly entry: TaskTimelineEntry
  readonly isCurrent: boolean
  readonly compact: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const detailId = useId()
  const status = stepStatus(entry, isCurrent)
  return (
    <li
      data-seq={entry.seq}
      data-category={entry.category}
      data-tone={entry.tone}
      data-step-status={status}
      data-current={isCurrent ? 'true' : undefined}
      className={cx('min-w-0 rounded-lg', isCurrent && 'bg-accent/40')}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? detailId : undefined}
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-foreground transition-colors duration-150 hover:bg-accent hover:text-accent-foreground">
        <span className={cx('inline-flex shrink-0 items-center', STEP_STATUS_CLASSES[status])}>
          <Glyph kind={status} />
        </span>
        <span className="shrink-0 font-mono text-muted-foreground">#{entry.seq}</span>
        <span className="shrink-0 font-medium">{entry.label}</span>
        {compact ? null : (
          <span className="min-w-0 flex-1 truncate text-muted-foreground" title={entry.summary}>
            {entry.summary}
          </span>
        )}
      </button>
      {expanded ? (
        <dl
          id={detailId}
          className="oad-tw-enter mr-2 mb-1 ml-7 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded-lg border border-border-subtle bg-background-subtle px-2.5 py-2 text-xs text-muted-foreground">
          <dt className="font-medium">时间</dt>
          <dd className="font-mono break-all">{entry.timestamp}</dd>
          <dt className="font-medium">事件</dt>
          <dd className="font-mono break-all">{entry.type}</dd>
          <dt className="font-medium">编号</dt>
          <dd className="font-mono break-all">{entry.eventId}</dd>
          <dt className="font-medium">类别</dt>
          <dd className="font-mono break-all">{entry.category}</dd>
          {compact ? (
            <>
              <dt className="font-medium">摘要</dt>
              <dd className="break-all">{entry.summary}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
    </li>
  )
}

function TimelineLedger({
  entries,
  task
}: {
  readonly entries: readonly TaskTimelineEntry[]
  readonly task: TaskRecord | null
}) {
  const [open, setOpen] = useState(true)
  const [compact, setCompact] = useState(false)
  const listId = useId()
  const duration = timelineDurationMs(entries)
  const stateLabel = task ? TASK_STATE_LABELS[task.state] : '尚未开始'
  const isTerminal = task ? isTerminalTaskState(task.state) : false

  return (
    <section aria-label="事件时间线" className="flex min-w-0 flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="text-sm font-semibold">
          <button
            type="button"
            data-testid="task-timeline-toggle"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            onClick={() => setOpen((value) => !value)}
            className="inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-foreground transition-colors duration-150 hover:bg-accent hover:text-accent-foreground">
            <ChevronIcon open={open} />
            <span>执行过程</span>
          </button>
        </h3>
        <p
          data-testid="task-timeline-summary"
          className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span>{entries.length} 步</span>
          <span aria-hidden="true">·</span>
          <span>{stateLabel}</span>
          {duration != null ? (
            <>
              <span aria-hidden="true">·</span>
              <span data-testid="task-timeline-duration">耗时 {formatDurationMs(duration)}</span>
            </>
          ) : null}
        </p>
        <button
          type="button"
          data-testid="task-timeline-density"
          aria-pressed={compact}
          aria-label={compact ? '显示每步摘要' : '精简每步显示'}
          onClick={() => setCompact((value) => !value)}
          className="ml-auto rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-accent-foreground">
          {compact ? '详细' : '精简'}
        </button>
      </div>
      {entries.length === 0 ? (
        <p className="px-1.5 text-xs text-muted-foreground">暂无事件</p>
      ) : open ? (
        <ol
          id={listId}
          data-testid="task-timeline"
          className="flex max-h-80 min-w-0 flex-col gap-0.5 overflow-y-auto rounded-xl border border-border-subtle bg-card p-1.5 text-xs">
          {entries.map((entry, index) => (
            <TimelineStep
              key={entry.eventId}
              entry={entry}
              compact={compact}
              isCurrent={index === entries.length - 1 && !isTerminal}
            />
          ))}
        </ol>
      ) : null}
    </section>
  )
}

type DiffLineKind = 'add' | 'remove' | 'hunk' | 'meta' | 'context'

function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith('+++') || line.startsWith('---')) return 'meta'
  if (line.startsWith('@@')) return 'hunk'
  if (line.startsWith('+')) return 'add'
  if (line.startsWith('-')) return 'remove'
  return 'context'
}

const DIFF_LINE_CLASSES: Record<DiffLineKind, string> = {
  add: 'bg-success-subtle text-success-subtle-foreground',
  remove: 'bg-error-subtle text-error-subtle-foreground',
  hunk: 'text-info-subtle-foreground',
  meta: 'text-muted-foreground',
  context: 'text-foreground'
}

function ApprovalCard({
  targetRoot,
  approval,
  restartRevalidation = false,
  readOnly = false,
  onApprove,
  onReject,
  approveButtonRef
}: {
  readonly targetRoot?: string
  readonly approval: TaskApprovalRequest
  readonly restartRevalidation?: boolean
  readonly readOnly?: boolean
  readonly onApprove: () => void
  readonly onReject: () => void
  readonly approveButtonRef: RefObject<HTMLButtonElement | null>
}) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(true)
  const detailId = useId()
  const diffLines = approval.diff ? approval.diff.split(/\r?\n/) : []
  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-label="写入审批"
      data-testid="approval-dialog"
      data-approval-id={approval.approvalId}
      data-tone="warning"
      className="flex min-w-0 flex-col rounded-2xl border border-warning-border bg-card text-sm text-card-foreground shadow-sm">
      <header className="flex items-start gap-3 rounded-t-2xl border-b border-warning-border bg-warning-subtle px-4 py-3 text-warning-subtle-foreground">
        <ShieldIcon className="mt-0.5" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-sm font-semibold break-all">
            写入审批：<span className="font-mono">{approval.targetPath}</span>
          </h3>
          <p className="text-xs leading-relaxed">
            批准前不会写入任何文件。请核对目标路径、拟写入内容、差异与来源文件后再决定。
          </p>
        </div>
      </header>

      <div className="flex min-w-0 flex-col gap-3 px-4 py-3">
        {restartRevalidation ? (
          <p
            data-testid="approval-restart-notice"
            role="status"
            className="rounded-xl border border-warning-border bg-warning-subtle px-3 py-2 text-xs leading-relaxed text-warning-subtle-foreground">
            应用重启后已重新核对磁盘与来源文件，旧批准已失效。请重新核对下方差异与哈希后再批准。
          </p>
        ) : null}
        {targetRoot && (
          <code data-testid="approval-target-root" className="text-xs break-all">
            {targetRoot}
          </code>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={expanded}
          aria-controls={detailId}
          data-testid="tw-review-toggle"
          onClick={() => setExpanded((value) => !value)}>
          {expanded ? <PanelRightClose className="size-4" /> : <PanelRightOpen className="size-4" />}
          {t('task_workbench.review')} · {approval.sources.length}
        </Button>
        <aside
          hidden={!expanded}
          id={detailId}
          className="oad-tw-review"
          data-testid="tw-review"
          aria-label={t('task_workbench.review')}>
          <div className="flex min-w-0 flex-col gap-3">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
              <dt className="font-medium text-muted-foreground">目标路径</dt>
              <dd data-testid="approval-target-path" className="min-w-0 font-mono break-all">
                {approval.targetPath}
              </dd>
              <dt className="font-medium text-muted-foreground">目标状态</dt>
              <dd data-testid="approval-base">
                {approval.baseHash ? `已有目标（基线 SHA-256 ${shortHash(approval.baseHash)}）` : '新建'}
              </dd>
              <dt className="font-medium text-muted-foreground">候选哈希</dt>
              <dd data-testid="approval-candidate-hash" className="font-mono" title={approval.candidateHash}>
                {shortHash(approval.candidateHash)}
              </dd>
            </dl>

            <div className="flex min-w-0 flex-col gap-1">
              <h4 className="text-xs font-semibold text-muted-foreground">拟写入内容</h4>
              <pre
                data-testid="approval-content"
                className="max-h-56 overflow-auto rounded-xl border border-border-subtle bg-muted p-3 font-mono text-xs leading-5 whitespace-pre-wrap text-foreground">
                {approval.candidateContent}
              </pre>
            </div>

            <div className="flex min-w-0 flex-col gap-1">
              <h4 className="text-xs font-semibold text-muted-foreground">统一差异</h4>
              <pre
                data-testid="approval-diff"
                className="max-h-56 overflow-auto rounded-xl border border-border-subtle bg-muted py-1 font-mono text-xs leading-5 text-foreground">
                <code className="block min-w-max">
                  {diffLines.length === 0 ? (
                    <span className="block px-3 text-muted-foreground">无差异</span>
                  ) : (
                    diffLines.map((line, index) => {
                      const kind = classifyDiffLine(line)
                      return (
                        <span
                          key={`${index}:${line}`}
                          data-diff-kind={kind}
                          className={cx('block px-3', DIFF_LINE_CLASSES[kind])}>
                          {line.length > 0 ? line : ' '}
                        </span>
                      )
                    })
                  )}
                </code>
              </pre>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <h4 className="text-xs font-semibold text-muted-foreground">来源文件</h4>
              <ul aria-label="来源文件" data-testid="approval-sources" className="flex flex-wrap gap-1.5 text-xs">
                {approval.sources.map((source) => (
                  <li
                    key={`${source.name}:${source.sha256}`}
                    data-source-name={source.name}
                    className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-1 text-secondary-foreground">
                    <span className="min-w-0 font-medium break-all">{source.name}</span>
                    <code className="shrink-0 font-mono text-muted-foreground" title={source.sha256}>
                      {shortHash(source.sha256)}
                    </code>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </aside>
      </div>

      <footer className="sticky bottom-0 flex items-center justify-end gap-2 rounded-b-2xl border-t border-border-subtle bg-card px-4 py-3">
        {readOnly ? (
          <span className="mr-auto text-xs text-muted-foreground">只读历史：功能开关已关闭，不能写入。</span>
        ) : null}
        <Button ref={approveButtonRef} type="button" aria-label="批准写入" onClick={onApprove} disabled={readOnly}>
          批准
        </Button>
        <Button type="button" variant="outline" aria-label="拒绝写入" onClick={onReject} disabled={readOnly}>
          拒绝
        </Button>
      </footer>
    </section>
  )
}

function TaskErrorSection({ task }: { readonly task: TaskRecord }) {
  if (task.error) {
    const copy = errorCopyFor(task.error.code)
    const alert = task.state === 'failed' || task.state === 'rejected'
    const tone = taskStateTone(task.state)
    return (
      <section
        role={alert ? 'alert' : 'status'}
        aria-label="任务错误"
        data-testid="task-error"
        data-error-code={task.error.code}
        data-state={task.state}
        data-tone={tone}
        className={cx('oad-tw-enter flex min-w-0 flex-col gap-1.5 rounded-2xl border p-4 text-sm', TONE_CLASSES[tone])}>
        <div className="flex items-center gap-2">
          <Glyph kind={tone === 'danger' ? 'failed' : 'pending'} className="size-4" />
          <h3 className="font-semibold">{copy.title}</h3>
        </div>
        <p data-testid="task-error-message" className="text-xs break-all">
          详细信息：{task.error.message}
        </p>
        <p data-testid="task-error-hint" className="text-xs">
          恢复建议：{copy.hint}
        </p>
        {task.error.retryable ? (
          <p
            data-testid="task-error-retryable"
            className="w-fit rounded-full border border-current px-2 py-0.5 text-xs font-medium">
            该错误可重试。
          </p>
        ) : null}
      </section>
    )
  }

  // Terminal states without an error record still need distinct copy + tone.
  let title = ''
  let detail = ''
  let tone: TaskTone = 'neutral'
  switch (task.state) {
    case 'rejected':
      title = '已拒绝写入'
      detail = '你已拒绝本次写入，目标文件未被修改。'
      tone = 'warning'
      break
    case 'cancelled':
      title = '已取消'
      detail = '任务已被你停止，没有写入或提交任何更改。'
      tone = 'neutral'
      break
    case 'interrupted':
      title = '已中断'
      detail = '应用退出或进程中断导致任务未完成，请先核对目标目录，再重新发送任务。'
      tone = 'warning'
      break
    case 'failed':
      title = '失败'
      detail = '任务失败，未产生可交付的结果。'
      tone = 'danger'
      break
    case 'succeeded':
    default:
      return null
  }
  return (
    <section
      role={task.state === 'failed' ? 'alert' : 'status'}
      aria-label="任务结果"
      data-testid="task-result"
      data-state={task.state}
      data-tone={tone}
      className={cx('oad-tw-enter flex min-w-0 flex-col gap-1.5 rounded-2xl border p-4 text-sm', TONE_CLASSES[tone])}>
      <div className="flex items-center gap-2">
        <Glyph kind={tone === 'danger' ? 'failed' : 'pending'} className="size-4" />
        <h3 className="font-semibold">{title}</h3>
      </div>
      <p className="text-xs leading-relaxed">{detail}</p>
    </section>
  )
}

function ArtifactSection({
  task,
  onOpenArtifact,
  targetRoot
}: Pick<TaskWorkbenchPanelProps, 'onOpenArtifact' | 'targetRoot'> & { readonly task: TaskRecord }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(true)
  if (task.state !== 'succeeded' || !task.artifact) return null
  const artifact = task.artifact
  const href = resolveArtifactHref(artifact.path)
  return (
    <section
      aria-label="产物"
      data-testid="task-artifact"
      className="flex min-w-0 flex-col gap-2 rounded-2xl border border-success-border bg-success-subtle p-4 text-sm text-success-subtle-foreground">
      <div className="flex items-center gap-2">
        <Glyph kind="done" className="size-4 text-success" />
        <h3 className="font-semibold">产物已通过校验并写入</h3>
      </div>
      <p className="text-xs">
        <span data-testid="artifact-name" className="font-medium">
          {artifact.name}
        </span>
        {' · '}
        {formatBytes(artifact.bytes)}
      </p>
      {onOpenArtifact && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="tw-report-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}>
          <FileCheck2 className="size-4" />
          {t('task_workbench.report')}
        </Button>
      )}
      <aside hidden={!expanded} className="oad-tw-review" aria-label={t('task_workbench.report')}>
        {targetRoot && (
          <p className="mb-2 font-mono text-xs break-all" data-testid="artifact-root">
            {targetRoot}
          </p>
        )}
        <p className="text-xs">
          SHA-256：
          <code
            data-testid="artifact-sha256"
            title={`完整 SHA-256：${artifact.sha256}`}
            aria-label={`完整 SHA-256：${artifact.sha256}`}
            className="font-mono">
            {shortHash(artifact.sha256)}
          </code>
        </p>
      </aside>
      {onOpenArtifact ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="artifact-link"
          className="w-fit"
          onClick={() => onOpenArtifact(task.id)}>
          打开报告 <ArrowUpRight className="size-4" />
        </Button>
      ) : href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer noopener"
          aria-label="打开报告"
          data-testid="artifact-link"
          className="inline-flex w-fit items-center gap-1 rounded-lg border border-success-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors duration-150 hover:bg-accent hover:text-accent-foreground">
          打开报告
        </a>
      ) : (
        <span data-testid="artifact-link-unavailable" className="text-xs break-all">
          无法打开报告：路径不受支持（{artifact.path}）
        </span>
      )}
    </section>
  )
}

interface EmptyStateSuggestion {
  readonly id: string
  readonly label: string
  readonly prompt: string
  readonly testId?: string
}

function EmptyState({
  readOnly,
  suggestions,
  onPick
}: {
  readonly readOnly: boolean
  readonly suggestions: readonly EmptyStateSuggestion[]
  readonly onPick: (prompt: string) => void
}) {
  return (
    <div data-testid="task-empty" className="oad-tw-empty flex flex-col items-center gap-1.5 px-4 py-10 text-center">
      <Files aria-hidden="true" strokeWidth={1.1} className="mb-2 size-10 text-muted-foreground" />
      <h3 className="text-lg font-semibold tracking-tight text-foreground">开始一个新任务</h3>
      <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
        在下方输入要生成或整理的 Markdown 报告，执行过程与写入审批会按顺序显示在这里。
      </p>
      {!readOnly && suggestions.length > 0 ? (
        <div role="group" aria-label="任务建议" className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {suggestions.map((suggestion) => (
            <Button
              key={suggestion.id}
              type="button"
              variant="outline"
              size="sm"
              data-testid={suggestion.testId}
              className="oad-tw-suggestion max-w-full whitespace-normal"
              onClick={() => onPick(suggestion.prompt)}>
              {suggestion.label}
              <ArrowUpRight className="size-4 shrink-0" />
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * Embeddable Task Workbench panel (A04 / A06). Drives everything from TaskEvent streams via
 * `useTaskWorkbench`, so it works offline with the replay stub and needs no main-process IPC.
 */
export function TaskWorkbenchPanel({
  initialTask = null,
  initialEvents,
  runtime = 'hermes',
  model = 'deepseek-v4.1-flash',
  sessionId,
  workspaceId,
  insertTemplateRef,
  onSubmit,
  targetRoot,
  taskPrompt,
  dataDestination,
  busy = false,
  onOpenArtifact,
  onApprove,
  onReject,
  onStop,
  history,
  onSelectHistory,
  onNewTask,
  newTaskDisabled = false,
  createRequestId,
  controller,
  readOnly = false,
  className
}: TaskWorkbenchPanelProps) {
  const { t } = useTranslation()
  const [historyOpen, setHistoryOpen] = useState(true)
  const internal = useTaskWorkbench({ initialTask, initialEvents })
  const api = controller ?? internal
  const { task, timeline, pendingApproval, pendingApprovalReason, isTerminal, bufferedSeqs, events } = api

  const inputId = useId()
  const [prompt, setPrompt] = useState('')
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null)
  const [atBottom, setAtBottom] = useState(true)
  const activeRequestIdRef = useRef<string | null>(null)
  const sendingRef = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const streamRef = useRef<HTMLDivElement | null>(null)
  const composingRef = useRef(false)

  useEffect(() => {
    if (task && isTerminal) activeRequestIdRef.current = null
  }, [task, isTerminal])

  // Auto-grow the composer up to a comfortable ceiling; jsdom reports scrollHeight 0 so skip there.
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const next = el.scrollHeight
    if (next > 0) el.style.height = `${Math.min(next, 192)}px`
  }, [prompt])

  const taskInProgress = task != null && !isTerminal
  const stopDisabled =
    busy || readOnly || !task || isTerminal || task.state === 'cancelling' || task.state === 'committing'

  const stageView = useMemo(() => deriveTaskStages(task, events ?? []), [task, events])

  const suggestions = useMemo<readonly EmptyStateSuggestion[]>(
    () => [
      {
        id: 'template',
        label: '按来源汇总未完成事项',
        prompt: t('task_workbench.template'),
        testId: 'tw-template'
      },
      ...TASK_SUGGESTIONS.map((suggestion) => ({
        id: suggestion.id,
        label: suggestion.label,
        prompt: suggestion.prompt
      }))
    ],
    [t]
  )

  // Follow the stream while the reader has not scrolled away (ChatGPT-style auto-follow).
  useEffect(() => {
    const el = streamRef.current
    if (!el || !atBottom) return
    try {
      el.scrollTo({ top: el.scrollHeight })
    } catch {
      // jsdom and older engines may not implement scrollTo; the stream simply stays put.
    }
  }, [atBottom, timeline.length, pendingApproval?.approvalId])

  const handleStreamScroll = () => {
    const el = streamRef.current
    if (!el) return
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 32)
  }

  const scrollToBottom = () => {
    const el = streamRef.current
    if (!el) return
    try {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    } catch {
      // ignore
    }
    setAtBottom(true)
  }

  const handleSubmit = async () => {
    if (readOnly || busy || sendingRef.current || activeRequestIdRef.current) return
    const text = prompt.trim()
    if (!text || taskInProgress) return
    const requestId = createRequestId ? createRequestId() : generateRequestId()
    sendingRef.current = true
    try {
      const result = onSubmit?.({
        requestId,
        sessionId: sessionId ?? task?.sessionId ?? 'local-session',
        workspaceId: workspaceId ?? task?.workspaceId ?? 'local-workspace',
        runtime,
        model,
        prompt: text
      })
      if (result && !(await result)) return
      if (!result) activeRequestIdRef.current = requestId
      setPrompt((previous) => (previous === prompt ? '' : previous))
    } finally {
      sendingRef.current = false
    }
  }

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) return
    // IME composition confirms candidates with Enter; never submit mid-composition.
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void handleSubmit()
  }

  useImperativeHandle(
    insertTemplateRef,
    () => (text: string) => {
      setPrompt((current) => (current.trim() ? current + '\n' + text : text))
      textareaRef.current?.focus()
    },
    []
  )

  const applySuggestion = (text: string) => {
    setPrompt(text)
    textareaRef.current?.focus()
  }

  const handleApprove = () => {
    if (!task || !pendingApproval) return
    api.decideApproval(pendingApproval.approvalId, true)
    onApprove?.({
      taskId: task.id,
      expectedRevision: task.revision,
      approvalId: pendingApproval.approvalId
    })
  }

  const handleReject = () => {
    if (!task || !pendingApproval) return
    api.decideApproval(pendingApproval.approvalId, false)
    onReject?.({
      taskId: task.id,
      expectedRevision: task.revision,
      approvalId: pendingApproval.approvalId
    })
  }

  const handleStop = () => {
    if (!task || isTerminal || task.state === 'cancelling') return
    onStop?.({ taskId: task.id, expectedRevision: task.revision })
  }

  const handleSelectHistory = (item: TaskHistoryItem) => {
    setSelectedHistoryId(item.id)
    onSelectHistory?.(item)
  }

  const approveButtonRef = useRef<HTMLButtonElement | null>(null)
  const approvalId = pendingApproval?.approvalId ?? null
  useEffect(() => {
    // Move keyboard focus into the approval dialog as soon as it appears.
    if (!approvalId) return
    const button = approveButtonRef.current
    button?.focus({ preventScroll: true })
    const card = button?.closest('[role="dialog"]')
    const stream = streamRef.current
    if (!card || !stream) return
    // Keep the destination visible when the side review moves into the stream.
    const reveal = () => {
      const top = card.getBoundingClientRect().top - stream.getBoundingClientRect().top
      if (top < 0 || top > stream.clientHeight / 3) stream.scrollTop += top - 8
    }
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(stream)
    return () => observer.disconnect()
  }, [approvalId])

  const stateLabel = task ? TASK_STATE_LABELS[task.state] : '尚未开始'
  const stateTone: TaskTone = task ? taskStateTone(task.state) : 'neutral'
  const hasStreamContent = timeline.length > 0 || pendingApproval != null || task != null
  const hasRail = history != null

  // Ctrl+\ toggles the task rail (same binding as agent desktops that keep a task sidebar).
  useEffect(() => {
    if (!hasRail) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.key !== '\\') return
      event.preventDefault()
      setHistoryOpen((value) => !value)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [hasRail])

  return (
    <div
      data-testid="task-workbench"
      data-readonly={readOnly ? 'true' : 'false'}
      data-rail={hasRail && historyOpen ? 'open' : 'closed'}
      className={cx(
        'oad-tw-shell overflow-hidden rounded-2xl border border-border-subtle bg-background text-foreground',
        className
      )}>
      {hasRail && historyOpen ? (
        <aside className="oad-tw-history-pane" aria-label="历史会话" data-testid="task-history-pane">
          <TaskHistoryList
            items={history ?? []}
            onSelect={handleSelectHistory}
            selectedId={controller ? task?.id : selectedHistoryId}
            className="rounded-none border-0 bg-transparent p-2"
            searchable
            groupByTime
            onNewTask={onNewTask}
            newTaskDisabled={newTaskDisabled || readOnly}
          />
        </aside>
      ) : null}

      <div className="oad-tw-main">
        {/* 1. Top bar: rail toggle, title, state pill, stop control and the stage rail */}
        <section
          aria-label="任务进度"
          data-testid="task-progress"
          className="flex min-w-0 flex-col gap-1.5 border-b border-border-subtle px-4 py-2.5">
          <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2">
            {hasRail ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={historyOpen ? '收起任务列表' : '展开任务列表'}
                aria-expanded={historyOpen}
                data-testid="tw-history-toggle"
                onClick={() => setHistoryOpen((value) => !value)}>
                {historyOpen ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
              </Button>
            ) : null}
            <h2 className="text-sm font-semibold tracking-tight">{t('title.task_workbench')}</h2>
            <StateBadge tone={stateTone} testId="task-state" stateAttr={task?.state ?? 'idle'}>
              {stateLabel}
            </StateBadge>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="停止任务"
              data-testid="task-stop"
              disabled={stopDisabled}
              onClick={handleStop}
              className="ml-auto rounded-full">
              <StopIcon />
              停止
            </Button>
          </div>
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-1">
            {task ? (
              <>
                <p role="status" data-testid="task-state-hint" className="text-xs text-muted-foreground">
                  {task.state === 'succeeded' && !task.artifact
                    ? t('task_workbench.empty')
                    : TASK_STATE_HINTS[task.state]}
                </p>
                <p title={task.id} className="truncate text-xs text-foreground-tertiary">
                  {RUNTIME_LABELS[task.runtime] ?? task.runtime} · {task.model} · {task.id.slice(0, 8)}
                </p>
              </>
            ) : (
              <p className="text-xs text-foreground-tertiary">尚未发送任务。</p>
            )}
            {bufferedSeqs.length > 0 ? (
              <p
                data-testid="task-gap"
                role="status"
                className="w-fit rounded-lg border border-warning-border bg-warning-subtle px-2 py-1 text-xs text-warning-subtle-foreground">
                事件序号不连续，已暂存乱序事件 #{bufferedSeqs.join(', #')}；收到前序事件后会自动续放。
              </p>
            ) : null}
          </div>
          {task ? <StageRail stages={stageView.stages} attempt={task.attempt} /> : null}
        </section>

        {/* 2. Centered conversation column */}
        <div className="oad-tw-stream" ref={streamRef} onScroll={handleStreamScroll}>
          {taskPrompt && (
            <div
              data-testid="tw-prompt"
              className="oad-tw-user-bubble max-w-[85%] self-end rounded-2xl bg-muted px-4 py-2 text-sm break-words whitespace-pre-wrap">
              {taskPrompt}
            </div>
          )}
          {!hasStreamContent ? (
            <EmptyState readOnly={readOnly} suggestions={suggestions} onPick={applySuggestion} />
          ) : null}

          {(hasStreamContent || !controller) && (
            <TimelineLedger key={`timeline:${task?.id ?? 'empty'}`} entries={timeline} task={task} />
          )}

          {pendingApproval && task ? (
            <ApprovalCard
              key={pendingApproval.approvalId}
              targetRoot={targetRoot}
              approval={pendingApproval}
              restartRevalidation={pendingApprovalReason === 'restart_revalidation'}
              readOnly={readOnly}
              onApprove={handleApprove}
              onReject={handleReject}
              approveButtonRef={approveButtonRef}
            />
          ) : null}

          {task && isTerminalTaskState(task.state) ? <TaskErrorSection task={task} /> : null}

          {task ? (
            <ArtifactSection
              key={`artifact:${task.id}`}
              task={task}
              targetRoot={targetRoot}
              onOpenArtifact={onOpenArtifact}
            />
          ) : null}
          {taskPrompt && isTerminal && !readOnly && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!!prompt}
              className="w-fit"
              onClick={() => {
                setPrompt(taskPrompt)
                textareaRef.current?.focus()
              }}>
              <RotateCcw className="size-4" />
              {t('task_workbench.again')}
            </Button>
          )}
        </div>

        {!atBottom && hasStreamContent ? (
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label="滚动到底部"
            data-testid="task-scroll-bottom"
            onClick={scrollToBottom}
            className="oad-tw-scroll-bottom rounded-full">
            <ArrowDown className="size-4" />
          </Button>
        ) : null}

        {/* 3. Bottom composer card */}
        <section aria-label="任务入口" className="oad-tw-composer-dock">
          <div className="oad-tw-composer-shell">
            <form
              className="oad-tw-composer flex min-w-0 flex-col gap-2 rounded-3xl border border-border bg-card p-3 text-card-foreground shadow-sm"
              onSubmit={(event) => {
                event.preventDefault()
                void handleSubmit()
              }}>
              <label htmlFor={inputId} className="sr-only">
                任务内容
              </label>
              <textarea
                ref={textareaRef}
                id={inputId}
                aria-label="任务内容"
                rows={1}
                className="max-h-48 min-h-10 w-full resize-none bg-transparent px-1 py-1 text-sm leading-relaxed text-foreground placeholder:text-foreground-tertiary"
                placeholder={readOnly ? '只读历史模式：请选择历史任务查看' : '描述要生成或整理的 Markdown 报告…'}
                value={prompt}
                disabled={readOnly}
                onChange={(event) => setPrompt(event.target.value)}
                onKeyDown={handleComposerKeyDown}
                onCompositionStart={() => {
                  composingRef.current = true
                }}
                onCompositionEnd={() => {
                  composingRef.current = false
                }}
              />
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
                <div
                  data-testid="runtime-info"
                  className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-muted px-2 py-0.5">
                    运行时：
                    <strong data-testid="runtime-label" className="font-medium text-foreground">
                      {RUNTIME_LABELS[runtime] ?? runtime}
                    </strong>
                  </span>
                  <span className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-muted px-2 py-0.5">
                    模型：
                    <strong data-testid="model-label" className="font-medium text-foreground">
                      {model}
                    </strong>
                  </span>
                </div>
                <p data-testid="data-destination" className="min-w-0 text-xs break-words text-foreground-tertiary">
                  数据去向：{dataDestination ?? TASK_DATA_DESTINATION_NOTICE}
                </p>
                <div className="ml-auto flex shrink-0 items-center gap-2">
                  {taskInProgress ? (
                    <span className="hidden text-xs text-foreground-tertiary xl:inline">执行中，可在上方停止</span>
                  ) : (
                    <span className="hidden text-xs text-foreground-tertiary xl:inline">
                      Enter 发送 · Shift+Enter 换行
                    </span>
                  )}
                  <Button
                    type="submit"
                    size="icon"
                    aria-label="发送任务"
                    data-testid="task-send"
                    disabled={readOnly || busy || prompt.trim().length === 0 || taskInProgress}
                    className="rounded-full">
                    <SendIcon />
                  </Button>
                </div>
              </div>
            </form>
          </div>
        </section>
      </div>
    </div>
  )
}
