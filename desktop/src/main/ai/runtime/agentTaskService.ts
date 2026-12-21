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
import { createAgentTask } from '@shared/ai/runtime/agentTask'
import { AgentTaskStore } from '@shared/ai/runtime/agentTaskStore'
import type { AgentTaskEvent, AgentTaskRecord } from '@shared/ai/runtime/agentTask'
import type { AgentTaskRecoverySummary, AgentTaskStartInput } from '@shared/ipc/schemas/agentTask'

import { createCoreAgentEventObserver } from '../core'
import { AgentRuntime, type AgentPlanner, type AgentReflector, type AgentStepExecutor } from './agentRuntime'
import { createHermesExecutor, createHermesPlanner, type HermesRuntimeAdapterOptions } from './hermesRuntimeAdapter'
import { createExplicitStepPlanner, createCoreToolExecutor } from './localToolRuntime'
import {
  createModelPlanner,
  createModelReflector,
  createModelStepExecutor,
  createOpenAiCompatibleChat
} from './modelPlanner'

const logger = loggerService.withContext('AgentTaskRecoveryService')

export interface AgentTaskExecutorOverride {
  readonly planner?: AgentPlanner
  readonly executor?: AgentStepExecutor
  readonly maxAttempts?: number
}

export interface AgentTaskResumeOptions {
  /** Route execution through the WSL Hermes ACP bridge instead of the local tool executor. */
  readonly useHermes?: boolean
  /** Explicit Hermes bridge options; defaults to the Task Workbench runtime bridge. */
  readonly hermes?: HermesRuntimeAdapterOptions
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
function defaultPlannerFor(task: AgentTaskRecord): AgentPlanner {
  if (task.plan && task.plan.steps.length > 0) {
    const persistedPlan = task.plan
    return ({ goal }) => ({
      id: `plan-${Date.now().toString(36)}`,
      goal,
      createdAt: new Date().toISOString(),
      steps: persistedPlan.steps.map((step) => ({ ...step, status: 'pending' as const }))
    })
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
    this.store = new AgentTaskStore({ baseDir: this.baseDir })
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
      .map(summarize)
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
    if (!bridge) {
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

  private async resolvePlan(
    existing: AgentTaskRecord,
    override: AgentTaskExecutorOverride,
    options: AgentTaskResumeOptions
  ): Promise<{ planner: AgentPlanner; executor: AgentStepExecutor; reflector?: AgentReflector }> {
    const planner = override.planner ?? (options.useHermes || options.hermes ? createHermesPlanner() : defaultPlannerFor(existing))
    let executor = override.executor
    if (!executor) {
      if (options.useHermes || options.hermes) {
        executor = createHermesExecutor(await this.resolveHermesOptions(existing, options))
      } else {
        executor = createCoreToolExecutor()
      }
    }
    return { planner, executor }
  }

  /**
   * Creates and immediately runs a new general Agent Task. Backends:
   * - local: explicit step planner (or provided steps) + Core tool executor
   * - model: model-backed planner/reflector/executor via an OpenAI-compatible gateway
   * - hermes: existing WSL Hermes ACP bridge (requires verified isolation)
   */
  async start(input: AgentTaskStartInput): Promise<AgentTaskRecord> {
    this.recoverInterrupted()
    const goal = input.goal.trim()
    const task = createAgentTask({
      id: `agent-${crypto.randomUUID()}`,
      goal,
      maxAttempts: input.maxAttempts ?? 3
    })
    this.store.create(task)

    let planner: AgentPlanner
    let executor: AgentStepExecutor
    let reflector: AgentReflector | undefined

    if (input.backend === 'model') {
      if (!input.gatewayUrl || !input.model) {
        throw new Error('Model backend requires gatewayUrl and model')
      }
      const chat = createOpenAiCompatibleChat({
        baseUrl: input.gatewayUrl,
        model: input.model,
        ...(input.apiKey ? { apiKey: input.apiKey } : {})
      })
      planner = createModelPlanner(chat)
      executor = createModelStepExecutor(chat)
      reflector = createModelReflector(chat)
    } else if (input.backend === 'hermes') {
      planner = createHermesPlanner()
      executor = createHermesExecutor(await this.resolveHermesOptions(task, { useHermes: true }))
    } else {
      planner = input.steps?.length
        ? createExplicitStepPlanner(input.steps.map((title) => ({ title })))
        : createExplicitStepPlanner([{ title: `work on ${goal}` }])
      executor = createCoreToolExecutor()
    }

    const controller = this.beginRun(task.id)
    const runtime = new AgentRuntime({
      planner,
      executor,
      ...(reflector ? { reflector } : {}),
      maxAttempts: task.maxAttempts,
      signal: controller.signal,
      store: this.store,
      onEvent: createCoreAgentEventObserver({ taskId: task.id })
    })
    try {
      const result = await runtime.run(goal, task)
      return result.task
    } finally {
      this.endRun(task.id, controller)
    }
  }

  async resume(
    taskId: string,
    override: AgentTaskExecutorOverride = {},
    options: AgentTaskResumeOptions = {}
  ): Promise<AgentTaskRecord> {
    this.recoverInterrupted()
    const existing = this.store.get(taskId)
    if (!existing) throw new Error(`Agent task not found: ${taskId}`)
    if (existing.state === 'COMPLETED' || existing.state === 'FAILED' || existing.state === 'CANCELLED') {
      throw new Error(`Agent task ${taskId} is already terminal (${existing.state})`)
    }
    if (existing.state !== 'PAUSED' && existing.state !== 'PENDING') {
      throw new Error(`Agent task ${taskId} cannot be resumed from state ${existing.state}`)
    }

    const controller = this.beginRun(taskId)
    const { planner, executor } = await this.resolvePlan(existing, override, options)
    const runtime = new AgentRuntime({
      planner,
      executor,
      maxAttempts: override.maxAttempts ?? existing.maxAttempts,
      signal: controller.signal,
      store: this.store,
      onEvent: createCoreAgentEventObserver({ taskId })
    })
    try {
      const result = await runtime.run(existing.goal, existing)
      return result.task
    } finally {
      this.endRun(taskId, controller)
    }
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
