/**
 * Bridges the Phase 2 generic AgentRuntime into OpenAgent Core events.
 *
 * Every event carries `traceId = taskId` so UI/telemetry can reconstruct a
 * complete execution trace for a single task across state, plan, tool, retry
 * and cancellation events. Event-observer failures are swallowed: the audit
 * bus must never change runtime behaviour.
 */
import type { AgentTaskEvent, AgentTaskRecord } from '@shared/ai/runtime/agentTask'

import { emitCoreEvent } from './singletons'

type StepStatusEvent = Pick<AgentTaskEvent, 'stepId' | 'message'>

/**
 * Resolves the tool name for a step status event from the task snapshot.
 * Observed events only carry `stepId`; the snapshot owns the step's `toolName`.
 */
function toolNameForStep(task: AgentTaskRecord | undefined, event: StepStatusEvent): string | undefined {
  if (!event.stepId) return undefined
  return task?.plan?.steps.find((step) => step.id === event.stepId)?.toolName
}

/**
 * Creates an observer mapping AgentRuntime events into Core events for UI/telemetry.
 * `taskId` can be bound per runtime so concurrent tasks are distinguishable; when
 * a task record is supplied its id takes precedence. Defaults to `agent-runtime`
 * for backward compatibility with standalone runtimes.
 */
export function createCoreAgentEventObserver(
  options: { readonly taskId?: string } = {}
): (event: AgentTaskEvent, task?: AgentTaskRecord) => void {
  const fallbackId = options.taskId ?? 'agent-runtime'
  return (event, task) => {
    const taskId = task?.id ?? fallbackId
    const trace = { source: 'agentRuntime', traceId: taskId }
    try {
      switch (event.type) {
        case 'state.changed':
          if (event.to === 'PLANNING' && event.from === 'PENDING') {
            emitCoreEvent('task.created', { taskId, taskType: 'agent-runtime', state: 'PENDING' }, trace)
          }
          if (event.to === 'RUNNING' && event.from === 'PLANNING') {
            emitCoreEvent('agent.started', { agentId: 'agent-runtime', taskId }, trace)
            emitCoreEvent('task.started', { taskId }, trace)
          }
          if (event.to === 'PAUSED') {
            emitCoreEvent('task.paused', { taskId, ...(event.message ? { reason: event.message } : {}) }, trace)
          }
          if (event.to === 'COMPLETED') {
            emitCoreEvent('task.completed', { taskId, state: 'COMPLETED' }, trace)
          }
          if (event.to === 'FAILED') {
            emitCoreEvent(
              'task.failed',
              { taskId, code: 'FAILED', ...(event.message ? { message: event.message } : {}) },
              trace
            )
          }
          if (event.to === 'CANCELLED') {
            emitCoreEvent(
              'task.failed',
              { taskId, code: 'CANCELLED', ...(event.message ? { message: event.message } : {}) },
              trace
            )
          }
          break
        case 'plan.updated':
          emitCoreEvent(
            'task.planned',
            {
              taskId,
              ...(event.message ? { stepCount: Number.parseInt(event.message, 10) || 0 } : {})
            },
            trace
          )
          break
        case 'step.updated': {
          const toolName = toolNameForStep(task, event)
          if (!toolName || !event.stepId) break
          if (event.message === 'running') emitCoreEvent('tool.called', { toolName, taskId }, trace)
          if (event.message === 'completed') emitCoreEvent('tool.completed', { toolName, taskId }, trace)
          if (event.message === 'failed') {
            emitCoreEvent('tool.failed', { toolName, taskId, error: 'step marked failed' }, trace)
          }
          break
        }
        case 'retry.scheduled':
          emitCoreEvent(
            'agent.reflected',
            {
              taskId,
              ...(event.message ? { summary: event.message } : {}),
              ...(event.attempt !== undefined ? { attempt: event.attempt } : {})
            },
            trace
          )
          break
        default:
          break
      }
    } catch {
      // Event observers must never break runtime execution.
    }
  }
}
