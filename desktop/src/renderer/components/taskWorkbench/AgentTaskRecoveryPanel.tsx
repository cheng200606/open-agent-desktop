import { Play, Plus, RotateCcw, Square } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { Button } from '@cherrystudio/ui'
import { ipcApi } from '@renderer/ipc'
import type { AgentEvaluationReport } from '@shared/ai/runtime/agentEvaluator'
import type { AgentTaskView } from '@shared/ipc/schemas/agentTask'
import type { AgentTaskRecoverySummary, AgentTaskStartInput } from '@shared/ipc/schemas/agentTask'

const STATE_LABELS: Record<AgentTaskRecoverySummary['state'], string> = {
  PENDING: '待规划',
  PLANNING: '规划中',
  RUNNING: '执行中',
  WAITING_FOR_TOOL: '等待工具',
  WAITING_FOR_APPROVAL: '等待审批',
  PAUSED: '已暂停',
  RETRYING: '重试中',
  COMPLETED: '已完成',
  FAILED: '失败',
  CANCELLED: '已取消'
}

function isResumable(task: AgentTaskRecoverySummary): boolean {
  return task.state === 'PAUSED' || task.state === 'PENDING'
}

function isRunning(task: AgentTaskRecoverySummary): boolean {
  return (
    task.state === 'RUNNING' ||
    task.state === 'PLANNING' ||
    task.state === 'RETRYING' ||
    task.state === 'WAITING_FOR_TOOL' ||
    task.state === 'WAITING_FOR_APPROVAL'
  )
}

/**
 * Lists durable generic Agent Tasks and lets the user explicitly resume paused tasks.
 * This is the recovery UI for the Phase 2 AgentRuntime (independent from the frozen
 * file-task workbench task list).
 */
