import { useCallback, useMemo, useRef, useState } from 'react'

import {
  applyTaskEvent,
  createInitialTaskRecord,
  isTerminalTaskState,
  replayTaskEvents,
  type TaskApprovalRequest,
  type TaskEvent,
  type TaskEventApplyResult,
  type TaskRecord
} from '@shared/ai/taskWorkbench'

import { buildTaskTimeline, type TaskTimelineEntry } from './copy'

export interface UseTaskWorkbenchOptions {
  /** Persisted record to resume from; when omitted it is inferred from the first task.created event. */
  readonly initialTask?: TaskRecord | null
  /** Event log to replay on mount (possibly duplicated / out of order). */
  readonly initialEvents?: readonly TaskEvent[]
}

export interface UseTaskWorkbenchResult {
  readonly task: TaskRecord | null
  /** Unique events that contributed to the current record, sorted by seq. */
  readonly events: readonly TaskEvent[]
  readonly timeline: readonly TaskTimelineEntry[]
  /** Current approval awaiting a decision; hidden after the approvalId was decided. */
  readonly pendingApproval: TaskApprovalRequest | null
  /** Why the current approval was requested (e.g. restart revalidation). */
  readonly pendingApprovalReason: 'restart_revalidation' | null
  /** Local approval decisions keyed by approvalId, so the same request never re-opens. */
  readonly approvalDecisions: Readonly<Record<string, boolean>>
  readonly isTerminal: boolean
  /** Seqs received beyond a gap and buffered until the missing predecessors arrive. */
  readonly bufferedSeqs: readonly number[]
  readonly applyEvent: (event: TaskEvent) => TaskEventApplyResult | null
  readonly applyEvents: (events: readonly TaskEvent[]) => void
  readonly decideApproval: (approvalId: string, approved: boolean) => void
  readonly reset: (options?: UseTaskWorkbenchOptions) => void
}

interface HookState {
  readonly initialTask: TaskRecord | null
  readonly received: readonly TaskEvent[]
  readonly decisions: Readonly<Record<string, boolean>>
}

function initialState(options: UseTaskWorkbenchOptions): HookState {
  return {
    initialTask: options.initialTask ?? null,
    received: options.initialEvents ? [...options.initialEvents] : [],
    decisions: {}
  }
}

function inferInitialRecord(events: readonly TaskEvent[]): TaskRecord | null {
  if (events.length === 0) return null
  const created = events.find(
    (event): event is Extract<TaskEvent, { type: 'task.created' }> => event.type === 'task.created'
  )
  if (created) {
    return createInitialTaskRecord({
      id: created.taskId,
      requestId: created.payload.requestId,
      sessionId: created.payload.sessionId,
      workspaceId: created.payload.workspaceId,
      runtime: created.payload.runtime,
      model: created.payload.model,
      timestamp: created.timestamp
    })
  }
  const first = [...events].sort((a, b) => a.seq - b.seq)[0]
  if (!first) return null
  return createInitialTaskRecord({
    id: first.taskId,
    requestId: '',
    sessionId: '',
    workspaceId: '',
    runtime: 'hermes',
    model: 'deepseek-v4.1-flash',
    timestamp: first.timestamp
  })
}

function deriveTask(state: HookState): TaskRecord | null {
  if (state.received.length === 0) {
    return state.initialTask ? replayTaskEvents(state.initialTask, []) : null
  }
  const initial = state.initialTask ?? inferInitialRecord(state.received)
  return initial ? replayTaskEvents(initial, state.received) : null
}

function mergeReceived(received: readonly TaskEvent[], event: TaskEvent): readonly TaskEvent[] {
  const exists = received.some((item) => item.taskId === event.taskId && item.seq === event.seq)
  if (exists) return received
  return [...received, event]
}

/**
 * Maintains TaskRecord + timeline for the workbench UI.
 *
 * All state transitions go through the pure `applyTaskEvent` / `replayTaskEvents` contract:
 * initial events are replayed once, pushed events are merged into the log and the record is
 * re-derived, so duplicates are ignored, gaps are backfilled as soon as the missing event
 * arrives, and terminal records never move.
 */
