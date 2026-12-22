/**
 * Phase 5 read-only parallel sub-agents wired into the generic Agent Task flow.
 *
 * A `subagent` task batch consists of several independent read-only sub-agents
 * (bounded concurrency, per-subagent timeout, cancellation) plus a main-task
 * acceptance step. The main task only reports success when every sub-agent
 * completed and the acceptance check passes; failed/timed-out sub-agents are
 * surfaced as the task's lastError (their partial outputs never become the final
 * result). Sub-agents run through the injected runner (default: a deterministic
 * read-only summary runner); with `useModel`, a real OpenAI-compatible gateway
 * can drive the main-task acceptance synthesis.
 *
 * Read-only enforcement is delegated to `SubagentManager` (unified risk model:
 * only auto/low read-only specs dispatch; anything needing approval/forbidden is
 * rejected before the runner is invoked).
 */
import type { AgentPlan } from '@shared/ai/runtime/agentTask'
import type { SubagentBatchResult, SubagentSpec } from '@shared/ai/runtime/subagent'

import type { AgentPlanner, AgentStepExecutor } from './agentRuntime'
import { createOpenAiCompatibleChat, type ChatCompletionFn } from './modelPlanner'
import { SubagentManager, type SubagentEvent, type SubagentRunner } from './subagentManager'

export const SUBAGENT_ACCEPTANCE_STEP_ID = 'main-acceptance'

export interface SubagentTaskItem {
  readonly id: string
  readonly title: string
  readonly goal: string
  readonly timeoutMs?: number
}

export interface SubagentTaskRuntimeOptions {
  /** Runner for each read-only sub-agent. Defaults to a deterministic summarizer. */
  readonly runner?: SubagentRunner
  readonly maxConcurrency?: number
  readonly defaultTimeoutMs?: number
  readonly now?: () => string
  readonly onEvent?: (event: SubagentEvent) => void
  /** Optional real model used for the main-task acceptance synthesis. */
  readonly chat?: ChatCompletionFn
  /** Model used when `chat` is created from `gatewayUrl`/`model`. */
  readonly gatewayUrl?: string
  readonly model?: string
  readonly apiKey?: string
}

function defaultRunner(): SubagentRunner {
  return ({ spec }) => ({ ok: true, summary: `read-only analysis of "${spec.title}": ${spec.goal}` })
}

/**
 * Builds a plan whose steps are the sub-agent work items plus a final main-task
 * acceptance step (no toolName so the runtime doesn't treat it as a tool call).
 */
export function createSubagentTaskPlanner(items: readonly SubagentTaskItem[]): AgentPlanner {
  return ({ goal }) => ({
    id: `plan-subagent-${Date.now().toString(36)}`,
    goal,
    createdAt: new Date().toISOString(),
    steps: [
      ...items.map((item) => ({
        id: `subagent-${item.id}`,
        title: `subagent: ${item.title}`,
        description: item.goal,
        status: 'pending' as const
      })),
      { id: SUBAGENT_ACCEPTANCE_STEP_ID, title: 'Main task acceptance', status: 'pending' as const }
    ]
  })
}

export interface SubagentTaskExecutorOptions {
  readonly items: readonly SubagentTaskItem[]
  readonly readOnly?: boolean
  readonly runtime?: Omit<SubagentTaskRuntimeOptions, 'chat' | 'gatewayUrl' | 'model' | 'apiKey'> & {
    readonly chat?: ChatCompletionFn
  }
}

export interface SubagentBatchSummary {
  readonly batch: SubagentBatchResult
  readonly accepted: boolean
  readonly acceptanceNote: string
}

function buildSpecs(items: readonly SubagentTaskItem[], readOnly: boolean): SubagentSpec[] {
  return items.map((item) => ({
    id: item.id,
    title: item.title,
    goal: item.goal,
    readOnly,
    ...(item.timeoutMs !== undefined ? { timeoutMs: item.timeoutMs } : {})
  }))
}

/**
 * Executor that runs all sub-agents in one batch when the first sub-agent step
 * is reached, then checks acceptance on the main-task acceptance step. The
 * batch runs exactly once per task run (the runtime retries only failed steps;
 * a partial batch is a terminal main-task failure by design).
 */
