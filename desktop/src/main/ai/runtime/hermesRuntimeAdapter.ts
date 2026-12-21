import fs from 'node:fs'
import path from 'node:path'

import type { AgentPlan } from '@shared/ai/runtime/agentTask'

import type { RuntimeTurnEvent, TaskAcpBridge } from './acp/taskAcpBridge'
import type { AgentPlanner, AgentStepExecutor } from './agentRuntime'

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

/** Relative Markdown file Hermes writes inside its sandboxed staging directory. */
export const HERMES_RUNTIME_OUTPUT_NAME = 'agent-result.md'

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
  /** Optional prompt builder; defaults to a goal-based prompt. */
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
 * Copies any pre-staged Markdown inputs from `<cwd>/inputs` into the sandbox
 * staging directory expected by the Hermes transport. The transport refuses to
 * start unless `inputs/` exists; files stay read-only inside the sandbox.
 */
export function stageHermesInputs(cwd: string): string[] {
  const inputsDir = path.join(cwd, 'inputs')
  fs.mkdirSync(inputsDir, { recursive: true })
  try {
    return fs
      .readdirSync(inputsDir)
      .filter((name) => name.toLowerCase().endsWith('.md'))
      .sort((a, b) => a.localeCompare(b, 'en'))
  } catch {
    return []
  }
}

function defaultPrompt(goal: string, inputNames: readonly string[]): string {
  const lines = [
    'Complete this agent task using the available file and read-only plugin tools.',
    'When you finish, write a concise Markdown summary of the result to ' +
      HERMES_RUNTIME_OUTPUT_NAME +
      ' in the current working directory.',
    '',
    `Task goal: ${goal.trim()}`
  ]
  if (inputNames.length > 0) {
    lines.push('', `Read only these input files: ${inputNames.map((name) => `inputs/${name}`).join(', ')}.`)
  }
  lines.push(
    '',
    'Use paths relative to the current working directory; never use "~".',
    'Do not modify the input files and do not run shell commands.'
  )
  return lines.join('\n')
}

/**
 * Runs a single goal turn through the existing TaskAcpBridge and returns a
 * normalized outcome. It never approves or commits files; that remains the
 * host's job (as in the file task workbench).
 */
export async function runHermesTurn(options: HermesRuntimeAdapterOptions, goal: string): Promise<HermesRuntimeOutcome> {
  const events: RuntimeTurnEvent[] = []
  const inputNames = stageHermesInputs(options.cwd)
  const lease = await options.bridge.acquireSession({
    runtime: options.sessionInput?.runtime ?? 'hermes',
    model: options.model,
    cwd: options.cwd,
    projectId: options.projectId,
    workspaceId: `agent-runtime:${options.projectId}`,
    outputName: options.sessionInput?.outputName ?? HERMES_RUNTIME_OUTPUT_NAME,
    ...(options.sessionInput?.configVersion ? { configVersion: options.sessionInput.configVersion } : {}),
    ...(options.sessionInput?.signal ? { signal: options.sessionInput.signal } : {})
  })
  const signal = options.sessionInput?.signal
  let cancelling: Promise<unknown> | undefined
  const cancel = () => {
    cancelling = options.bridge.cancelLease(lease).catch(() => undefined)
  }
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    signal?.throwIfAborted()
    const prompt = options.buildPrompt?.(goal) ?? defaultPrompt(goal, inputNames)
    const result = await options.bridge.runTurn(lease, prompt, (event) => events.push(event))
    return {
      ok: result.ok,
      ...(result.sessionId ? { sessionId: result.sessionId } : {}),
      ...(result.draft ? { draft: result.draft } : {}),
      ...(result.message ? { summary: result.message } : {}),
      events
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    await cancelling
    await options.bridge.closeLease(lease)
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
    // The draft is the deliverable Hermes wrote into the sandboxed workspace; surface it
    // in the step summary so the result is observable (it is already validated by the
    // file workbench's separate commit gate; generic AgentRuntime does not commit files).
    const draft = outcome.draft?.trim()
    return {
      ok: true,
      summary: draft ? draft : (outcome.summary ?? `Hermes completed ${step.title}`)
    }
  }
}

export type { AgentPlan }
