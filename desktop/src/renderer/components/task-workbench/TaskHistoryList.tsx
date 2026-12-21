import type { TaskFailureCode, TaskRecord, TaskRuntimeId, TaskState } from '@shared/ai/taskWorkbench'

import { RUNTIME_LABELS, TASK_STATE_LABELS, cx, errorCopyFor, formatTaskTime, shortHash, taskStateTone } from './copy'

export interface TaskHistoryItem {
  readonly id: string
  readonly prompt?: string
  readonly state: TaskState
  readonly runtime: TaskRuntimeId
  readonly model: string
  readonly updatedAt: string
  readonly artifactName?: string
  readonly artifactSha256?: string
  readonly errorCode?: TaskFailureCode
}

export interface TaskHistoryListProps {
  readonly items: readonly TaskHistoryItem[]
  readonly onSelect?: (item: TaskHistoryItem) => void
  readonly emptyText?: string
  /** Row id rendered as the selected conversation, if any. */
  readonly selectedId?: string | null
  readonly className?: string
}

/** Convenience adapter so hosts can pass persisted TaskRecord rows directly into the history list. */
export function toTaskHistoryItem(task: TaskRecord, prompt?: string): TaskHistoryItem {
  return {
    id: task.id,
    ...(prompt != null ? { prompt } : {}),
    state: task.state,
    runtime: task.runtime,
    model: task.model,
    updatedAt: task.updatedAt,
    ...(task.state === 'succeeded' && task.artifact ? { artifactName: task.artifact.name, artifactSha256: task.artifact.sha256 } : {}),
    ...(task.error ? { errorCode: task.error.code } : {})
  }
}

const TONE_CLASSES: Record<string, string> = {
  neutral: 'border-border bg-muted text-muted-foreground',
  info: 'border-info-border bg-info-subtle text-info-subtle-foreground',
  success: 'border-success-border bg-success-subtle text-success-subtle-foreground',
  warning: 'border-warning-border bg-warning-subtle text-warning-subtle-foreground',
  danger: 'border-error-border bg-error-subtle text-error-subtle-foreground'
}

const DOT_CLASSES: Record<string, string> = {
  neutral: 'bg-foreground-tertiary',
  info: 'bg-info',
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-error'
}

function HistoryRowContent({ item }: { item: TaskHistoryItem }) {
  const error = item.errorCode ? errorCopyFor(item.errorCode) : null
  const tone = taskStateTone(item.state)
  const title = item.prompt?.trim() || item.id
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-left">
      <div className="flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className={cx('size-1.5 shrink-0 rounded-full', DOT_CLASSES[tone])} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground" title={title}>
          {title}
        </span>
        <span
          data-testid="history-state"
          data-state={item.state}
          data-tone={tone}
          className={cx(
            'inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium',
            TONE_CLASSES[tone]
          )}>
          {TASK_STATE_LABELS[item.state]}
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">
          {RUNTIME_LABELS[item.runtime] ?? item.runtime} · {item.model}
        </span>
        <span aria-hidden="true" className="shrink-0">
          ·
        </span>
        <span className="shrink-0 font-mono text-foreground-tertiary" title={item.updatedAt}>
          {formatTaskTime(item.updatedAt)}
        </span>
      </div>
      {item.artifactName ? (
        <div className="min-w-0 truncate text-xs text-muted-foreground">
          产物：{item.artifactName}
          {item.artifactSha256 ? `（${shortHash(item.artifactSha256)}）` : ''}
        </div>
      ) : null}
      {error && (item.state === 'failed' || item.state === 'rejected') ? (
        <div className="min-w-0 truncate text-xs text-error">失败原因：{error.title}</div>
      ) : null}
    </div>
  )
}

/**
 * Historical task list so finished tasks stay reviewable (A04 "历史可重看") without depending
 * on the current task panel state.
 */
export function TaskHistoryList({
  items,
  onSelect,
  emptyText = '暂无历史任务',
  selectedId = null,
  className
}: TaskHistoryListProps) {
  return (
    <section
      aria-label="历史任务"
      data-testid="task-history"
      className={cx('flex min-w-0 flex-col gap-1.5 rounded-xl border border-border-subtle p-2', className)}>
      <h3 className="px-1.5 pt-1 text-xs font-semibold tracking-wide text-foreground-tertiary">历史任务</h3>
      {items.length === 0 ? (
        <p className="px-1.5 pb-1 text-xs text-foreground-tertiary">{emptyText}</p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-0.5">
          {items.map((item) => {
            const selected = selectedId === item.id
            return (
              <li
                key={item.id}
                data-task-id={item.id}
                data-state={item.state}
                data-selected={selected ? 'true' : undefined}
                className="min-w-0">
                {onSelect ? (
                  <button
                    type="button"
                    aria-label={`查看历史任务 ${item.prompt?.trim() || item.id}`}
                    aria-current={selected ? 'true' : undefined}
                    data-selected={selected ? 'true' : undefined}
                    className={cx(
                      'block w-full min-w-0 cursor-pointer rounded-lg px-2.5 py-2 text-left transition-colors duration-150',
                      'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
                      selected && 'bg-sidebar-accent text-sidebar-accent-foreground'
                    )}
                    onClick={() => onSelect(item)}>
                    <HistoryRowContent item={item} />
                  </button>
                ) : (
                  <div
                    data-selected={selected ? 'true' : undefined}
                    className={cx('min-w-0 rounded-lg px-2.5 py-2', selected && 'bg-sidebar-accent')}>
                    <HistoryRowContent item={item} />
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
