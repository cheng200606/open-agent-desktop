/**
 * Main-process service for durable generic Agent Tasks (Phase 2).
 *
 * Owns the AgentTaskStore under `<userdata>/AgentRuntime/tasks`, marks
 * interrupted tasks PAUSED on first access after a restart, and resumes a
 * PAUSED task through a real AgentRuntime planner/executor pair.
 *
 * Default executor: the local Core tool executor (deterministic, no external
 * service). Hermes ACP execution is explicit/opt-in (`useHermes: true`) through
 * the existing Task Workbench WSL Hermes bridge, or can be supplied directly by
 * callers/tests via a planner/executor override.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { application } from '@application'
import { loggerService } from '@logger'
import { createAgentTask, transitionAgentTask } from '@shared/ai/runtime/agentTask'
import type { AgentTaskEvent, AgentTaskRecord } from '@shared/ai/runtime/agentTask'
import { AgentTaskStore } from '@shared/ai/runtime/agentTaskStore'
import type { AgentTaskRecoverySummary, AgentTaskStartInput } from '@shared/ipc/schemas/agentTask'

import { createCoreAgentEventObserver } from '../core'
import { AgentRuntime, type AgentPlanner, type AgentStepExecutor } from './agentRuntime'
import { createHermesExecutor, createHermesPlanner, type HermesRuntimeAdapterOptions } from './hermesRuntimeAdapter'
import { createExplicitStepPlanner, createCoreToolExecutor } from './localToolRuntime'
import {
  type ChatCompletionFn,
  createModelPlanner,
  createModelReflector,
  createModelStepExecutor,
  createOpenAiCompatibleChat
} from './modelPlanner'
import type { SubagentRunner } from './subagentManager'
import { createSubagentTaskExecutor, createSubagentTaskPlanner, type SubagentTaskItem } from './subagentTaskRuntime'

const logger = loggerService.withContext('AgentTaskRecoveryService')

export interface AgentTaskExecutorOverride {
  readonly planner?: AgentPlanner
  readonly executor?: AgentStepExecutor
  readonly maxAttempts?: number
}

export interface AgentTaskResumeOptions extends Pick<
  AgentTaskStartInput,
  'providerId' | 'model' | 'gatewayUrl' | 'apiKey' | 'background'
> {
  readonly confirmStepIds?: readonly string[]
  /** Route execution through the WSL Hermes ACP bridge instead of the local tool executor. */
  readonly useHermes?: boolean
  /** Explicit Hermes bridge options; defaults to the Task Workbench runtime bridge. */
  readonly hermes?: HermesRuntimeAdapterOptions
  /** Sub-agent work items for a `subagent` task, used only when no plan was persisted. */
  readonly subagentItems?: readonly SubagentTaskItem[]
  /** Maximum parallel sub-agents (default 3). */
  readonly maxConcurrency?: number
  /** Per-sub-agent timeout in milliseconds. */
  readonly subagentTimeoutMs?: number
  /** Explicit read-only sub-agent runner (tests/caller injection). */
  readonly subagentRunner?: SubagentRunner
}

export interface AgentTaskService {
  readonly store: AgentTaskStore
  recoverInterrupted(): AgentTaskRecord[]
  list(): AgentTaskRecoverySummary[]
  get(taskId: string): { readonly task: AgentTaskRecord | null; readonly events: readonly AgentTaskEvent[] }
  start(input: AgentTaskStartInput): Promise<AgentTaskRecord>
  resume(
    taskId: string,
    override?: AgentTaskExecutorOverride,
    options?: AgentTaskResumeOptions
  ): Promise<AgentTaskRecord>
  /** Requests cooperative cancellation of a running task. */
  cancel(taskId: string): AgentTaskRecord | null
  /** Whether a task is currently executing in this process. */
  isRunning(taskId: string): boolean
}

function summarize(task: AgentTaskRecord): AgentTaskRecoverySummary {
  const steps = task.plan?.steps ?? []
  return {
    id: task.id,
    goal: task.goal,
    state: task.state,
    attempt: task.attempt,
    maxAttempts: task.maxAttempts,
    updatedAt: task.updatedAt,
    ...(task.lastError ? { lastError: task.lastError } : {}),
    stepCount: steps.length,
    completedStepCount: steps.filter((step) => step.status === 'completed').length,
    hasResult: Boolean(task.result?.trim())
  }
}

