/**
 * Bridges the Phase 2 generic AgentRuntime into OpenAgent Core events.
 */
import type { AgentTaskEvent, AgentTaskRecord } from '@shared/ai/runtime/agentTask'

import { emitCoreEvent } from './singletons'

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
    try {
      switch (event.type) {
        case 'state.changed':
          if (event.to === 'RUNNING' && event.from === 'PLANNING') {
            emitCoreEvent('agent.started', { agentId: 'agent-runtime', taskId }, { source: 'agentRuntime' })
          }
          if (event.to === 'COMPLETED') {
            emitCoreEvent('task.completed', { taskId, state: 'COMPLETED' }, { source: 'agentRuntime' })
          }
          if (event.to === 'FAILED') {
            emitCoreEvent(
              'task.failed',
              { taskId, code: 'FAILED', ...(event.message ? { message: event.message } : {}) },
              { source: 'agentRuntime' }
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
            { source: 'agentRuntime' }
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
