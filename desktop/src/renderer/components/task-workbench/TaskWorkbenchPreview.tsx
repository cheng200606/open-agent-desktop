import { useMemo } from 'react'

import type { TaskCreateRequest, TaskDecisionRequest, TaskRuntimeId, TaskStopRequest } from '@shared/ai/taskWorkbench'
import { buildReplayEvents, replayInitialRecord, type ReplayScenarioName } from '@shared/ai/taskWorkbenchReplay'

import type { TaskHistoryItem } from './TaskHistoryList'
import { TaskWorkbenchPanel } from './TaskWorkbenchPanel'

export interface TaskWorkbenchPreviewProps {
  /** Replay scenario from the offline stub; defaults to the happy path. */
  readonly scenario?: ReplayScenarioName
  readonly runtime?: TaskRuntimeId
  readonly model?: string
  readonly onSubmit?: (request: TaskCreateRequest) => void
  readonly onApprove?: (request: TaskDecisionRequest) => void
  readonly onReject?: (request: TaskDecisionRequest) => void
  readonly onStop?: (request: TaskStopRequest) => void
  readonly history?: readonly TaskHistoryItem[]
  readonly onSelectHistory?: (item: TaskHistoryItem) => void
  readonly className?: string
}

/**
 * Pure presentation entry: renders the workbench from deterministic offline replay events
 * (no IPC, no filesystem) so the UI can be shown and verified standalone.
 */
export function TaskWorkbenchPreview({
  scenario = 'happy',
  runtime = 'hermes',
  model = 'deepseek-v4.1-flash',
  onSubmit,
  onApprove,
  onReject,
  onStop,
  history,
  onSelectHistory,
  className
}: TaskWorkbenchPreviewProps) {
  const input = useMemo(() => ({ scenario, runtime, model }), [scenario, runtime, model])
  const initialEvents = useMemo(() => buildReplayEvents(input), [input])
  const initialTask = useMemo(() => replayInitialRecord(input), [input])

  return (
    <TaskWorkbenchPanel
      key={`${scenario}:${runtime}:${model}`}
      initialTask={initialTask}
      initialEvents={initialEvents}
      runtime={runtime}
      model={model}
      onSubmit={onSubmit}
      onApprove={onApprove}
      onReject={onReject}
      onStop={onStop}
      history={history}
      onSelectHistory={onSelectHistory}
      className={className}
    />
  )
}