export function useTaskWorkbench(options: UseTaskWorkbenchOptions = {}): UseTaskWorkbenchResult {
  const [state, setState] = useState<HookState>(() => initialState(options))
  const stateRef = useRef(state)
  stateRef.current = state

  const commit = useCallback((next: HookState) => {
    stateRef.current = next
    setState(next)
  }, [])

  const task = useMemo(() => deriveTask(state), [state])

  const events = useMemo(() => {
    if (state.received.length === 0 || !task) return []
    const seen = new Set<string>()
    const unique: TaskEvent[] = []
    for (const event of state.received) {
      const key = `${event.taskId}:${event.seq}`
      if (seen.has(key)) continue
      seen.add(key)
      unique.push(event)
    }
    unique.sort((a, b) => a.seq - b.seq)
    return unique.filter((event) => event.taskId === task.id && event.seq <= task.lastSeq)
  }, [state.received, task])

  const timeline = useMemo(() => buildTaskTimeline(events), [events])

  const pendingApproval = useMemo(() => {
    const approval = task?.pendingApproval
    if (!approval) return null
    if (Object.prototype.hasOwnProperty.call(state.decisions, approval.approvalId)) return null
    return approval
  }, [task, state.decisions])

  const pendingApprovalReason = useMemo(() => {
    if (!pendingApproval) return null
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (
        event.type === 'approval.requested' &&
        event.payload.approval.approvalId === pendingApproval.approvalId &&
        event.payload.reason === 'restart_revalidation'
      ) {
        return 'restart_revalidation' as const
      }
    }
    return null
  }, [events, pendingApproval])

  const bufferedSeqs = useMemo(() => {
    if (!task || state.received.length === 0 || isTerminalTaskState(task.state)) return []
    const receivedSeqs = new Set(state.received.filter((event) => event.taskId === task.id).map((event) => event.seq))
    let maxSeq = task.lastSeq
    for (const seq of receivedSeqs) if (seq > maxSeq) maxSeq = seq
    const missing: number[] = []
    for (let seq = task.lastSeq + 1; seq <= maxSeq; seq += 1) {
      if (receivedSeqs.has(seq)) missing.push(seq)
    }
    return missing
  }, [state.received, task])

  const applyEvent = useCallback(
    (event: TaskEvent): TaskEventApplyResult | null => {
      const current = stateRef.current
      const taskNow = deriveTask(current)
      const result = taskNow ? applyTaskEvent(taskNow, event) : null
      if (result && (result.status === 'duplicate' || result.status === 'stale')) return result
      commit({ ...current, received: mergeReceived(current.received, event) })
      return result
    },
    [commit]
  )

  const applyEvents = useCallback(
    (incoming: readonly TaskEvent[]) => {
      const current = stateRef.current
      const taskNow = deriveTask(current)
      if (taskNow && isTerminalTaskState(taskNow.state)) return
      const seen = new Set(current.received.map((event) => event.seq))
      const id = taskNow?.id ?? incoming[0]?.taskId
      const added = incoming.filter((event) => {
        if (event.taskId !== id || seen.has(event.seq) || event.seq <= (taskNow?.lastSeq ?? 0)) return false
        seen.add(event.seq)
        return true
      })
      if (added.length) commit({ ...current, received: [...current.received, ...added] })
    },
    [commit]
  )

  const decideApproval = useCallback(
    (approvalId: string, approved: boolean) => {
      const current = stateRef.current
      if (Object.prototype.hasOwnProperty.call(current.decisions, approvalId)) return
      commit({ ...current, decisions: { ...current.decisions, [approvalId]: approved } })
    },
    [commit]
  )

  const reset = useCallback(
    (next?: UseTaskWorkbenchOptions) => {
      commit(initialState(next ?? {}))
    },
    [commit]
  )

  return {
    task,
    events,
    timeline,
    pendingApproval,
    pendingApprovalReason,
    approvalDecisions: state.decisions,
    isTerminal: task ? isTerminalTaskState(task.state) : false,
    bufferedSeqs,
    applyEvent,
    applyEvents,
    decideApproval,
    reset
  }
}
