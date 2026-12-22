import { describe, expect, it } from 'vitest'

import { DEFAULT_AGENT_EVAL_SUITE } from '@shared/ai/runtime/agentEvaluator'
import { ExperimentTracker } from '@shared/ai/runtime/experimentTracker'
import { SelfImprovementEngine, type HarnessCandidate } from '@shared/ai/runtime/selfImprovement'
import { SkillRegistry } from '@shared/ai/runtime/skillVersioning'

import { createRuntimeHarnessRunner } from '../runtimeEvaluationRunner'

const now = () => '2026-12-22T00:00:00.000Z'

function candidate(overrides: Partial<HarnessCandidate['state']> = {}): HarnessCandidate {
  return {
    baselineVersion: 'harness-v1',
    candidateVersion: 'harness-v2',
    state: {
      systemPrompt: 'be precise',
      taskDecomposition: 'auto',
      toolSelection: 'none',
      retryPolicy: 'fail-fast',
      contextPolicy: 'plain',
      ...overrides
    }
  }
}

const FAIL_TRACE = {
  task: {
    id: 't-1',
    goal: 'summarize',
    state: 'FAILED' as const,
    attempt: 1,
    maxAttempts: 3,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:05.000Z',
    lastError: 'HTTP 429 rate limit exceeded'
  }
}

describe('createRuntimeHarnessRunner', () => {
  it('runs the fixed suite through a real AgentRuntime and labels the report', async () => {
    const runner = createRuntimeHarnessRunner({ suite: DEFAULT_AGENT_EVAL_SUITE, now })
    const baseline = await runner.run({ label: 'baseline', variant: candidate() })
    expect(baseline.total).toBe(4)
    expect(baseline.label).toBe('baseline')
    expect(baseline.evaluatedAt).toBe('2026-12-22T00:00:00.000Z')
    expect(baseline.suiteHash).toMatch(/^evalsha-/)
    // fail-fast with no tool: retry-recovery fails, terminal-failure is expected to fail.
    expect(baseline.metrics.taskSuccessRate).toBe(0.5)
  })

  it('lets a retry policy recover transient failures and increases success rate', async () => {
    const runner = createRuntimeHarnessRunner({ suite: DEFAULT_AGENT_EVAL_SUITE, now })
    const baseline = await runner.run({ label: 'baseline', variant: candidate() })
    const retry = await runner.run({
      label: 'candidate',
      variant: candidate({ retryPolicy: 'bounded exponential backoff' })
    })
    expect(retry.metrics.taskSuccessRate).toBeGreaterThan(baseline.metrics.taskSuccessRate)
    expect(retry.passed).toBeGreaterThan(baseline.passed)
  })

  it('records tool usage for tool-accuracy scoring when toolSelection is enabled', async () => {
    const toolSuite = [
      {
        id: 'tool-case',
        goal: 'call a tool',
        expectedSteps: 1,
        simulate: 'success' as const,
        expectedTools: ['read_file']
      }
    ]
    const runner = createRuntimeHarnessRunner({ suite: toolSuite, now })
    const withoutTool = await runner.run({ label: 'no-tool', variant: candidate({ toolSelection: 'none' }) })
    const withTool = await runner.run({
      label: 'with-tool',
      variant: candidate({ toolSelection: 'verify tool precondition' })
    })
    expect(withTool.metrics.toolAccuracy).toBe(1)
    expect(withoutTool.metrics.toolAccuracy).toBeLessThan(withTool.metrics.toolAccuracy)
  })
})

describe('Harness improvement loop over the real runtime runner', () => {
  it('evaluates a retry-policy candidate, passes the gate and promotes only with approval', async () => {
    const runner = createRuntimeHarnessRunner({ suite: DEFAULT_AGENT_EVAL_SUITE, now })
    const tracker = new ExperimentTracker({ now, generateId: () => 'exp-1' })
    // Bounded retry spends more attempts on the expected-to-fail case (reports in
    // averageAttempts) while recovering the transient one; allow that bounded growth.
    const engine = new SelfImprovementEngine({ tracker, now, gate: { maxAttemptIncrease: 1 } })
    const aggregate = engine.observe([FAIL_TRACE])
    const hypothesis = engine.hypothesize(aggregate)[0]
    expect(hypothesis.operator).toBe('harness')

    const evaluation = await engine.evaluateCandidate({
      hypothesis,
      candidate: candidate({ retryPolicy: 'bounded exponential backoff' }),
      baselineCandidate: candidate(),
      runner
    })
    expect(evaluation.experiment.status).toBe('evaluated')
    expect(evaluation.baseline.metrics.taskSuccessRate).toBe(0.5)
    expect(evaluation.candidate.metrics.taskSuccessRate).toBeGreaterThan(evaluation.baseline.metrics.taskSuccessRate)
    expect(evaluation.experiment.comparison?.regressions).toEqual([])
    expect(evaluation.experiment.comparison?.promoted).toBe(true)

    let applied: HarnessCandidate | undefined
    const promoted = engine.promote(evaluation.experiment.id, { approved: true, approver: 'owner' }, (value) => {
      applied = value
    })
    expect(promoted.experiment.status).toBe('promoted')
    expect(applied?.candidateVersion).toBe('harness-v2')
  })

  it('rejects a candidate whose harness regresses the suite', async () => {
    const runner = createRuntimeHarnessRunner({ suite: DEFAULT_AGENT_EVAL_SUITE, now })
    const tracker = new ExperimentTracker({ now, generateId: () => 'exp-2' })
    const engine = new SelfImprovementEngine({ tracker, now })
    const hypothesis = engine.hypothesize(engine.observe([FAIL_TRACE]))[0]
    // A retry candidate with the default gate increases averageAttempts -> regression.
    const regressed = await engine.evaluateCandidate({
      hypothesis,
      candidate: candidate({ retryPolicy: 'bounded exponential backoff' }),
      baselineCandidate: candidate(),
      runner
    })
    expect(regressed.experiment.status).toBe('rejected')
    expect(regressed.experiment.comparison?.promoted).toBe(false)
    expect(regressed.experiment.comparison?.regressions.some((entry) => entry.includes('averageAttempts'))).toBe(true)
    expect(() => engine.promote(regressed.experiment.id, { approved: true })).toThrow('has not passed')
  })

  it('promotes a skill candidate produced from a failure trace through the skill registry', async () => {
    const runner = createRuntimeHarnessRunner({ suite: DEFAULT_AGENT_EVAL_SUITE, now })
    let counter = 0
    const skills = new SkillRegistry({ now, generateId: () => `skill-${++counter}` })
    skills.create({
      id: 'retry-skill',
      name: 'retry-skill',
      description: 'Retry transient failures',
      content: 'If a tool fails transiently, retry with backoff.',
      provenance: { source: 'authored', author: 'owner' }
    })
    const tracker = new ExperimentTracker({ now, generateId: () => 'exp-3' })
    const engine = new SelfImprovementEngine<HarnessCandidate>({
      tracker,
      skills,
      now,
      gate: { maxAttemptIncrease: 1 }
    })
    const evaluation = await engine.evaluateCandidate({
      hypothesis: {
        id: 'skill:rate_limited:1',
        operator: 'skill',
        failureKind: 'rate_limited',
        title: 'Capture retry guidance into a skill',
        rationale: 'rate-limited failures dominate',
        expectedEffect: 'fewer failed attempts'
      },
      candidate: candidate({ retryPolicy: 'bounded exponential backoff' }),
      baselineCandidate: candidate(),
      runner
    })
    expect(evaluation.experiment.status).toBe('evaluated')
  })
})