/**
 * Default planner used when resuming without an explicit plan: continues from
 * the persisted plan when present, otherwise plans a single local step.
 */
function planItemsFromTask(task: AgentTaskRecord): SubagentTaskItem[] {
  return (task.plan?.steps ?? [])
    .filter((step) => step.id.startsWith('subagent-'))
    .map((step) => ({
      id: step.id.slice('subagent-'.length),
      title: step.title.replace(/^subagent:\s*/, ''),
      goal: step.description ?? step.title
    }))
}

function defaultPlannerFor(task: AgentTaskRecord): AgentPlanner {
  if (task.plan && task.plan.steps.length > 0) {
    const persistedPlan = task.plan
    return () => persistedPlan
  }
  return createExplicitStepPlanner([{ title: `resume ${task.goal}` }])
}

export class DesktopAgentTaskService implements AgentTaskService {
  readonly store: AgentTaskStore
  private recovered = false
  private readonly baseDir: string
  /** One controller per in-flight task; serves as both cancel handle and execution lock. */
  private readonly running = new Map<string, AbortController>()

  constructor(options: { readonly baseDir?: string } = {}) {
    this.baseDir = options.baseDir ?? path.join(application.getPath('app.userdata'), 'AgentRuntime', 'tasks')
    this.store = new AgentTaskStore({
      baseDir: this.baseDir,
      onRecoveryError: (taskId) => logger.warn('Agent task recovery failed', { taskId })
    })
  }

  isRunning(taskId: string): boolean {
    return this.running.has(taskId)
  }

  /**
   * Cooperative cancellation: aborts the runtime's signal (checked between plan/steps)
   * and the underlying model/ACP call. The runtime still owns the final state transition.
   */
  cancel(taskId: string): AgentTaskRecord | null {
    const controller = this.running.get(taskId)
    if (controller) controller.abort()
    return this.store.get(taskId) ?? null
  }

  /** Reserves a task for execution; throws if it is already running in this process. */
  private beginRun(taskId: string): AbortController {
    if (this.running.has(taskId)) throw new Error(`Agent task ${taskId} is already running`)
    const controller = new AbortController()
    this.running.set(taskId, controller)
    return controller
  }

  private endRun(taskId: string, controller: AbortController): void {
    if (this.running.get(taskId) === controller) this.running.delete(taskId)
  }

  recoverInterrupted(): AgentTaskRecord[] {
    if (this.recovered) return []
    this.recovered = true
    try {
      return this.store.recoverInterrupted()
    } catch (error) {
      logger.warn('recoverInterrupted failed', error as Error)
      return []
    }
  }

