/**
 * Phase 2 minimal generic Agent Runtime core.
 *
 * Orchestrates the generic task state machine, a deterministic planner hook,
 * an executor step runner, retry policy and evaluator recording. It is a
 * pure/injectable orchestration layer so it can be unit-tested without
 * Electron and later adapted to real model/tool/planner providers.
 */
import {
  attachAgentPlan,
  canRetryAgent,
  createAgentTask,
  isAgentTerminal,
  recordAgentAttemptFailure,
  transitionAgentTask,
  updateAgentStep,
  type AgentPlan,
  type AgentStep,
  type AgentTaskEvent,
  type AgentTaskRecord,
  type AgentTaskState
} from '@shared/ai/runtime/agentTask'

export type AgentPlanner = (input: {
  readonly signal?: AbortSignal
  readonly goal: string
  readonly attempt: number
}) => Promise<AgentPlan> | AgentPlan

export type AgentStepExecutor = (input: {
  readonly signal?: AbortSignal
  readonly task: AgentTaskRecord
  readonly plan: AgentPlan
  readonly step: AgentStep
  readonly attempt: number
}) => Promise<{ readonly ok: boolean; readonly summary?: string }>

export type AgentReflector = (input: {
  readonly signal?: AbortSignal
  readonly task: AgentTaskRecord
  readonly attempt: number
  readonly error?: string
}) =>
  | Promise<{ readonly shouldRetry: boolean; readonly note?: string }>
  | { readonly shouldRetry: boolean; readonly note?: string }

export interface AgentRuntimeOptions {
  readonly planner: AgentPlanner
  readonly executor: AgentStepExecutor
  readonly reflector?: AgentReflector
  readonly maxAttempts?: number
  readonly now?: () => string
  readonly generateTaskId?: () => string
  /** Optional cancellation signal; checked between plan/step boundaries. */
  readonly signal?: AbortSignal
  readonly onEvent?: (event: AgentTaskEvent, task?: AgentTaskRecord) => void
  readonly onTaskChange?: (task: AgentTaskRecord) => void
  /** Optional durable store; when provided every task update is persisted. */
  readonly store?: {
    create(task: AgentTaskRecord): unknown
    save(task: AgentTaskRecord): unknown
    appendEvent(taskId: string, event: AgentTaskEvent): void
  }
}

export interface AgentRunResult {
  readonly task: AgentTaskRecord
  readonly events: readonly AgentTaskEvent[]
  readonly succeeded: boolean
  readonly attempts: number
}

function stepId(index: number): string {
  return `step-${index + 1}`
}

class CheckpointError extends Error {}

export class AgentRuntime {
  private readonly now: () => string
  private readonly generateTaskId: () => string
  private readonly maxAttempts: number
  private currentTaskId: string | undefined
  private currentTask: AgentTaskRecord | undefined

