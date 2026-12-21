/**
 * Bridges the Phase 2 generic AgentRuntime into OpenAgent Core events.
 */
import type { AgentTaskEvent } from '@shared/ai/runtime/agentTask'

import { emitCoreEvent } from './singletons'

export function createCoreAgentEventObserver(): (event: AgentTaskEvent) => void {
  return (event) => {
    try {
      switch (event.type) {
        case 'state.changed':
          if (event.to === 'RUNNING' && event.from === 'PLANNING') {
            emitCoreEvent('agent.started', { agentId: 'agent-runtime' }, { source: 'agentRuntime' })
          }
          if (event.to === 'COMPLETED') {
            emitCoreEvent('task.completed', { taskId: 'agent-runtime', state: 'COMPLETED' }, { source: 'agentRuntime' })
          }
          if (event.to === 'FAILED') {
            emitCoreEvent(
              'task.failed',
              { taskId: 'agent-runtime', code: 'FAILED', ...(event.message ? { message: event.message } : {}) },
              { source: 'agentRuntime' }
            )
          }
          break
        case 'plan.updated':
          emitCoreEvent(
            'task.planned',
            {
              taskId: 'agent-runtime',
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