export function createSubagentTaskExecutor(options: SubagentTaskExecutorOptions): AgentStepExecutor & {
  lastBatch(): SubagentBatchResult | undefined
} {
  let batch: SubagentBatchResult | undefined
  let batchError: string | undefined
  const manager = new SubagentManager({
    runner: options.runtime?.runner ?? defaultRunner(),
    ...(options.runtime?.maxConcurrency !== undefined ? { maxConcurrency: options.runtime.maxConcurrency } : {}),
    ...(options.runtime?.defaultTimeoutMs !== undefined ? { defaultTimeoutMs: options.runtime.defaultTimeoutMs } : {}),
    ...(options.runtime?.now ? { now: options.runtime.now } : {}),
    ...(options.runtime?.onEvent ? { onEvent: options.runtime.onEvent } : {})
  })
  const specs = buildSpecs(options.items, options.readOnly !== false)

  const runBatchOnce = async (signal?: AbortSignal): Promise<SubagentBatchResult | undefined> => {
    if (batch || batchError) return batch
    try {
      batch = await manager.runBatch(specs, signal ? { signal } : {})
    } catch (error) {
      batchError = error instanceof Error ? error.message : String(error)
    }
    return batch
  }

  const execute: AgentStepExecutor = async ({ step, signal }) => {
    if (step.id === SUBAGENT_ACCEPTANCE_STEP_ID) {
      const result = await runBatchOnce(signal)
      if (batchError || !result) return { ok: false, summary: batchError ?? 'subagent batch did not run' }
      const summary = await acceptBatch(result, options.runtime?.chat)
      if (!summary.accepted) return { ok: false, summary: summary.acceptanceNote }
      return { ok: true, summary: summary.acceptanceNote }
    }
    const result = await runBatchOnce(signal)
    if (batchError || !result) return { ok: false, summary: batchError ?? 'subagent batch failed' }
    const subagentId = step.id.startsWith('subagent-') ? step.id.slice('subagent-'.length) : step.id
    const entry = result.results.find((candidate) => candidate.id === subagentId)
    if (!entry) return { ok: false, summary: `subagent ${subagentId} produced no result` }
    if (entry.status !== 'completed') {
      return { ok: false, summary: entry.error ?? `subagent ${subagentId} ${entry.status}` }
    }
    return { ok: true, summary: entry.summary ?? '' }
  }

  return Object.assign(execute, {
    lastBatch: () => batch
  })
}

/**
 * Main-task acceptance: the batch is accepted only when every sub-agent
 * completed. An optional model synthesizes a final acceptance note from the
 * aggregated summaries; without a model the deterministic aggregate is used.
 */
export async function acceptBatch(batch: SubagentBatchResult, chat?: ChatCompletionFn): Promise<SubagentBatchSummary> {
  if (batch.counts.completed !== batch.counts.total) {
    const problems = batch.results
      .filter((entry) => entry.status !== 'completed')
      .map((entry) => `${entry.id}(${entry.status})`)
      .join(', ')
    return {
      batch,
      accepted: false,
      acceptanceNote: `Main task acceptance failed: ${batch.counts.completed}/${batch.counts.total} subagents completed (${problems})`
    }
  }
  let acceptanceNote = `Main task accepted all ${batch.counts.total} subagent result(s).`
  if (chat) {
    try {
      const synthesis = await chat([
        {
          role: 'system',
          content:
            'You are the main task reviewer. Synthesize the subagent results into a concise acceptance note. Do not invent facts.'
        },
        { role: 'user', content: batch.aggregateSummary }
      ])
      if (synthesis.trim()) acceptanceNote = synthesis.trim()
    } catch {
      // Model failure must not block acceptance of fully completed read-only work.
    }
  }
  return { batch, accepted: true, acceptanceNote }
}

/** Convenience: create an OpenAI-compatible chat from explicit gateway settings. */
export function createSubagentChat(options: {
  readonly gatewayUrl: string
  readonly model: string
  readonly apiKey?: string
}): ChatCompletionFn {
  return createOpenAiCompatibleChat({ baseUrl: options.gatewayUrl, model: options.model, apiKey: options.apiKey })
}

export type { AgentPlan }
