import { createHash } from 'node:crypto'
import fs from 'node:fs'

import { dialog, shell, safeStorage } from 'electron'

import { application } from '@application'
import { getTaskWorkbenchRuntime } from '@main/ai/taskWorkbench/taskWorkbenchRuntime'
import {
  DEFAULT_OUTPUT_NAME,
  inspectInterruptedTask,
  verifiedArtifactPath
} from '@main/ai/taskWorkbench/taskWorkbenchService'
import { updateWorkspaceMemory } from '@main/ai/taskWorkbench/workspaceMemory'
import { isTaskWorkbenchEnabled, type TaskRecord } from '@shared/ai/taskWorkbench'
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
  'task_workbench.inspect_interruption': async ({ taskId }) => {
    if (!isTaskWorkbenchEnabled(process.env)) throw new Error('Task workbench disabled')
    return inspectInterruptedTask(getTaskWorkbenchRuntime().store, taskId)
  },
  'task_workbench.memory': async ({ path, change }) => {
    if (!isTaskWorkbenchEnabled(process.env)) throw new Error('Task workbench disabled')
    return updateWorkspaceMemory(application.getPath('app.userdata', 'TaskWorkbench'), path, safeStorage, change)
  },
  'task_workbench.enabled': async () => isTaskWorkbenchEnabled(process.env),
  'task_workbench.open_artifact': async ({ taskId }) => {
    const file = verifiedArtifactPath(getTaskWorkbenchRuntime().store, taskId)
    const error = await shell.openPath(file)
    if (error) throw new Error(error)
  },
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
      entries = await fs.promises.readdir(path, { withFileTypes: true })
    } catch (error) {
      throw new Error(`无法读取目录：${(error as Error).message}`)
    }
    const inputNames = entries
      .filter(
        (entry) =>
          entry.isFile() && entry.name.toLowerCase().endsWith('.md') && entry.name.toLowerCase() !== DEFAULT_OUTPUT_NAME
      )
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en'))
    return { inputNames }
  },
  'task_workbench.start': ({ background, ...input }) =>
    exposeAiError('task_workbench.start', async () => {
      const orchestrator = await requireOrchestrator()
      const { info } = getTaskWorkbenchRuntime()
      if (input.runtime !== 'hermes' || (info.config && input.model !== info.config.model)) {
        throw new Error('Hermes configuration changed. Refresh the task before starting.')
      }
      const sourceDir = fs.realpathSync.native(input.sourceDir)
      const workspaceId = createHash('sha256').update(sourceDir).digest('hex')
      return orchestrator.startTask({ ...input, sourceDir, workspaceId }, background)
    }),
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
  'task_workbench.get': async ({ taskId, afterSeq = 0 }) => {
    const { store } = getTaskWorkbenchRuntime()
    const task = store.getTask(taskId)
    if (!task) return { task: null, events: [] }
    const events = task.lastSeq > afterSeq ? store.readEvents(taskId, afterSeq + 1) : []
    return { task, events, targetRoot: store.getTargetRoot(taskId) }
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
