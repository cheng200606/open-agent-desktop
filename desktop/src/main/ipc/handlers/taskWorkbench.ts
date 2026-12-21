import fs from 'node:fs'

import { dialog } from 'electron'

import { getTaskWorkbenchRuntime } from '@main/ai/taskWorkbench/taskWorkbenchRuntime'
import type { TaskRecord } from '@shared/ai/taskWorkbench'
import type { taskWorkbenchRequestSchemas } from '@shared/ipc/schemas/taskWorkbench'
import type { IpcHandlersFor } from '@shared/ipc/types'

import { exposeAiError } from './exposeAiError'

async function requireOrchestrator() {
  const runtime = getTaskWorkbenchRuntime()
  await runtime.ensureReady()
  if (!runtime.orchestrator) throw new Error(runtime.info.reason)
  return runtime.orchestrator
}

export const taskWorkbenchHandlers: IpcHandlersFor<typeof taskWorkbenchRequestSchemas> = {
  'task_workbench.info': async () => {
    const runtime = getTaskWorkbenchRuntime()
    await runtime.ensureReady()
    return runtime.info
  },
  'task_workbench.pick_directory': async (input) => {
    const result = await dialog.showOpenDialog({
      title: input?.title ?? '选择任务工作目录',
      properties: ['openDirectory']
    })
    return { path: result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0] }
  },
  'task_workbench.scan_directory': async ({ path }) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(path, { withFileTypes: true })
    } catch (error) {
      throw new Error(`无法读取目录：${(error as Error).message}`)
    }
    const inputNames = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en'))
    return { inputNames }
  },
  'task_workbench.start': (input) =>
    exposeAiError('task_workbench.start', async () => (await requireOrchestrator()).startTask(input)),
  'task_workbench.approve': ({ taskId, expectedRevision, approvalId }) =>
    exposeAiError('task_workbench.approve', async () =>
      (await requireOrchestrator()).approve(taskId, { taskId, expectedRevision, approvalId })
    ),
  'task_workbench.reject': ({ taskId, expectedRevision, approvalId }) =>
    exposeAiError('task_workbench.reject', async () =>
      (await requireOrchestrator()).reject(taskId, { taskId, expectedRevision, approvalId })
    ),
  'task_workbench.stop': ({ taskId, expectedRevision }) =>
    exposeAiError('task_workbench.stop', async () =>
      (await requireOrchestrator()).stop(taskId, { taskId, expectedRevision })
    ),
  'task_workbench.get': async ({ taskId }) => {
    const { store } = getTaskWorkbenchRuntime()
    const task = store.getTask(taskId)
    if (!task) return { task: null, events: [] }
    try {
      return { task, events: store.readEvents(taskId) }
    } catch {
      return { task, events: [] }
    }
  },
  'task_workbench.list': async (): Promise<TaskRecord[]> => {
    const { store } = getTaskWorkbenchRuntime()
    return store.listTasks()
  },
  'task_workbench.save_config': (input) =>
    exposeAiError('task_workbench.save_config', async () => getTaskWorkbenchRuntime().saveConfig(input)),
  'task_workbench.test_connection': async (input) => getTaskWorkbenchRuntime().testConnection(input),
  'task_workbench.check_isolation': () =>
    exposeAiError('task_workbench.check_isolation', async () => getTaskWorkbenchRuntime().recheckIsolation())
}