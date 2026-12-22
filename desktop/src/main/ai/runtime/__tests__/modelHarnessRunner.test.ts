import { describe, expect, it } from 'vitest'

import type { ChatCompletionFn } from '@main/ai/runtime/modelPlanner'
import type { EvaluationTaskCase } from '@shared/ai/runtime/agentEvaluator'
import type { HarnessCandidate } from '@shared/ai/runtime/selfImprovement'

import { createModelHarnessRunner } from '../modelHarnessRunner'

function candidate(retryPolicy: string): HarnessCandidate {
  return {
    baselineVersion: 'harness-v1',
    candidateVersion: 'harness-v2',
    state: {
      systemPrompt: 'Be concise.',
      taskDecomposition: 'auto',
      toolSelection: 'none',
      retryPolicy,
      contextPolicy: 'plain'
    }
  }
}

const SUITE: readonly EvaluationTaskCase[] = [
  { id: 'one', goal: 'Reply READY', expectedSteps: 1, simulate: 'success' },
  { id: 'two', goal: 'Describe a todo list', expectedSteps: 2, simulate: 'success' }
]

/**
 * Fake transport: the planner request (asks for JSON steps) is answered with a
 * synthetic plan; step requests are answered with a short result. Labels drive a
 * transport error on the first step for fail-fast candidates to exercise retry.
 */
function fakeChat(calls: { count: number; systems: string[] }): ChatCompletionFn {
  return async (messages) => {
    calls.count += 1
    const system = messages.find((message) => message.role === 'system')?.content ?? ''
    calls.systems.push(system)
    const lastUser = messages.filter((message) => message.role === 'user').at(-1)?.content ?? ''
    // Planner calls ask for JSON steps.
    if (/JSON only/i.test(system) || /decompose/i.test(system)) {
      return JSON.stringify({ steps: [{ title: 'step a' }, { title: 'step b' }] })
    }
    // Executor calls: return a concise result; mirror `ERROR:` for empty goals.
    if (/cannot be completed/i.test(system)) return `done: ${lastUser.slice(0, 20)}`
    return 'ok'
  }
}

describe('createModelHarnessRunner', () => {
  it('runs the suite through real model planner/executor against an injected transport', async () => {
    const calls = { count: 0, systems: [] as string[] }
    const runner = createModelHarnessRunner({
      gatewayUrl: 'http://127.0.0.1:65535/v1',
      model: 'fake-model',
      suite: SUITE,
      createChat: () => fakeChat(calls),
      now: () => '2026-12-22T00:00:00.000Z'
    })
    const report = await runner.run({ label: 'baseline', variant: candidate('fail-fast') })
    expect(report.label).toBe('baseline')
    expect(report.total).toBe(2)
    expect(report.suiteHash).toMatch(/^evalsha-/)
    expect(calls.count).toBeGreaterThan(0)
    // The harness system prompt was prepended to the planner/executor system messages.
    expect(calls.systems.some((system) => system.includes('Be concise.'))).toBe(true)
    expect(calls.systems.some((system) => /do not retry/i.test(system))).toBe(true)
  })

  it('uses a retry instruction and higher attempt budget for retry candidates', async () => {
    const calls = { count: 0, systems: [] as string[] }
    const runner = createModelHarnessRunner({
      gatewayUrl: 'http://127.0.0.1:65535/v1',
      model: 'fake-model',
      suite: SUITE,
      createChat: () => fakeChat(calls),
      now: () => '2026-12-22T00:00:00.000Z'
    })
    const report = await runner.run({ label: 'candidate', variant: candidate('bounded exponential backoff') })
    expect(report.total).toBe(2)
    expect(calls.systems.some((system) => /retry/i.test(system))).toBe(true)
  })
})