  list(): AgentTaskRecoverySummary[] {
    this.recoverInterrupted()
    return this.store
      .list()
      .map((task) => ({ ...summarize(task), backend: task.backend, running: this.isRunning(task.id) }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  get(taskId: string): { readonly task: AgentTaskRecord | null; readonly events: readonly AgentTaskEvent[] } {
    this.recoverInterrupted()
    return {
      task: this.store.get(taskId) ?? null,
      events: this.store.events(taskId)
    }
  }

  private async resolveHermesOptions(
    existing: AgentTaskRecord,
    options: AgentTaskResumeOptions
  ): Promise<HermesRuntimeAdapterOptions> {
    if (options.hermes) return options.hermes
    const { getTaskWorkbenchRuntime } = await import('@main/ai/taskWorkbench/taskWorkbenchRuntime')
    const workbench = getTaskWorkbenchRuntime()
    await workbench.ensureReady()
    const bridge = workbench.bridge
    if (!bridge || workbench.info.mode !== 'hermes' || workbench.info.isolation?.status !== 'passed') {
      throw new Error('Hermes runtime is not ready. Complete WSL Hermes configuration and isolation checks first.')
    }
    const cwd = path.join(this.baseDir, 'hermes-workspaces', existing.id)
    fs.mkdirSync(path.join(cwd, 'inputs'), { recursive: true })
    return {
      bridge,
      model: workbench.info.config?.model ?? 'deepseek-v4.1-flash',
      cwd,
      projectId: `agent-task:${existing.id}`
    }
  }

  private async modelConfig(input: AgentTaskResumeOptions) {
    if (input.providerId !== undefined) {
      if (!input.model || input.gatewayUrl !== undefined || input.apiKey !== undefined)
        throw new Error('Configured models cannot override gateway or credentials')
      const { configuredTaskModel } = await import('./configuredTaskModel')
      return configuredTaskModel(input.providerId, input.model)
    }
    if (!input.gatewayUrl?.trim() || !input.model?.trim())
      throw new Error('Model backend requires gatewayUrl and model')
    const chat = createOpenAiCompatibleChat({ baseUrl: input.gatewayUrl, model: input.model, apiKey: input.apiKey })
    const endpointHash = crypto
      .createHash('sha256')
      .update(new URL(input.gatewayUrl).href.replace(/\/+$/, ''))
      .digest('hex')
    return { chat, endpointHash, model: input.model }
  }

  private async resolvePlan(
    existing: AgentTaskRecord,
    override: AgentTaskExecutorOverride,
    options: AgentTaskResumeOptions,
    signal: AbortSignal,
    chat?: ChatCompletionFn
  ) {
    const saved = existing.plan?.steps.length ? defaultPlannerFor(existing) : undefined
    if (existing.backend === 'model') {
      if (!chat) throw new Error('Missing model connection')
      return {
        planner: saved ?? createModelPlanner(chat),
        executor: createModelStepExecutor(chat),
        reflector: createModelReflector(chat)
      }
    }
    if (existing.backend === 'subagent') {
      const items = options.subagentItems
      if (!saved && (!items || items.length === 0)) throw new Error('Subagent backend requires subagentItems')
      const planner = override.planner ?? saved ?? createSubagentTaskPlanner(items ?? [])
      const executor =
        override.executor ??
        createSubagentTaskExecutor({
          items: items ?? planItemsFromTask(existing),
          ...(options.maxConcurrency !== undefined ? { runtime: { maxConcurrency: options.maxConcurrency } } : {}),
          ...(options.subagentRunner !== undefined ? { runtime: { runner: options.subagentRunner } } : {}),
          ...(options.subagentTimeoutMs !== undefined
            ? { runtime: { defaultTimeoutMs: options.subagentTimeoutMs } }
            : {}),
          ...(chat ? { runtime: { chat } } : {})
        })
      return { planner, executor, reflector: undefined }
    }
    const hermes = existing.backend === 'hermes' || (!existing.backend && (options.useHermes || options.hermes))
    const planner = override.planner ?? saved ?? (hermes ? createHermesPlanner() : defaultPlannerFor(existing))
    let executor = override.executor
    if (!executor && hermes) {
      const config = await this.resolveHermesOptions(existing, options)
      const prior = config.sessionInput?.signal
      executor = createHermesExecutor({
        ...config,
        sessionInput: { ...config.sessionInput, signal: prior ? AbortSignal.any([prior, signal]) : signal }
      })
    }
    return { planner, executor: executor ?? createCoreToolExecutor(), reflector: undefined }
  }

  private launch(
    task: AgentTaskRecord,
    override: AgentTaskExecutorOverride,
    options: AgentTaskResumeOptions,
    chat?: ChatCompletionFn
  ) {
    const controller = this.beginRun(task.id)
    const execute = async () => {
      try {
        const plan = await this.resolvePlan(task, override, options, controller.signal, chat)
        const runtime = new AgentRuntime({
          ...plan,
          maxAttempts: override.maxAttempts ?? task.maxAttempts,
          signal: controller.signal,
          store: this.store,
          onEvent: createCoreAgentEventObserver({ taskId: task.id })
        })
        return (await runtime.run(task.goal, task)).task
      } catch (error) {
        const current = this.store.get(task.id) ?? task
        const failure = transitionAgentTask(
          current,
          controller.signal.aborted ? 'CANCELLED' : 'FAILED',
          new Date().toISOString(),
          'Could not start or persist the task. Check the selected backend.'
        )
        if (failure.event) {
          try {
            this.store.commit(failure.record, [failure.event])
          } catch {
            // Last-resort snapshot write; the event log may still be ahead and is reconciled on restart.
            this.store.save(failure.record)
          }
        }
        if (!options.background && !controller.signal.aborted) throw error
        return failure.record
      } finally {
        this.endRun(task.id, controller)
      }
    }
    const finished = execute()
    if (!options.background) return finished
    void finished.catch(() => logger.error('Could not persist background task', { taskId: task.id }))
    return Promise.resolve(task)
  }

  async start(input: AgentTaskStartInput): Promise<AgentTaskRecord> {
    this.recoverInterrupted()
    const goal = input.goal.trim()
    if (!goal) throw new Error('A task goal is required')
    if (input.backend !== 'model' && input.providerId !== undefined) throw new Error('Invalid model backend')
    const config =
      input.backend === 'model' || (input.backend === 'subagent' && input.gatewayUrl !== undefined)
        ? await this.modelConfig(input)
        : undefined
    const task: AgentTaskRecord = {
      ...createAgentTask({
        id: 'agent-' + crypto.randomUUID(),
        goal,
        maxAttempts: Math.min(input.maxAttempts ?? 3, 3)
      }),
      backend: input.backend,
      ...(config ? { providerId: input.providerId, model: config.model, endpointHash: config.endpointHash } : {})
    }
    if (input.backend === 'local') {
      const plan = await createExplicitStepPlanner((input.steps ?? [goal]).map((title) => ({ title })))({
        goal,
        attempt: 0
      })
      return this.launch(this.store.create({ ...task, plan }), {}, input)
    }
    if (input.backend === 'subagent') {
      const items = input.subagentItems ?? []
      if (items.length === 0) throw new Error('Subagent backend requires at least one subagent item')
      const plan = await createSubagentTaskPlanner(items)({ goal, attempt: 0 })
      const subagentOptions: AgentTaskResumeOptions = {
        ...input,
        subagentItems: items,
        ...(input.maxConcurrency !== undefined ? { maxConcurrency: input.maxConcurrency } : {}),
        ...(input.subagentTimeoutMs !== undefined ? { subagentTimeoutMs: input.subagentTimeoutMs } : {})
      }
      // Subagent acceptance may use the model gateway when supplied, but no model is required.
      return this.launch(this.store.create({ ...task, plan }), {}, subagentOptions, config?.chat)
    }
    this.store.create(task)
    return this.launch(task, {}, input, config?.chat)
  }

  async resume(
    taskId: string,
    override: AgentTaskExecutorOverride = {},
    options: AgentTaskResumeOptions = {}
  ): Promise<AgentTaskRecord> {
    this.recoverInterrupted()
    const config =
      options.providerId !== undefined || options.gatewayUrl !== undefined ? await this.modelConfig(options) : undefined
    const existing = this.store.get(taskId)
    if (!existing) throw new Error('Agent task not found: ' + taskId)
    if (this.isRunning(taskId)) throw new Error('Agent task is already running')
    if (['COMPLETED', 'FAILED', 'CANCELLED'].includes(existing.state))
      throw new Error('Agent task is already terminal (' + existing.state + ')')
    if (existing.state !== 'PAUSED' && existing.state !== 'PENDING')
      throw new Error('Agent task cannot be resumed from state ' + existing.state)
    if (existing.backend && options.useHermes && existing.backend !== 'hermes')
      throw new Error('Cannot switch the original backend')
    if (existing.backend === 'model') {
      if (!config || options.providerId !== existing.providerId)
        throw new Error('Use the original model and gateway to resume')
      if (config.endpointHash !== existing.endpointHash || config.model !== existing.model)
        throw new Error('Use the original model and gateway to resume')
    }
    const unknown =
      existing.plan?.steps
        .filter((step) => step.status === 'running' || step.status === 'failed')
        .map((step) => step.id) ?? []
    const confirmed = options.confirmStepIds ?? []
    if (unknown.length !== confirmed.length || unknown.some((id) => !confirmed.includes(id)))
      throw new Error('Confirm interrupted steps before resuming')
    if (existing.backend !== 'model' && existing.backend !== 'subagent' && config)
      throw new Error('Cannot switch the original backend')
    return this.launch(existing, override, options, config?.chat)
  }
}

let cached: DesktopAgentTaskService | null = null

export function getAgentTaskService(): DesktopAgentTaskService {
  if (!cached) cached = new DesktopAgentTaskService()
  return cached
}

/** Test-only hook to drop the cached service between isolated runs. */
export function resetAgentTaskServiceForTest(): void {
  cached = null
}
