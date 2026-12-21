import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { AgentTaskStore } from '@shared/ai/runtime/agentTaskStore'

import { AgentRuntime, createStaticPlanner } from '../../agentRuntime'

export interface RunningFixture {
  readonly dir: string
  readonly store: AgentTaskStore
  readonly runtime: AgentRuntime
  cleanup(): void
}

/**
 * Builds an AgentRuntime backed by a temporary durable AgentTaskStore.
 * Used by persistence/recovery tests.
 */
export function createPersistedRuntime(
  options: {
    readonly steps?: readonly string[]
    readonly maxAttempts?: number
    readonly onTaskChange?: (task: unknown) => void
    readonly failFirstAttempts?: number
  } = {}
): RunningFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-agent-runtime-'))
  const store = new AgentTaskStore({ baseDir: dir })
  let attempts = 0
  const runtime = new AgentRuntime({
    planner: createStaticPlanner((options.steps ?? ['step']).map((title) => ({ title }))),
    executor: async () => {
      attempts += 1
      if (options.failFirstAttempts && attempts <= options.failFirstAttempts) {
        return { ok: false, summary: 'transient failure' }
      }
      return { ok: true }
    },
    maxAttempts: options.maxAttempts ?? 3,
    store,
    ...(options.onTaskChange ? { onTaskChange: options.onTaskChange } : {})
  })
  return {
    dir,
    store,
    runtime,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
  }
}