export function AgentTaskRecoveryPanel({ disabled = false }: { readonly disabled?: boolean }) {
  const [tasks, setTasks] = useState<AgentTaskRecoverySummary[]>([])
  const [error, setError] = useState<string | null>(null)
  const [resumingId, setResumingId] = useState<string | null>(null)
  const [selected, setSelected] = useState<AgentTaskView | null>(null)
  const [useHermes, setUseHermes] = useState(false)
  const [showComposer, setShowComposer] = useState(false)
  const [goal, setGoal] = useState('')
  const [backend, setBackend] = useState<AgentTaskStartInput['backend']>('local')
  const [gatewayUrl, setGatewayUrl] = useState('http://127.0.0.1:8787/v1')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [starting, setStarting] = useState(false)
  const [cancellingId, setCancellingId] = useState<string | null>(null)
  const [evaluating, setEvaluating] = useState(false)
  const [evaluation, setEvaluation] = useState<AgentEvaluationReport | null>(null)

  const refresh = useCallback(async () => {
    try {
      const list = await ipcApi.request('agent_task.list')
      setTasks(list)
    } catch {
      // Agent task IPC may be unavailable in older builds/tests; keep the panel quiet.
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleResume = async (taskId: string) => {
    if (resumingId || disabled) return
    setResumingId(taskId)
    setError(null)
    try {
      const view = await ipcApi.request('agent_task.resume', { taskId, ...(useHermes ? { useHermes: true } : {}) })
      setSelected(view)
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setResumingId(null)
    }
  }

  const handleCancel = async (taskId: string) => {
    if (cancellingId || disabled) return
    setCancellingId(taskId)
    setError(null)
    try {
      const view = await ipcApi.request('agent_task.cancel', { taskId })
      setSelected(view)
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setCancellingId(null)
    }
  }

  const handleInspect = async (taskId: string) => {
    setError(null)
    try {
      setSelected(await ipcApi.request('agent_task.get', { taskId }))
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

  const handleStart = async () => {
    if (starting || disabled || !goal.trim()) return
    setStarting(true)
    setError(null)
    try {
      const input: {
        goal: string
        backend: AgentTaskStartInput['backend']
        gatewayUrl?: string
        model?: string
        apiKey?: string
      } = { goal: goal.trim(), backend }
      if (backend === 'model') {
        if (!gatewayUrl.trim() || !model.trim()) {
          throw new Error('模型网关地址与模型名称不能为空')
        }
        input.gatewayUrl = gatewayUrl.trim()
        input.model = model.trim()
        if (apiKey.trim()) input.apiKey = apiKey.trim()
      }
      const view = await ipcApi.request('agent_task.start', input)
      setSelected(view)
      setGoal('')
      setApiKey('')
      setShowComposer(false)
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setStarting(false)
    }
  }

  return (
    <section
      className="flex shrink-0 flex-col gap-1.5 border-b border-border-subtle px-4 py-2"
      aria-label="通用 Agent 任务恢复"
      data-testid="agent-task-recovery">
      <div className="flex items-center gap-2">
        <RotateCcw aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="text-xs font-semibold text-foreground">通用 Agent 任务</h2>
        <span className="text-xs text-muted-foreground" data-testid="agent-task-count">
          {tasks.length} 项任务 · {tasks.filter(isResumable).length} 项可恢复
        </span>
        <Button variant="ghost" size="sm" onClick={() => void refresh()} data-testid="agent-task-refresh">
          刷新
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={disabled || starting}
          onClick={() => setShowComposer((value) => !value)}
          data-testid="agent-task-new">
          <Plus className="size-3.5" />
          新任务
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={disabled || evaluating}
          onClick={() => void handleEvaluate()}
          data-testid="agent-task-evaluate">
          {evaluating ? '评估中…' : '评测'}
        </Button>
        <label className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground" title="通过已配置的 WSL Hermes 执行恢复任务（需要隔离检查通过）">
          <input
            type="checkbox"
            checked={useHermes}
            onChange={(event) => setUseHermes(event.target.checked)}
            data-testid="agent-task-use-hermes"
          />
          使用 Hermes
        </label>
      </div>
      {showComposer && (
        <div className="flex flex-col gap-1.5 rounded-md border border-border-subtle bg-muted/30 p-2" data-testid="agent-task-composer">
          <label className="sr-only" htmlFor="agent-task-goal">
            通用 Agent 任务目标
          </label>
          <textarea
            id="agent-task-goal"
            data-testid="agent-task-goal"
            className="min-h-[48px] w-full resize-y rounded-lg border border-border bg-background px-2 py-1.5 text-xs text-foreground"
            placeholder="输入任务目标，例如：整理本周的未完成事项并给出结论"
            value={goal}
            disabled={disabled || starting}
            onChange={(event) => setGoal(event.target.value)}
          />
          <div className="flex items-center gap-2">
            <label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              执行后端
              <select
                data-testid="agent-task-backend"
                className="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                value={backend}
                disabled={disabled || starting}
                onChange={(event) => setBackend(event.target.value as AgentTaskStartInput['backend'])}>
                <option value="local">本地工具</option>
                <option value="model">模型网关</option>
                <option value="hermes">WSL Hermes</option>
              </select>
            </label>
            <Button
              variant="default"
              size="sm"
              className="ml-auto"
              disabled={disabled || starting || !goal.trim()}
              onClick={() => void handleStart()}
              data-testid="agent-task-submit">
              {starting ? '执行中…' : '发送任务'}
            </Button>
          </div>
          {backend === 'model' && (
            <div className="flex flex-wrap items-center gap-1.5" data-testid="agent-task-model-fields">
              <input
                aria-label="模型网关地址"
                data-testid="agent-task-gateway"
                className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                placeholder="http://127.0.0.1:8787/v1"
                value={gatewayUrl}
                disabled={disabled || starting}
                onChange={(event) => setGatewayUrl(event.target.value)}
              />
              <input
                aria-label="模型名称"
                data-testid="agent-task-model"
                className="w-32 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                placeholder="模型名称"
                value={model}
                disabled={disabled || starting}
                onChange={(event) => setModel(event.target.value)}
              />
              <input
                aria-label="API Key（可选）"
                data-testid="agent-task-apikey"
                type="password"
                className="w-32 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
                placeholder="API Key（可选）"
                value={apiKey}
                disabled={disabled || starting}
                onChange={(event) => setApiKey(event.target.value)}
              />
            </div>
          )}
        </div>
      )}
      {tasks.length > 0 && (
        <ul className="flex max-h-40 flex-col gap-1 overflow-auto" data-testid="agent-task-list">
          {tasks.map((task) => (
            <li
              key={task.id}
              className="flex min-w-0 items-center gap-2 rounded-md border border-border-subtle px-2 py-1 text-xs"
              data-testid="agent-task-row"
              data-state={task.state}>
              <span className="shrink-0 rounded-full border border-border-subtle bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {STATE_LABELS[task.state] ?? task.state}
              </span>
              <span className="min-w-0 flex-1 truncate" title={task.goal}>
                {task.goal || task.id}
              </span>
              <span className="shrink-0 text-muted-foreground">
                {task.completedStepCount}/{task.stepCount} 步 · 尝试 {task.attempt}/{task.maxAttempts}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void handleInspect(task.id)}
                data-testid="agent-task-inspect">
                详情
              </Button>
              {isRunning(task) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={disabled || cancellingId !== null}
                  onClick={() => void handleCancel(task.id)}
                  data-testid="agent-task-cancel">
                  <Square className="size-3.5" />
                  {cancellingId === task.id ? '停止中…' : '停止'}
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
                  {resumingId === task.id ? '恢复中…' : '恢复'}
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
        <div className="flex max-h-32 flex-col gap-1 overflow-auto rounded-md border border-border-subtle bg-muted/40 px-2 py-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-medium">{selected.task.goal}</span>
            <span className="shrink-0 text-muted-foreground">{selected.task.state}</span>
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
              <span className="w-14 shrink-0">{step.status}</span>
              <span className="min-w-0 flex-1 truncate">
                {step.title}
                {step.toolName ? ` · ${step.toolName}` : ''}
              </span>
            </div>
          ))}
          {selected.events.length > 0 && (
            <span className="text-muted-foreground">最近事件：{selected.events.at(-1)?.type}</span>
          )}
        </div>
      )}
      {evaluation && (
        <div className="rounded-md border border-border-subtle bg-muted/40 px-2 py-1.5 text-xs" data-testid="agent-task-evaluation">
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium">Agent 评测报告</span>
            <span className="text-muted-foreground" data-testid="agent-eval-summary">
              {evaluation.passed}/{evaluation.total} 通过
            </span>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-muted-foreground" data-testid="agent-eval-metrics">
            <span>任务成功率 {(evaluation.metrics.taskSuccessRate * 100).toFixed(0)}%</span>
            <span>恢复率 {(evaluation.metrics.recoveryRate * 100).toFixed(0)}%</span>
            <span>工具准确率 {(evaluation.metrics.toolAccuracy * 100).toFixed(0)}%</span>
            <span>规划质量 {(evaluation.metrics.planningQuality * 100).toFixed(0)}%</span>
            <span>记忆准确率 {(evaluation.metrics.memoryAccuracy * 100).toFixed(0)}%</span>
            <span>执行成本 {evaluation.metrics.executionCost}</span>
            <span>延迟 {evaluation.metrics.latencyMs}ms</span>
            <span>安全违规 {evaluation.metrics.safetyViolations}</span>
          </div>
        </div>
      )}
    </section>
  )
}