  constructor(private readonly options: AgentRuntimeOptions) {
    this.now = options.now ?? (() => new Date().toISOString())
    this.generateTaskId = options.generateTaskId ?? (() => crypto.randomUUID())
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 3)
  }

  private emit(events: AgentTaskEvent[], event: AgentTaskEvent): void {
    events.push(event)
    try {
      this.options.onEvent?.(event, this.currentTask)
    } catch {
      // Observers must never break runtime execution.
    }
    try {
      this.options.store?.appendEvent(this.currentTaskId ?? '', event)
    } catch {
      // Persistence failures must not break runtime execution.
    }
  }

  private notify(task: AgentTaskRecord, required = false): void {
    try {
      this.options.store?.save(task)
    } catch {
      if (required)
        throw new CheckpointError('Could not save task checkpoint. Inspect the previous outcome before retrying.')
    }
    this.currentTask = task
    try {
      this.options.onTaskChange?.(task)
    } catch {
      // Observers must never break runtime execution.
    }
  }

  private transition(
    task: AgentTaskRecord,
    next: AgentTaskState,
    events: AgentTaskEvent[],
    message?: string
  ): AgentTaskRecord {
    const result = transitionAgentTask(task, next, this.now(), message)
    // A completion event must never precede a durable terminal snapshot.
    if (result.event && next === 'COMPLETED') this.notify(result.record, true)
    // Keep the observer's task snapshot in sync with the transition before emitting,
    // so observers reading task.state see the new state, not the previous one.
    this.currentTask = result.record
    if (result.event) this.emit(events, result.event)
    return result.record
  }

  /**
   * Runs the generic plan -> execute -> reflect loop to completion. Errors from
   * planning/execution are retried only when the state machine and attempt
   * budget allow, otherwise the task ends FAILED with lastError preserved.
   */
  async run(goal: string, existing?: AgentTaskRecord): Promise<AgentRunResult> {
    const events: AgentTaskEvent[] = []
    let task =
      existing ??
      createAgentTask({
        id: this.generateTaskId(),
        goal,
        maxAttempts: this.maxAttempts,
        createdAt: this.now()
      })
    this.currentTaskId = task.id
    if (!existing) {
      this.options.store?.create(task)
    }
    this.notify(task)

    task = this.transition(task, 'PLANNING', events)
    let lastError: string | undefined

    while (true) {
      if (isAgentTerminal(task.state)) break
      if (this.options.signal?.aborted) {
        task = this.transition(task, 'CANCELLED', events, 'cancelled by request')
        this.notify(task)
        return { task, events, succeeded: false, attempts: task.attempt }
      }
      try {
        const signal = this.options.signal
        const plan = task.plan?.steps.some((step) => step.status === 'completed' || step.status === 'skipped')
          ? task.plan
          : await this.options.planner({ goal, attempt: task.attempt, signal })
        if (!plan.steps.length || new Set(plan.steps.map((step) => step.id)).size !== plan.steps.length)
          throw new Error('Invalid or duplicate plan steps')
        task = attachAgentPlan(task, plan, this.now())
        this.emit(events, { type: 'plan.updated', at: this.now(), message: `${plan.steps.length} steps` })
        this.notify(task)
        if (task.state === 'PLANNING') task = this.transition(task, 'RUNNING', events)
        this.notify(task)

        let stepFailure: string | undefined
        for (const initial of plan.steps) {
          if (initial.status === 'completed' || initial.status === 'skipped') continue
          if (this.options.signal?.aborted) {
            task = this.transition(task, 'CANCELLED', events, 'cancelled by request')
            this.notify(task)
            return { task, events, succeeded: false, attempts: task.attempt }
          }
          const step = initial
          const started = updateAgentStep(task, step.id, 'running', this.now())
          task = started.record
          this.notify(task, true)
          if (started.event) this.emit(events, started.event)
          const outcome = await this.options.executor({ task, plan, step, attempt: task.attempt, signal })
          signal?.throwIfAborted()
          if (outcome.ok) {
            const completed = updateAgentStep(task, step.id, 'completed', this.now())
            task = completed.record
            if (outcome.summary?.trim()) {
              const summary = outcome.summary.trim()
              task = {
                ...task,
                result: task.result ? `${task.result}\n\n${summary}` : summary
              }
            }
            this.notify(task, true)
            if (completed.event) this.emit(events, completed.event)
            continue
          }
          const message = outcome.summary?.trim() || 'step failed'
          const failed = updateAgentStep(task, step.id, 'failed', this.now())
          task = failed.record
          this.notify(task, true)
          if (failed.event) this.emit(events, failed.event)
          stepFailure = message
          break
        }

        if (!stepFailure) {
          // A cancel that arrived during the last step must not be overwritten by COMPLETED.
          if (this.options.signal?.aborted) {
            task = this.transition(task, 'CANCELLED', events, 'cancelled by request')
            this.notify(task)
            return { task, events, succeeded: false, attempts: task.attempt }
          }
          task = this.transition({ ...task, lastError: undefined }, 'COMPLETED', events)
          return { task, events, succeeded: true, attempts: task.attempt + 1 }
        }
        lastError = stepFailure
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
        if (error instanceof CheckpointError) {
          task = this.transition(task, 'FAILED', events, lastError)
          this.notify(task)
          return { task, events, succeeded: false, attempts: task.attempt }
        }
      }

      if (this.options.signal?.aborted) {
        task = this.transition(task, 'CANCELLED', events, 'cancelled by request')
        this.notify(task)
        return { task, events, succeeded: false, attempts: task.attempt }
      }
      task = recordAgentAttemptFailure(task, lastError ?? 'unknown error', this.now())
      this.emit(events, {
        type: 'task.error',
        at: this.now(),
        message: lastError,
        attempt: task.attempt
      })

      let reflected: { readonly shouldRetry: boolean; readonly note?: string }
      if (task.plan?.steps.some((step) => step.toolName && (step.status === 'running' || step.status === 'failed'))) {
        reflected = { shouldRetry: false }
      } else if (this.options.reflector && canRetryAgent(task)) {
        try {
          reflected = await this.options.reflector({
            task,
            attempt: task.attempt,
            error: lastError,
            signal: this.options.signal
          })
        } catch (error) {
          // A reflector failure (e.g. the same gateway outage that failed the step) must not
          // escape run(): treat it as "do not retry" and preserve the original error.
          reflected = {
            shouldRetry: false,
            note: `reflector failed: ${error instanceof Error ? error.message : String(error)}`
          }
        }
      } else {
        reflected = { shouldRetry: canRetryAgent(task) }
      }

      if (this.options.signal?.aborted) continue
      if (!reflected.shouldRetry || !canRetryAgent(task)) {
        task = this.transition(task, 'FAILED', events, lastError)
        this.notify(task)
        return { task, events, succeeded: false, attempts: task.attempt }
      }
      task = this.transition(task, 'RETRYING', events)
      this.emit(events, { type: 'retry.scheduled', at: this.now(), attempt: task.attempt, message: lastError })
      this.notify(task)
      task = this.transition(task, 'RUNNING', events)
      this.notify(task)
    }

    return { task, events, succeeded: task.state === 'COMPLETED', attempts: task.attempt }
  }
}

/** Default deterministic planner used until a real model-backed planner is wired. */
export function createStaticPlanner(steps: readonly Omit<AgentStep, 'id' | 'status'>[]): AgentPlanner {
  return ({ goal }) => ({
    id: `plan-${Date.now().toString(36)}`,
    goal,
    createdAt: new Date().toISOString(),
    steps: steps.map((step, index) => ({ ...step, id: stepId(index), status: 'pending' as const }))
  })
}
