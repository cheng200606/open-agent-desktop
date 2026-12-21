import { useCallback, useEffect, useMemo, useState } from 'react'

import { Link } from '@tanstack/react-router'

import {
  TaskWorkbenchHermesSettings,
  TaskWorkbenchPanel,
  toTaskHistoryItem,
  useTaskWorkbench,
  type TaskHistoryItem
} from '@renderer/components/task-workbench'
import { ipcApi } from '@renderer/ipc'
import type { TaskCreateRequest, TaskDecisionRequest, TaskRecord, TaskStopRequest } from '@shared/ai/taskWorkbench'
import type {
  TaskWorkbenchConfigInput,
  TaskWorkbenchConnectionTestInput,
  TaskWorkbenchConnectionTestResult,
  TaskWorkbenchInfo
} from '@shared/ipc/schemas/taskWorkbench'

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return String(error)
}

function byUpdatedAtDesc(a: TaskRecord, b: TaskRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt)
}

/**
 * Formal Task Workbench page.
 *
 * All task state lives in the main process (`TaskWorkbenchOrchestrator`); this page only
 * collects the working directory + prompt and renders the view returned by IPC. The main
 * process decides whether real-directory tasks are enabled or whether the clearly-labelled
 * offline replay mode is active.
 */
export default function TaskWorkbenchPage() {
  const [info, setInfo] = useState<TaskWorkbenchInfo | null>(null)
  const [tasks, setTasks] = useState<TaskRecord[]>([])
  const [sourceDir, setSourceDir] = useState('')
  const [inputNames, setInputNames] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const controller = useTaskWorkbench()

  const refreshList = useCallback(async () => {
    try {
      const list = await ipcApi.request('task_workbench.list')
      setTasks([...list].sort(byUpdatedAtDesc))
    } catch (listError) {
      setError(errorMessage(listError))
    }
  }, [])

  useEffect(() => {
    void (async () => {
      try {
        setInfo(await ipcApi.request('task_workbench.info'))
        await refreshList()
      } catch (infoError) {
        setError(errorMessage(infoError))
      }
    })()
  }, [refreshList])

  const scanDirectory = useCallback(async (dir: string) => {
    setError(null)
    if (!dir.trim()) {
      setInputNames([])
      return
    }
    try {
      const scanned = await ipcApi.request('task_workbench.scan_directory', { path: dir.trim() })
      setInputNames(scanned.inputNames)
      if (scanned.inputNames.length === 0) setError('该目录下没有可用的 Markdown（.md）文件。')
    } catch (scanError) {
      setInputNames([])
      setError(errorMessage(scanError))
    }
  }, [])

  const applyView = useCallback(
    async (taskId: string) => {
      const view = await ipcApi.request('task_workbench.get', { taskId })
      controller.reset({ initialTask: view.task, initialEvents: view.events })
      await refreshList()
      return view
    },
    [controller, refreshList]
  )

  const handleChooseDirectory = useCallback(async () => {
    try {
      const picked = await ipcApi.request('task_workbench.pick_directory', { title: '选择任务工作目录' })
      if (picked.path) {
        setSourceDir(picked.path)
        await scanDirectory(picked.path)
      }
    } catch (pickError) {
      setError(errorMessage(pickError))
    }
  }, [scanDirectory])

  const handleSubmit = useCallback(
    (request: TaskCreateRequest) => {
      if (busy) return
      if (!sourceDir.trim()) {
        setError('请先选择或填写包含 Markdown 输入文件的工作目录。')
        return
      }
      if (inputNames.length === 0) {
        setError('当前目录没有可用的 Markdown 输入文件，请先扫描目录。')
        return
      }
      setBusy(true)
      setError(null)
      void (async () => {
        try {
          const record = await ipcApi.request('task_workbench.start', {
            ...request,
            sourceDir: sourceDir.trim(),
            inputNames
          })
          await applyView(record.id)
        } catch (startError) {
          setError(errorMessage(startError))
          await refreshList()
        } finally {
          setBusy(false)
        }
      })()
    },
    [applyView, busy, inputNames, refreshList, sourceDir]
  )

  const handleDecision = useCallback(
    (request: TaskDecisionRequest, kind: 'approve' | 'reject') => {
      if (busy) return
      setBusy(true)
      setError(null)
      void (async () => {
        try {
          const route = kind === 'approve' ? 'task_workbench.approve' : 'task_workbench.reject'
          await ipcApi.request(route, request)
          await applyView(request.taskId)
        } catch (decisionError) {
          setError(errorMessage(decisionError))
          await applyView(request.taskId).catch(() => undefined)
        } finally {
          setBusy(false)
        }
      })()
    },
    [applyView, busy]
  )

  const handleStop = useCallback(
    (request: TaskStopRequest) => {
      if (busy) return
      setBusy(true)
      setError(null)
      void (async () => {
        try {
          await ipcApi.request('task_workbench.stop', request)
          await applyView(request.taskId)
        } catch (stopError) {
          setError(errorMessage(stopError))
          await applyView(request.taskId).catch(() => undefined)
        } finally {
          setBusy(false)
        }
      })()
    },
    [applyView, busy]
  )

  const history = useMemo<TaskHistoryItem[]>(() => tasks.map((task) => toTaskHistoryItem(task)), [tasks])

  const handleSelectHistory = useCallback(
    (item: TaskHistoryItem) => {
      if (busy) return
      setBusy(true)
      setError(null)
      void (async () => {
        try {
          await applyView(item.id)
        } catch (selectError) {
          setError(errorMessage(selectError))
        } finally {
          setBusy(false)
        }
      })()
    },
    [applyView, busy]
  )

  const handleSaveConfig = useCallback(async (input: TaskWorkbenchConfigInput) => {
    const next = await ipcApi.request('task_workbench.save_config', input)
    setInfo(next)
    return next
  }, [])

  const handleTestConnection = useCallback(async (input: TaskWorkbenchConnectionTestInput) => {
    const result: TaskWorkbenchConnectionTestResult = await ipcApi.request('task_workbench.test_connection', input)
    return result
  }, [])

  const handleRecheckIsolation = useCallback(async () => {
    const next = await ipcApi.request('task_workbench.check_isolation')
    setInfo(next)
    return next
  }, [])

  const handleInstallHermes = useCallback(async () => {
    await ipcApi.request('binary.install_tool', { name: 'hermes' })
    const next = await ipcApi.request('task_workbench.check_isolation')
    setInfo(next)
    return next
  }, [])

  const disabled = info?.mode !== 'replay' && info?.mode !== 'hermes'
  const model = info?.config?.model ?? 'deepseek-v4.1-flash'
  const showConfig = Boolean(info && info.featureFlagEnabled && info.mode !== 'replay')

  return (
    <div className="mx-auto flex h-full w-full max-w-4xl flex-col gap-4 overflow-auto p-4" data-testid="tw-page">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold text-foreground">任务工作台</h1>
          <Link
            to="/app/openagent-plugins"
            className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
            data-testid="tw-plugins-link">
            本地插件 →
          </Link>
        </div>
        <p className="text-sm text-muted-foreground">
          选定工作目录，描述要整理的事项，由执行器生成 Markdown 报告；写入前由你批准。
        </p>
        {info ? (
          <div
            className="rounded-md border border-border bg-muted px-3 py-2 text-xs text-muted-foreground"
            data-testid="tw-info-banner"
            data-mode={info.mode}>
            {info.reason}
          </div>
        ) : null}
      </header>

      {showConfig && info ? (
        <TaskWorkbenchHermesSettings
          info={info}
          busy={busy}
          onSave={handleSaveConfig}
          onTest={handleTestConnection}
          onRecheck={handleRecheckIsolation}
          onInstallHermes={handleInstallHermes}
        />
      ) : null}

      <section className="flex flex-col gap-2" aria-label="工作目录">
        <label className="text-sm font-medium text-foreground" htmlFor="tw-source-dir">
          工作目录（包含 Markdown 输入文件）
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <input
            id="tw-source-dir"
            data-testid="tw-source-dir"
            className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground"
            placeholder="例如 D:\work\weekly"
            value={sourceDir}
            disabled={disabled}
            onChange={(event) => {
              setSourceDir(event.target.value)
              setInputNames([])
            }}
          />
          <button
            type="button"
            className="rounded-md border border-border px-3 py-1.5 text-sm"
            onClick={() => void handleChooseDirectory()}
            disabled={disabled || busy}>
            选择目录…
          </button>
          <button
            type="button"
            data-testid="tw-scan-dir"
            className="rounded-md border border-border px-3 py-1.5 text-sm"
            onClick={() => void scanDirectory(sourceDir)}
            disabled={disabled || busy}>
            扫描目录
          </button>
        </div>
        <p className="text-xs text-muted-foreground" data-testid="tw-input-summary">
          {inputNames.length > 0 ? `已发现输入文件：${inputNames.join('、')}` : '尚未发现输入文件'}
        </p>
        {error ? (
          <p
            className="rounded-md border border-error-border bg-error-subtle px-3 py-2 text-xs text-error"
            data-testid="tw-page-error">
            {error}
          </p>
        ) : null}
      </section>

      <TaskWorkbenchPanel
        controller={controller}
        runtime="hermes"
        model={model}
        onSubmit={handleSubmit}
        onApprove={(request) => handleDecision(request, 'approve')}
        onReject={(request) => handleDecision(request, 'reject')}
        onStop={handleStop}
        history={history}
        onSelectHistory={handleSelectHistory}
        readOnly={disabled}
      />
    </div>
  )
}
