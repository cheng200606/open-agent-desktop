/**
 * Local tool-backed Planner/Executor for the Phase 2 generic AgentRuntime.
 *
 * Uses the existing OpenAgent Core tool dispatcher (Cherry built-ins/plugins can
 * register tools there) and provides a deterministic planner/executor pair that
 * runs without external models/servers. This is the first real, verifiable
 * integration point; model-backed planners can replace it without changing
 * AgentRuntime.
 */
import { dispatchCoreTool, getCoreCapabilities, getCoreToolDispatcher } from '@main/ai/core'
import type { OpenAgentCapabilityDescriptor } from '@shared/ai/core'
import type { AgentPlan, AgentStep } from '@shared/ai/runtime/agentTask'

import type { AgentPlanner, AgentStepExecutor } from './agentRuntime'

export interface LocalToolPlanStep {
  readonly id?: string
  readonly title: string
  readonly description?: string
  readonly toolName?: string
  readonly input?: unknown
}

/**
 * Planner that turns an explicit ordered step list into an AgentPlan. The
 * caller/model decides the step list; this planner is deterministic and never
 * fabricates tools outside the requested steps.
 */
export function createExplicitStepPlanner(steps: readonly LocalToolPlanStep[]): AgentPlanner {
  return ({ goal }) => ({
    id: `plan-${Date.now().toString(36)}`,
    goal,
    createdAt: new Date().toISOString(),
    steps: steps.map((step, index) => ({
      id: step.id ?? `step-${index + 1}`,
      title: step.title,
      ...(step.description ? { description: step.description } : {}),
      ...(step.toolName ? { toolName: step.toolName } : {}),
      status: 'pending' as const
    }))
  })
}

/**
 * Executor that runs a step via the unified Core tool dispatcher when the step
 * names a registered tool. Manual steps produce an unchecked Markdown list
 * so completing a local preview never marks the underlying work done.
 */
export function createCoreToolExecutor(
  options: {
    readonly stepInputs?: Readonly<Record<string, unknown>>
    readonly onToolEvent?: (event: { readonly stepId: string; readonly toolName: string; readonly ok: boolean }) => void
  } = {}
): AgentStepExecutor {
  return async ({ step, signal }) => {
    if (!step.toolName) {
      const items = step.title
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      return {
        ok: true,
        summary: items.map((line) => '- [ ] ' + line.replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, '')).join('\n')
      }
    }
    const input = options.stepInputs?.[step.id] ?? options.stepInputs?.[step.toolName] ?? {}
    const result = await dispatchCoreTool(step.toolName, input, { signal })
    try {
      options.onToolEvent?.({ stepId: step.id, toolName: step.toolName, ok: result.ok })
    } catch {
      // Observers must never break execution.
    }
    if (!result.ok) {
      return { ok: false, summary: result.error ?? `tool ${step.toolName} failed` }
    }
    return { ok: true }
  }
}

/** Lists currently dispatchable tools/capabilities for diagnostics/planning hints. */
export function listRuntimeTools(): {
  readonly tools: readonly string[]
  readonly capabilities: readonly OpenAgentCapabilityDescriptor[]
} {
  return {
    tools: getCoreToolDispatcher()
      .list()
      .map((tool) => tool.name),
    capabilities: getCoreCapabilities().list({ kind: 'tool' })
  }
}

/** Builds a simple plan from registered tools (diagnostic/fallback planner). */
export function createToolDiscoveryPlanner(stepTitles: readonly string[]): AgentPlanner {
  const registered = new Set(
    getCoreToolDispatcher()
      .list()
      .map((tool) => tool.name)
  )
  const steps: AgentStep[] = stepTitles.map((title, index) => ({
    id: `step-${index + 1}`,
    title,
    ...(registered.has(title) ? { toolName: title } : {}),
    status: 'pending'
  }))
  return ({ goal }) => ({
    id: `plan-${Date.now().toString(36)}`,
    goal,
    createdAt: new Date().toISOString(),
    steps
  })
}

export type { AgentPlan }
