import { runDefaultAgentEvaluation } from '@main/ai/runtime/agentEvaluatorRuntime'
import { getAgentTaskService } from '@main/ai/runtime/agentTaskService'
import type { AgentEvaluationReport } from '@shared/ai/runtime/agentEvaluator'
import type { AgentTaskView, agentTaskRequestSchemas } from '@shared/ipc/schemas/agentTask'
import type { IpcHandlersFor } from '@shared/ipc/types'

import { exposeAiError } from './exposeAiError'

/**
 * IPC handlers for durable generic Agent Tasks (Phase 2).
 * Reads are side-effect free (except first-access restart recovery); resume runs
 * through the main-process AgentRuntime and returns the final task snapshot.
 */
export const agentTaskHandlers: IpcHandlersFor<typeof agentTaskRequestSchemas> = {
  'agent_task.list': () => exposeAiError('agent_task.list', async () => getAgentTaskService().list()),
  'agent_task.start': (input) =>
    exposeAiError('agent_task.start', async (): Promise<AgentTaskView> => {
      const service = getAgentTaskService()
      const task = await service.start(input)
      const view = service.get(task.id)
      return { task: view.task, events: view.events, running: service.isRunning(task.id) }
    }),
  'agent_task.get': ({ taskId }): Promise<AgentTaskView> =>
    exposeAiError('agent_task.get', async (): Promise<AgentTaskView> => {
      const service = getAgentTaskService()
      const view = service.get(taskId)
      return { task: view.task, events: view.events, running: service.isRunning(taskId) }
    }),
  'agent_task.cancel': ({ taskId }): Promise<AgentTaskView> =>
    exposeAiError('agent_task.cancel', async (): Promise<AgentTaskView> => {
      const service = getAgentTaskService()
      service.cancel(taskId)
      const view = service.get(taskId)
      return { task: view.task, events: view.events, running: service.isRunning(taskId) }
    }),
  'agent_task.evaluate': (): Promise<AgentEvaluationReport> =>
    exposeAiError('agent_task.evaluate', async () => runDefaultAgentEvaluation()),
  'agent_task.resume': ({ taskId, ...options }) =>
    exposeAiError('agent_task.resume', async (): Promise<AgentTaskView> => {
      const service = getAgentTaskService()
      await service.resume(taskId, {}, options)
      const view = service.get(taskId)
      return { task: view.task, events: view.events, running: service.isRunning(taskId) }
    })
}
