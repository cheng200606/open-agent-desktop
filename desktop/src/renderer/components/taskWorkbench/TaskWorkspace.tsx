import { Link } from '@tanstack/react-router'
import { FolderOpen, ScanSearch, Settings2, Boxes } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@cherrystudio/ui'
import { ipcApi } from '@renderer/ipc'
import { isTerminalTaskState } from '@shared/ai/taskWorkbench'
import type { TaskCreateRequest, TaskDecisionRequest, TaskRecord, TaskStopRequest } from '@shared/ai/taskWorkbench'
import type {
  TaskWorkbenchConfigInput,
  TaskWorkbenchConnectionTestInput,
  TaskWorkbenchConnectionTestResult,
  TaskWorkbenchInfo
} from '@shared/ipc/schemas/taskWorkbench'

import { AgentTaskRecoveryPanel } from './AgentTaskRecoveryPanel'
import { toTaskHistoryItem, type TaskHistoryItem } from './TaskHistoryList'
import { TaskWorkbenchHermesSettings } from './TaskWorkbenchHermesSettings'
import { TaskWorkbenchPanel } from './TaskWorkbenchPanel'
import { useTaskWorkbench } from './useTaskWorkbench'
import { WorkspaceMemoryDialog } from './WorkspaceMemoryDialog'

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
export default function TaskWorkspace({ sessionId }: { readonly sessionId?: string }) {
  const { t } = useTranslation()
  const [targetRoot, setTargetRoot] = useState<string>()
  const [configure, setConfigure] = useState(!sessionId)
  const [scanning, setScanning] = useState(false)
  const [expectedInputHashes, setExpectedInputHashes] = useState<string[]>()
  const [recovery, setRecovery] = useState<{
    root: string
    files: { name: string; before: string; current: string | null }[]
  }>()
  const insertTemplateRef = useRef<((text: string) => void) | null>(null)
  const scanVersion = useRef(0)
  const [lastRequest, setLastRequest] = useState<TaskCreateRequest>()
  const [info, setInfo] = useState<TaskWorkbenchInfo | null>(null)
  const [tasks, setTasks] = useState<TaskRecord[]>([])
  const [sourceDir, setSourceDir] = useState('')
  const [inputNames, setInputNames] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const controller = useTaskWorkbench()

  const { task, reset, applyEvents } = controller
  const inFlight = !!task && !isTerminalTaskState(task.state) && task.state !== 'awaitingApproval'
  const locked = busy || (!!task && !isTerminalTaskState(task.state))

  const updateRecord = useCallback((record: TaskRecord) => {
    setTasks((previous) => [record, ...previous.filter((item) => item.id !== record.id)].sort(byUpdatedAtDesc))
  }, [])

  const loadTask = useCallback(
    async (taskId: string) => {
      const view = await ipcApi.request('task_workbench.get', { taskId })
      reset({ initialTask: view.task, initialEvents: view.events })
      setTargetRoot(view.targetRoot)
      if (view.task) updateRecord(view.task)
    },
    [reset, updateRecord]
  )

  useEffect(() => {
    let disposed = false
    void (async () => {
      const next = await ipcApi.request('task_workbench.info')
      if (disposed) return
      setInfo(next)
      const list = await ipcApi.request('task_workbench.list')
      if (disposed) return
      const visible = list.filter((item) => !sessionId || item.sessionId === sessionId).sort(byUpdatedAtDesc)
      setTasks(visible)
      const active = visible.find((item) => !isTerminalTaskState(item.state)) ?? (sessionId ? visible[0] : undefined)
      if (active) {
        setConfigure(false)
        await loadTask(active.id)
      }
    })().catch((reason) => {
      if (!disposed) setError(errorMessage(reason))
    })
    return () => {
      disposed = true
    }
  }, [loadTask, sessionId])

  // A single outstanding read follows the selected task only. Discard obsolete replies on navigation.
  useEffect(() => {
    if (!task || !inFlight || busy || !info?.featureFlagEnabled) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    let failures = 0
    const refresh = async () => {
      try {
        const view = await ipcApi.request('task_workbench.get', { taskId: task.id, afterSeq: task.lastSeq })
        if (disposed) return
        if (!view.task) throw new Error('Task no longer available')
        if (view.events.length) {
          applyEvents(view.events)
          updateRecord(view.task)
        }
        failures = 0
      } catch (reason) {
        if (disposed) return
        if (++failures > 2) {
          setError(errorMessage(reason))
          return
        }
      }
      timer = setTimeout(refresh, failures ? 1500 : 550)
    }
    timer = setTimeout(refresh, 350)
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [applyEvents, busy, inFlight, info?.featureFlagEnabled, task, updateRecord])

  const scanDirectory = useCallback(async (dir: string) => {
    const version = ++scanVersion.current
    setExpectedInputHashes(undefined)
    setError(null)
    setInputNames([])
    setScanning(true)
    try {
      const scanned = await ipcApi.request('task_workbench.scan_directory', { path: dir.trim() })
      if (scanVersion.current !== version) return
      setInputNames(scanned.inputNames)
      if (!scanned.inputNames.length) setError('该目录下没有可用的 Markdown（.md）文件。')
    } catch (reason) {
      if (scanVersion.current === version) setError(errorMessage(reason))
    } finally {
      if (scanVersion.current === version) setScanning(false)
    }
  }, [])

  const handleChooseDirectory = async () => {
    try {
      const picked = await ipcApi.request('task_workbench.pick_directory', { title: '选择任务工作目录' })
      if (picked.path) {
        setSourceDir(picked.path)
        await scanDirectory(picked.path)
      }
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const handleSubmit = async (request: TaskCreateRequest) => {
    if (locked || scanning) return false
    if (!sourceDir.trim() || !inputNames.length) {
      setError('请先选择工作目录并扫描 Markdown 输入文件。')
      return false
    }
    setBusy(true)
    setError(null)
    try {
      const record = await ipcApi.request('task_workbench.start', {
        ...request,
        sourceDir: sourceDir.trim(),
        inputNames,
        ...(expectedInputHashes && { expectedInputHashes }),
        background: true
      })
      setLastRequest(request)
      setConfigure(false)
      setTargetRoot(undefined)
      reset({ initialTask: record })
      updateRecord(record)
      await loadTask(record.id)
      return true
    } catch (reason) {
      setError(errorMessage(reason))
      return false
    } finally {
      setBusy(false)
    }
  }

  const action = async (request: TaskStopRequest | TaskDecisionRequest, kind: 'approve' | 'reject' | 'stop') => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      if ('approvalId' in request) {
        await ipcApi.request(kind === 'approve' ? 'task_workbench.approve' : 'task_workbench.reject', request)
      } else {
        await ipcApi.request('task_workbench.stop', request)
      }
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      try {
        await loadTask(request.taskId)
      } catch (reason) {
        setError(errorMessage(reason))
      }
      setBusy(false)
    }
  }

  const history = useMemo(
    () => tasks.map((item) => toTaskHistoryItem(item, item.inputHashes.map((source) => source.name).join(' · '))),
    [tasks]
  )
  const handleSelectHistory = async (item: TaskHistoryItem) => {
    if (busy) return
    setBusy(true)
    setConfigure(false)
    setError(null)
    try {
      await loadTask(item.id)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  // "New task" clears the selected conversation so the empty state and composer take over.
  const handleNewTask = useCallback(() => {
    if (locked) return
    setLastRequest(undefined)
    setTargetRoot(undefined)
    setError(null)
    reset({})
  }, [locked, reset])

  const inspectInterruption = async () => {
    if (locked || !task || task.state !== 'interrupted') return
    setBusy(true)
    setError(null)
    try {
      setRecovery(await ipcApi.request('task_workbench.inspect_interruption', { taskId: task.id }))
    } catch {
      setError(t('task_workbench.unavailable'))
    } finally {
      setBusy(false)
    }
  }

  const openArtifact = async (taskId: string) => {
    setError(null)
    try {
      await ipcApi.request('task_workbench.open_artifact', { taskId })
    } catch {
      setError(t('task_workbench.unavailable'))
    }
  }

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
    <div
      className="oad-workspace flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-testid="tw-page">
      <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border-subtle px-4 py-2">
        <h1 className="text-sm font-semibold tracking-tight">
          {sessionId ? t('task_workbench.file_task') : t('title.task_workbench')}
        </h1>
        <p
          role="status"
          className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
          data-testid="tw-info-banner"
          data-mode={info?.mode}
          title={info?.reason}>
          {info?.reason ?? t('common.loading')}
        </p>
        {showConfig && (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={configure}
            onClick={() => setConfigure((value) => !value)}
            data-testid="tw-settings-toggle">
            <Settings2 className="size-4" />
            Hermes
          </Button>
        )}
        {!sessionId && (
          <Link
            to="/app/openagent-plugins"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            data-testid="tw-plugins-link">
            <Boxes className="size-4" />
            {t('title.openagent_plugins')}
          </Link>
        )}
      </header>
      {showConfig && info && configure ? (
        <div className="max-h-[43%] shrink-0 overflow-auto p-2">
          <TaskWorkbenchHermesSettings
            info={info}
            busy={locked}
            onSave={handleSaveConfig}
            onTest={handleTestConnection}
            onRecheck={handleRecheckIsolation}
            onInstallHermes={handleInstallHermes}
          />
        </div>
      ) : null}

      <AgentTaskRecoveryPanel disabled={locked} />

      <section
        className="flex shrink-0 flex-col gap-1.5 border-b border-border-subtle bg-background-subtle px-4 py-2"
        aria-label="工作目录">
        <label className="sr-only" htmlFor="tw-source-dir">
          工作目录（包含 Markdown 输入文件）
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <FolderOpen aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <input
            id="tw-source-dir"
            data-testid="tw-source-dir"
            className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground transition-colors duration-150"
            placeholder="例如 D:\work\weekly"
            value={sourceDir}
            disabled={disabled || locked}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && sourceDir.trim() && !event.nativeEvent.isComposing)
                void scanDirectory(sourceDir)
            }}
            onChange={(event) => {
              scanVersion.current++
              setScanning(false)
              setError(null)
              setSourceDir(event.target.value)
              setExpectedInputHashes(undefined)
              setInputNames([])
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleChooseDirectory()}
            disabled={disabled || locked || scanning}>
            <FolderOpen className="size-4" />
            选择目录…
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="tw-scan-dir"
            onClick={() => void scanDirectory(sourceDir)}
            disabled={disabled || locked || scanning || !sourceDir.trim()}>
            <ScanSearch className="size-4" />
            {scanning ? t('common.loading') : '扫描目录'}
          </Button>
          {inputNames.length > 0 && info?.featureFlagEnabled && (
            <WorkspaceMemoryDialog
              key={sourceDir}
              directory={sourceDir.trim()}
              onInsert={locked || disabled ? undefined : (text) => insertTemplateRef.current?.(text)}
            />
          )}
          {task?.state === 'interrupted' && !disabled && (
            <Button
              size="sm"
              variant="outline"
              disabled={locked || scanning}
              onClick={() => void inspectInterruption()}>
              {t('task_workbench.recheck_inputs')}
            </Button>
          )}
        </div>
        {recovery && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setRecovery(undefined)
            }}>
            <DialogContent size="lg">
              <DialogHeader>
                <DialogTitle>{t('task_workbench.recheck_inputs')}</DialogTitle>
                <DialogDescription>{t('task_workbench.retry_notice')}</DialogDescription>
              </DialogHeader>
              <code className="break-all text-xs">{recovery.root}</code>
              <ul className="max-h-64 overflow-auto text-sm">
                {recovery.files.map((file) => (
                  <li key={file.name} className="flex flex-wrap justify-between gap-2 border-b border-border py-2">
                    <span className="break-all">{file.name}</span>
                    <code className="text-xs" title={file.before + ' → ' + (file.current ?? '∅')}>
                      {file.before.slice(0, 12)} {file.before === file.current ? '=' : '→'}{' '}
                      {file.current?.slice(0, 12) ?? '∅'}
                    </code>
                  </li>
                ))}
              </ul>
              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={() => setRecovery(undefined)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  disabled={locked || recovery.files.some((file) => !file.current)}
                  onClick={() => {
                    scanVersion.current++
                    setSourceDir(recovery.root)
                    setInputNames(recovery.files.map((file) => file.name))
                    setExpectedInputHashes(recovery.files.map((file) => file.current!))
                    setRecovery(undefined)
                    handleNewTask()
                  }}>
                  {t('common.confirm')}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )}
        <p
          className="flex max-h-16 flex-wrap items-center gap-1 overflow-auto text-xs break-all text-muted-foreground"
          aria-live="polite"
          data-testid="tw-input-summary">
          {inputNames.length > 0 ? (
            <>
              已发现输入文件：
              {inputNames.map((name) => (
                <span
                  key={name}
                  className="inline-flex items-center rounded-full border border-border-subtle bg-muted px-1.5 py-0.5 font-mono text-foreground">
                  {name}
                </span>
              ))}
            </>
          ) : (
            '尚未发现输入文件'
          )}
        </p>
        {error ? (
          <p
            className="rounded-md border border-error-border bg-error-subtle px-3 py-2 text-xs text-error"
            role="alert"
            data-testid="tw-page-error">
            {error}
            {task && (
              <Button variant="ghost" size="sm" onClick={() => void handleSelectHistory(toTaskHistoryItem(task))}>
                {t('common.retry')}
              </Button>
            )}
          </p>
        ) : null}
      </section>

      <TaskWorkbenchPanel
        controller={controller}
        insertTemplateRef={insertTemplateRef}
        sessionId={sessionId ?? 'local-session'}
        targetRoot={targetRoot}
        taskPrompt={lastRequest?.requestId === task?.requestId ? lastRequest?.prompt : undefined}
        dataDestination={info?.mode === 'replay' ? info.reason : info?.config?.gatewayUrl}
        busy={busy}
        onOpenArtifact={openArtifact}
        className="oad-tw-live"
        runtime="hermes"
        model={model}
        onSubmit={handleSubmit}
        onApprove={(request) => action(request, 'approve')}
        onReject={(request) => action(request, 'reject')}
        onStop={(request) => action(request, 'stop')}
        history={sessionId && history.length < 2 ? undefined : history}
        onSelectHistory={handleSelectHistory}
        onNewTask={handleNewTask}
        newTaskDisabled={locked}
        readOnly={disabled}
      />
    </div>
  )
}
