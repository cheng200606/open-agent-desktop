import { Play, Plus, RotateCcw, Square } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Dialog, DialogHeader, DialogTitle, DialogDescription, DialogContent } from '@cherrystudio/ui'
import { ipcApi } from '@renderer/ipc'
import type { AgentEvaluationReport } from '@shared/ai/runtime/agentEvaluator'
import type { AgentTaskView } from '@shared/ipc/schemas/agentTask'
import type { AgentTaskRecoverySummary, AgentTaskStartInput } from '@shared/ipc/schemas/agentTask'

import { emptyModel, manualModel, modelInput, ModelFields, useTaskModels } from './AgentTaskModelFields'

const STATE_LABELS = {
  PENDING: 'agent.right_pane.overview.pending',
  PLANNING: 'agent.right_pane.info.plan',
  RUNNING: 'agent.tasks.runSummary.running',
  WAITING_FOR_TOOL: 'message.tools.status.running',
  WAITING_FOR_APPROVAL: 'message.tools.digest.waitingApproval',
  PAUSED: 'agent.tasks.status.paused',
  RETRYING: 'common.retry',
  COMPLETED: 'common.completed',
  FAILED: 'agent.tasks.logs.failed',
  CANCELLED: 'agent.tasks.logs.cancelled',
  SKIPPED: 'agent.tasks.logs.skipped'
} as const

type Task = NonNullable<AgentTaskView['task']>
function uncertainSteps(task: Task) {
  return task.plan?.steps.filter((step) => step.status === 'running' || step.status === 'failed') ?? []
}
function isRunning(task: Pick<AgentTaskRecoverySummary, 'state' | 'running'>): boolean {
  return task.running || !['PENDING', 'PAUSED', 'FAILED', 'COMPLETED', 'CANCELLED'].includes(task.state)
}
function isResumable(task: AgentTaskRecoverySummary): boolean {
  return !isRunning(task) && (task.state === 'PAUSED' || task.state === 'PENDING')
}
/**
 * Lists durable generic Agent Tasks and lets the user explicitly resume paused tasks.
 * This is the recovery UI for the Phase 2 AgentRuntime (independent from the frozen
 * file-task workbench task list).
 */
