/**
 * Optional Hermes ACP-backed Planner/Executor adapter for the Phase 2
 * generic AgentRuntime.
 *
 * It reuses the existing TaskAcpBridge + TaskAcpTransport contract (the same
 * path used by the file task workbench) and adapts a Hermes turn into an
 * AgentRuntime plan/step result. The default AgentRuntime path remains the
 * local tool executor; this adapter is opt-in and testable through the same
 * bridge without touching the workbench contract.
 */
import type { TaskAcpBridge, RuntimeTurnEvent } from './acp/taskAcpBridge'

import type { AgentPlanner, AgentStepExecutor } from './agentRuntime'
import type { AgentPlan } from '@shared/ai/runtime/agentTask'

export interface HermesRuntimeAdapterOptions {
  readonly bridge: TaskAcpBridge
  readonly model: string
  readonly cwd: string
  readonly projectId: string
  readonly sessionInput?: {
    readonly runtime?: 'hermes' | 'dsh'
    readonly outputName?: string
    readonly signal?: AbortSignal
    readonly configVersion?: string
  }
  /** Optional prompt builder; defaults to a generic goal-based prompt. */
  readonly buildPrompt?: (goal: string) => string
}

export interface HermesRuntimeOutcome {
  readonly ok: boolean
  readonly sessionId?: string
  readonly draft?: string
  readonly summary?: string
  readonly events: readonly RuntimeTurnEvent[]
}

/**
 * Runs a single goal turn through the existing TaskAcpBridge and returns a
 * normalized outcome. It never approves or commits files; that remains the
 * host's job (as in the file task workbench).
 */
export async function runHermesTurn(
  options: HermesRuntimeAdapterOptions,
  goal: string
): Promise<HermesRuntimeOutcome> {
  const events: RuntimeTurnEvent[] = []
  const lease = await options.bridge.acquireSession({
    runtime: options.sessionInput?.runtime ?? 'hermes',
    model: options.model,
    cwd: options.cwd,
    projectId: options.projectId,
    workspaceId: `agent-runtime:${options.projectId}`,
    ...(options.sessionInput?.configVersion ? { configVersion: options.sessionInput.configVersion } : {}),
    ...(options.sessionInput?.outputName ? { outputName: options.sessionInput.outputName } : {}),
    ...(options.sessionInput?.signal ? { signal: options.sessionInput.signal } : {})
  })
  const result = await options.bridge.runTurn(lease, options.buildPrompt?.(goal) ?? goal, (event) => events.push(event))
  return {
    ok: result.ok,
    ...(result.sessionId ? { sessionId: result.sessionId } : {}),
    ...(result.draft ? { draft: result.draft } : {}),
    ...(result.message ? { summary: result.message } : {}),
    events
  }
}

/**
 * Builds a planner that declares one Hermes turn as a single plan step.
 * The executor runs that turn and reports success/failure using the bridge
 * outcome. This makes the existing ACP runtime usable from AgentRuntime
 * without changing the frozen file-task contract.
 */
export function createHermesPlanner(): AgentPlanner {
  return ({ goal }) => ({
    id: `plan-${Date.now().toString(36)}`,
    goal,
    createdAt: new Date().toISOString(),
    steps: [{ id: 'step-1', title: 'execute with Hermes', toolName: 'hermes_turn', status: 'pending' }]
  })
}

export function createHermesExecutor(options: HermesRuntimeAdapterOptions): AgentStepExecutor {
  return async ({ step, task }) => {
    const outcome = await runHermesTurn(options, task.goal)
    if (!outcome.ok) {
      return { ok: false, summary: outcome.summary ?? `Hermes turn failed for ${step.title}` }
    }
    return { ok: true, summary: outcome.summary ?? `Hermes completed ${step.title}` }
  }
}

export type { AgentPlan }
