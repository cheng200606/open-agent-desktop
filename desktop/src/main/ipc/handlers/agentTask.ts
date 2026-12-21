import { getAgentTaskService } from '@main/ai/runtime/agentTaskService'
import type { AgentTaskView, agentTaskRequestSchemas } from '@shared/ipc/schemas/agentTask'
import type { IpcHandlersFor } from '@shared/ipc/types'

import { exposeAiError } from './exposeAiError'

/**
 * IPC handlers for durable generic Agent Tasks (Phase 2).
 * Reads are side-effect free (except first-access restart recovery); resume runs
 * through the main-process AgentRuntime and returns the final task snapshot.
 */
export const agentTaskHandlers: IpcHandlersFor<typeof agentTaskRequestSchemas> = {
  'agent_task.list': async () => getAgentTaskService().list(),
  'agent_task.start': (input) =>
    exposeAiError('agent_task.start', async (): Promise<AgentTaskView> => {
      const service = getAgentTaskService()
      const task = await service.start(input)
      const view = service.get(task.id)
      return { task: view.task, events: view.events }
    }),
  'agent_task.get': async ({ taskId }): Promise<AgentTaskView> => {
    const view = getAgentTaskService().get(taskId)
    return { task: view.task, events: view.events }
  },
  'agent_task.resume': ({ taskId, useHermes }) =>
    exposeAiError('agent_task.resume', async (): Promise<AgentTaskView> => {
      const service = getAgentTaskService()
      await service.resume(taskId, {}, { useHermes: Boolean(useHermes) })
      const view = service.get(taskId)
      return { task: view.task, events: view.events }
    })
}