export function AgentTaskRecoveryPanel({ disabled = false }: { readonly disabled?: boolean }) {
  const { t } = useTranslation()
  const [review, setReview] = useState<Task | null>(null)
  const [confirmed, setConfirmed] = useState<string[]>([])
  const [resumeSettings, setResumeSettings] = useState(emptyModel)
  const [tasks, setTasks] = useState<AgentTaskRecoverySummary[]>([])
  const [error, setError] = useState<string | null>(null)
  const [resumingId, setResumingId] = useState<string | null>(null)
  const [selected, setSelected] = useState<AgentTaskView | null>(null)
  const [useHermes, setUseHermes] = useState(false)
  const [showComposer, setShowComposer] = useState(false)
  const [goal, setGoal] = useState('')
  const [backend, setBackend] = useState<AgentTaskStartInput['backend']>('local')
  const [subagentText, setSubagentText] = useState('')
  const [settings, setSettings] = useState(manualModel)
  const catalog = useTaskModels((showComposer && backend === 'model') || !!review?.providerId)
  const [starting, setStarting] = useState(false)
  const [cancellingId, setCancellingId] = useState<string | null>(null)
  const [evaluating, setEvaluating] = useState(false)
  const [evaluation, setEvaluation] = useState<AgentEvaluationReport | null>(null)

  const detailVersion = useRef(0)
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const refresh = useCallback(() => setReload((n) => n + 1), [])
  const selectedId = selected?.task?.id
  const following = !!selected?.task && isRunning({ state: selected.task.state, running: selected.running })
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const poll = async () => {
      const detail = detailVersion.current
      try {
        const list = await ipcApi.request('agent_task.list')
        if (disposed) return
        setTasks(list)
        let running = false
        if (selectedId && (following || list.some((task) => task.id === selectedId && isRunning(task)))) {
          const view = await ipcApi.request('agent_task.get', { taskId: selectedId })
          if (disposed) return
          if (detail === detailVersion.current) setSelected(view)
          running = !!view.running
        }
        failures = 0
        setLoadFailed(false)
        if (running || list.some(isRunning)) timer = setTimeout(poll, 700)
      } catch {
        if (disposed) return
        setLoadFailed(true)
        if (++failures <= 2) timer = setTimeout(poll, 1500)
      }
    }
    void poll()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [reload, selectedId, following])

  const closeReview = () => {
    setReview(null)
    setConfirmed([])
    setResumeSettings(emptyModel)
  }
  const handleResume = async (taskId: string, approved?: Task) => {
    if (resumingId || disabled) return
    setResumingId(taskId)
    setError(null)
    const version = ++detailVersion.current
    try {
      const task = approved ?? (await ipcApi.request('agent_task.get', { taskId })).task
      if (!task || task.id !== taskId) throw new Error(t('agent.tasks.card.loadFailed'))
      const uncertain = uncertainSteps(task)
      if (!approved && (uncertain.length || task.backend === 'model')) {
        setResumeSettings({ ...emptyModel, providerId: task.providerId ?? '', model: task.model ?? '' })
        setReview(task)
        return
      }
      if (uncertain.some((step) => !confirmed.includes(step.id))) return
      const view = await ipcApi.request('agent_task.resume', {
        taskId,
        background: true,
        ...(!task.backend && useHermes ? { useHermes: true } : {}),
        ...(task.backend === 'model' ? modelInput(resumeSettings) : {}),
        ...(uncertain.length ? { confirmStepIds: uncertain.map((step) => step.id) } : {})
      })
      if (version === detailVersion.current) setSelected(view)
      closeReview()
    } catch (reason) {
      closeReview()
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setResumingId(null)
      refresh()
    }
  }

  const handleCancel = async (taskId: string) => {
    if (cancellingId) return
    const version = ++detailVersion.current
    setCancellingId(taskId)
    setError(null)
    try {
      const view = await ipcApi.request('agent_task.cancel', { taskId })
      if (version === detailVersion.current) setSelected(view)
      refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setCancellingId(null)
    }
  }

  const handleInspect = async (taskId: string) => {
    setError(null)
    try {
      const version = ++detailVersion.current
      const view = await ipcApi.request('agent_task.get', { taskId })
      if (version === detailVersion.current) setSelected(view)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const handleEvaluate = async () => {
    if (evaluating || disabled) return
    setEvaluating(true)
    setError(null)
    try {
      setEvaluation(await ipcApi.request('agent_task.evaluate'))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setEvaluating(false)
    }
  }

  const parseSubagentItems = (
    raw: string
  ): Array<{ id: string; title: string; goal: string; timeoutMs?: number }> | undefined => {
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    if (lines.length === 0) return undefined
    return lines.map((line, index) => {
      const separator = line.indexOf('|')
      if (separator < 0) return { id: `subagent-${index + 1}`, title: line.slice(0, 200), goal: line }
      const title = line.slice(0, separator).trim() || `subagent-${index + 1}`
      const goal = line.slice(separator + 1).trim() || title
      return { id: `subagent-${index + 1}`, title, goal }
    })
  }
  const subagentItems = parseSubagentItems(subagentText)
  const canStart =
    !!goal.trim() &&
    (backend !== 'model' || catalog.valid(settings)) &&
    (backend !== 'subagent' || (subagentItems?.length ?? 0) > 0)

  const handleStart = async () => {
    if (starting || disabled || !goal.trim()) return
    setStarting(true)
    setError(null)
    try {
      const version = ++detailVersion.current
      const view = await ipcApi.request('agent_task.start', {
        goal: goal.trim(),
        backend,
        background: true,
        ...(backend === 'model' ? modelInput(settings) : {}),
        ...(backend === 'subagent' && subagentItems ? { subagentItems: [...subagentItems] } : {})
      })
      if (version === detailVersion.current) setSelected(view)
      setGoal('')
      setBackend('local')
      setSettings(manualModel)
      setSubagentText('')
      setShowComposer(false)
      refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setStarting(false)
    }
  }

  return (
    <section
      className="flex max-h-[42vh] shrink-0 flex-col gap-1.5 overflow-y-auto border-b border-border-subtle px-4 py-2"
      aria-label={t('agent_task.title')}
      data-testid="agent-task-recovery">
      <div className="flex flex-wrap items-center gap-2">
        <RotateCcw aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="text-xs font-semibold text-foreground">{t('agent_task.title')}</h2>
        <span className="text-xs text-muted-foreground" data-testid="agent-task-count">
          {t('agent.session.group.tasks')} {tasks.length} · {t('agent_task.resume')} {tasks.filter(isResumable).length}
        </span>
        <Button variant="ghost" size="sm" onClick={refresh} data-testid="agent-task-refresh">
          {t('common.refresh')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || starting || !!review}
          aria-expanded={showComposer}
          onClick={() => {
            setSettings((current) => ({ ...current, apiKey: '' }))
            setShowComposer((value) => !value)
          }}
          data-testid="agent-task-new">
          <Plus className="size-3.5" />
          {t('agent.session.new')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled || evaluating}
          onClick={() => void handleEvaluate()}
          aria-expanded={!!evaluation}
          data-testid="agent-task-evaluate">
          {evaluating ? t('common.loading') : t('agent_task.evaluate')}
        </Button>
        {tasks.some((task) => !task.backend && isResumable(task)) && (
          <label className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={useHermes}
              onChange={(event) => setUseHermes(event.target.checked)}
              data-testid="agent-task-use-hermes"
            />
            {t('agent.tasks.resume')} · WSL Hermes
          </label>
        )}
      </div>
      {showComposer && (
        <div
          className="flex flex-col gap-1.5 rounded-md border border-border-subtle bg-muted/30 p-2"
          data-testid="agent-task-composer">
          <label className="sr-only" htmlFor="agent-task-goal">
            {t('chat.input.slash_commands.antigravity.goal_title')}
          </label>
          <textarea
            id="agent-task-goal"
            data-testid="agent-task-goal"
            className="min-h-[48px] w-full resize-y rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground"
            placeholder={
              backend === 'local'
                ? t('richEditor.commands.taskList.description')
                : t('chat.input.slash_commands.antigravity.goal_title')
            }
            maxLength={4000}
            value={goal}
            disabled={disabled || starting}
            onChange={(event) => setGoal(event.target.value)}
          />
          {backend === 'subagent' && (
            <div className="flex flex-col gap-1">
              <textarea
                data-testid="agent-task-subagent-items"
                className="min-h-[48px] w-full resize-y rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground"
                placeholder={t('agent_task.subagent_items')}
                maxLength={8000}
                value={subagentText}
                disabled={disabled || starting}
                onChange={(event) => setSubagentText(event.target.value)}
              />
              <span className="text-[11px] text-muted-foreground">{t('agent_task.subagent_hint')}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              {t('models.detail.provider')}
              <select
                data-testid="agent-task-backend"
                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                value={backend}
                disabled={disabled || starting}
                onChange={(event) => {
                  setSettings((current) => ({ ...current, apiKey: '' }))
                  setBackend(event.target.value as AgentTaskStartInput['backend'])
                }}>
                <option value="local">
                  {t('local_agents.badge')} · {t('message.tools.activity.taskList')} · {t('common.preview')}
                </option>
                <option value="model">{t('agent_task.gateway')}</option>
                <option value="hermes">WSL Hermes</option>
                <option value="subagent">{t('agent_task.subagent')}</option>
              </select>
            </label>
            <Button
              variant="default"
              size="sm"
              className="ml-auto"
              disabled={disabled || starting || !canStart}
              onClick={() => void handleStart()}
              data-testid="agent-task-submit">
              {starting ? t('agent.tasks.runSummary.running') : t('agent.tasks.run')}
            </Button>
          </div>
          {backend === 'model' && (
            <ModelFields catalog={catalog} value={settings} onChange={setSettings} disabled={disabled || starting} />
          )}
        </div>
      )}
      {review && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeReview()
          }}>
          <DialogContent size="lg">
            <DialogHeader>
              <DialogTitle>{t('agent.tasks.resume')}</DialogTitle>
              <DialogDescription className="break-all">{review.goal}</DialogDescription>
            </DialogHeader>
            <div className="max-h-[60vh] space-y-3 overflow-auto text-sm">
              {review.backend === 'model' && (
                <ModelFields
                  locked
                  catalog={catalog}
                  value={resumeSettings}
                  onChange={setResumeSettings}
                  disabled={!!resumingId}
                />
              )}
              {!!uncertainSteps(review).length && <p role="alert">{t('agent_task.review')}</p>}
              {uncertainSteps(review).map((step) => (
                <label key={step.id} className="flex items-start gap-2 break-all">
                  <input
                    type="checkbox"
                    disabled={!!resumingId}
                    data-testid={'agent-task-confirm-step-' + step.id}
                    checked={confirmed.includes(step.id)}
                    onChange={(e) =>
                      setConfirmed(
                        e.target.checked ? [...confirmed, step.id] : confirmed.filter((id) => id !== step.id)
                      )
                    }
                  />
                  {step.title} {step.toolName}
                </label>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={!!resumingId} onClick={closeReview}>
                {t('common.cancel')}
              </Button>
              <Button
                data-testid="agent-task-confirm-resume"
                disabled={
                  disabled ||
                  !!resumingId ||
                  (review.backend === 'model' && !catalog.valid(resumeSettings)) ||
                  uncertainSteps(review).some((step) => !confirmed.includes(step.id))
                }
                onClick={() => void handleResume(review.id, review)}>
                {t('agent.tasks.resume')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {loadFailed && (
        <p role="alert" className="text-xs text-error">
          {t('agent.tasks.error.loadFailed')}
        </p>
      )}
      {tasks.length > 0 && (
        <ul className="flex max-h-40 shrink-0 flex-col gap-1 overflow-auto" data-testid="agent-task-list">
          {tasks.map((task) => (
            <li
              key={task.id}
              className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border-subtle px-2 py-1 text-xs"
              data-testid="agent-task-row"
              data-state={task.state}>
              <span className="shrink-0 rounded-full border border-border-subtle bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {t(STATE_LABELS[task.state])}
              </span>
              <span className="min-w-24 flex-1 truncate" title={task.goal}>
                {task.goal || task.id}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {t('agent.right_pane.status.task_progress_compact', {
                  current: task.completedStepCount,
                  total: task.stepCount
                })}{' '}
                · {t('agent_task.attempts')} {task.attempt}/{task.maxAttempts}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleInspect(task.id)}
                data-testid="agent-task-inspect">
                {t('error.details')}
              </Button>
              {isRunning(task) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={cancellingId !== null}
                  onClick={() => void handleCancel(task.id)}
                  data-testid="agent-task-cancel">
                  <Square className="size-3.5" />
                  {cancellingId === task.id ? t('agent.right_pane.info.desktop_control.stopping') : t('common.stop')}
                </Button>
              )}
              {isResumable(task) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled || resumingId !== null}
                  onClick={() => void handleResume(task.id)}
                  data-testid="agent-task-resume">
                  <Play className="size-3.5" />
                  {resumingId === task.id ? t('common.loading') : t('agent.tasks.resume')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="text-xs text-error" role="alert" data-testid="agent-task-error">
          {error}
        </p>
      )}
      {selected?.task && (
        <div
          data-testid="agent-task-details"
          data-state={selected.task.state}
          className="flex max-h-32 shrink-0 flex-col gap-1 overflow-auto rounded-md border border-border-subtle bg-muted/40 px-2 py-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{selected.task.goal}</span>
            <span className="shrink-0 text-muted-foreground">
              <span role="status">{t(STATE_LABELS[selected.task.state])}</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  detailVersion.current++
                  setSelected(null)
                }}>
                {t('common.close')}
              </Button>
            </span>
          </div>
          {selected.task.lastError && <span className="text-error">{selected.task.lastError}</span>}
          {selected.task.result && (
            <pre
              className="max-h-24 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background p-1.5 font-mono text-[11px]"
              data-testid="agent-task-result">
              {selected.task.result}
            </pre>
          )}
          {selected.task.plan?.steps.map((step) => (
            <div key={step.id} className="flex items-center gap-2 text-muted-foreground">
              <span className="max-w-[40%] shrink-0 break-words">
                {t(STATE_LABELS[step.status.toUpperCase() as keyof typeof STATE_LABELS])}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {step.title}
                {step.toolName ? ` · ${step.toolName}` : ''}
              </span>
            </div>
          ))}
          {selected.events.length > 0 && <span className="text-muted-foreground">{selected.events.at(-1)?.type}</span>}
        </div>
      )}
      {evaluation && (
        <div
          className="rounded-md border border-border-subtle bg-muted/40 px-2 py-1.5 text-xs"
          data-testid="agent-task-evaluation">
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium">{t('agent_task.evaluate')}</span>
            <Button variant="ghost" size="sm" onClick={() => setEvaluation(null)}>
              {t('common.close')}
            </Button>
            <span className="text-muted-foreground" data-testid="agent-eval-summary">
              {evaluation.passed}/{evaluation.total} {t('settings.doctor.status.pass')}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-muted-foreground" data-testid="agent-eval-metrics">
            <span>
              {t('agent_task.success')} {(evaluation.metrics.taskSuccessRate * 100).toFixed(0)}%
            </span>
            <span>
              {t('agent_task.recovery')} {(evaluation.metrics.recoveryRate * 100).toFixed(0)}%
            </span>
            <span>
              {t('agent_task.tools')} {(evaluation.metrics.toolAccuracy * 100).toFixed(0)}%
            </span>
            <span>
              {t('agent_task.plan')} {(evaluation.metrics.planningQuality * 100).toFixed(0)}%
            </span>
            <span>
              {t('agent_task.memory')} {(evaluation.metrics.memoryAccuracy * 100).toFixed(0)}%
            </span>
            <span>
              {t('chat.message.token_details.cost')} {evaluation.metrics.executionCost}
            </span>
            <span>
              {t('agent_task.latency')} {evaluation.metrics.latencyMs}ms
            </span>
            <span>
              {t('agent_task.violations')} {evaluation.metrics.safetyViolations}
            </span>
          </div>
        </div>
      )}
    </section>
  )
}
