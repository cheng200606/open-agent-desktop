/**
 * Phase 2 generic agent task state machine and plan contracts.
 *
 * Independent from the frozen M2 file-task workbench contract. This is the
 * shared vocabulary for a general Agent Runtime: plan -> execute -> reflect ->
 * retry -> complete/pause/cancel.
 */
export type AgentTaskState =
  | 'PENDING'
  | 'PLANNING'
  | 'RUNNING'
  | 'WAITING_FOR_TOOL'
  | 'WAITING_FOR_APPROVAL'
  | 'PAUSED'
  | 'RETRYING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'

export const AGENT_TERMINAL_STATES: readonly AgentTaskState[] = ['COMPLETED', 'FAILED', 'CANCELLED']

export const AGENT_TASK_TRANSITIONS: Readonly<Record<AgentTaskState, readonly AgentTaskState[]>> = {
  PENDING: ['PLANNING', 'RUNNING', 'CANCELLED', 'FAILED'],
  PLANNING: ['RUNNING', 'PAUSED', 'FAILED', 'CANCELLED'],
  RUNNING: ['WAITING_FOR_TOOL', 'WAITING_FOR_APPROVAL', 'PAUSED', 'RETRYING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  WAITING_FOR_TOOL: ['RUNNING', 'WAITING_FOR_APPROVAL', 'RETRYING', 'PAUSED', 'FAILED', 'CANCELLED'],
  WAITING_FOR_APPROVAL: ['RUNNING', 'PAUSED', 'FAILED', 'CANCELLED'],
  PAUSED: ['RUNNING', 'PLANNING', 'CANCELLED', 'FAILED'],
  RETRYING: ['RUNNING', 'PLANNING', 'FAILED', 'CANCELLED', 'PAUSED'],
  COMPLETED: [],
  FAILED: [],
  CANCELLED: []
}

export function isAgentTerminal(state: AgentTaskState): boolean {
  return AGENT_TERMINAL_STATES.includes(state)
}

export function canTransitionAgent(state: AgentTaskState, next: AgentTaskState): boolean {
  return AGENT_TASK_TRANSITIONS[state]?.includes(next) ?? false
}

export interface AgentStep {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly toolName?: string
  readonly status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped'
}

export interface AgentPlan {
  readonly id: string
  readonly goal: string
  readonly steps: readonly AgentStep[]
  readonly createdAt: string
}

export interface AgentTaskRecord {
  readonly backend?: 'local' | 'hermes' | 'model' | 'subagent'
  readonly providerId?: string
  readonly model?: string
  readonly endpointHash?: string
  readonly id: string
  readonly goal: string
  readonly state: AgentTaskState
  readonly plan?: AgentPlan
  readonly attempt: number
  readonly maxAttempts: number
  readonly lastError?: string
  /** Concatenated summaries of successful steps; e.g. the Hermes deliverable draft. */
  readonly result?: string
  /** Number of event log entries already reflected in this snapshot (1-based log index). */
  readonly eventSeq?: number
  readonly createdAt: string
  readonly updatedAt: string
}

export interface AgentTaskEvent {
  readonly type:
    | 'state.changed'
    | 'plan.updated'
    | 'step.updated'
    | 'tool.requested'
    | 'tool.approval.requested'
    | 'retry.scheduled'
    | 'task.error'
  readonly at: string
  readonly from?: AgentTaskState
  readonly to?: AgentTaskState
  readonly stepId?: string
  readonly toolName?: string
  readonly message?: string
  readonly attempt?: number
}

export function createAgentTask(input: {
  readonly id: string
  readonly goal: string
  readonly maxAttempts?: number
  readonly createdAt?: string
}): AgentTaskRecord {
  const now = input.createdAt ?? new Date().toISOString()
  return {
    id: input.id,
    goal: input.goal.trim(),
    state: 'PENDING',
    attempt: 0,
    maxAttempts: Math.max(1, input.maxAttempts ?? 3),
    createdAt: now,
    updatedAt: now
  }
}

/** Applies a valid transition; invalid transitions return the record unchanged. */
export function transitionAgentTask(
  record: AgentTaskRecord,
  next: AgentTaskState,
  at: string = new Date().toISOString(),
  message?: string
): { readonly record: AgentTaskRecord; readonly event?: AgentTaskEvent } {
  if (!canTransitionAgent(record.state, next)) return { record }
  const updated: AgentTaskRecord = {
    ...record,
    state: next,
    updatedAt: at,
    ...(next === 'FAILED' && message ? { lastError: message } : {})
  }
  return {
    record: updated,
    event: {
      type: 'state.changed',
      at,
      from: record.state,
      to: next,
      ...(message ? { message } : {})
    }
  }
}

export function attachAgentPlan(
  record: AgentTaskRecord,
  plan: AgentPlan,
  at: string = new Date().toISOString()
): AgentTaskRecord {
  return { ...record, plan, updatedAt: at }
}

export function updateAgentStep(
  record: AgentTaskRecord,
  stepId: string,
  status: AgentStep['status'],
  at: string = new Date().toISOString()
): { readonly record: AgentTaskRecord; readonly event?: AgentTaskEvent } {
  if (!record.plan) return { record }
  let changed = false
  const steps = record.plan.steps.map((step) => {
    if (step.id !== stepId) return step
    changed = true
    return { ...step, status }
  })
  if (!changed) return { record }
  const updated: AgentTaskRecord = {
    ...record,
    plan: { ...record.plan, steps },
    updatedAt: at
  }
  return {
    record: updated,
    event: { type: 'step.updated', at, stepId, message: status }
  }
}

export function recordAgentAttemptFailure(
  record: AgentTaskRecord,
  error: string,
  at: string = new Date().toISOString()
): AgentTaskRecord {
  return {
    ...record,
    attempt: record.attempt + 1,
    lastError: error,
    updatedAt: at
  }
}

export function canRetryAgent(record: AgentTaskRecord): boolean {
  return !isAgentTerminal(record.state) && record.attempt < record.maxAttempts
}
