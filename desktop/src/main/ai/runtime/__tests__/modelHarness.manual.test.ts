import { describe, expect, it } from 'vitest'

import { ExperimentTracker } from '@shared/ai/runtime/experimentTracker'
import { SelfImprovementEngine, type HarnessCandidate } from '@shared/ai/runtime/selfImprovement'

import { MODEL_HARNESS_SMALL_SUITE, createModelHarnessRunner } from '../modelHarnessRunner'

const enabled = process.env.RUN_MODEL_HARNESS_ACCEPTANCE === '1'
const GATEWAY = process.env.WSL_E2E_GATEWAY ?? 'http://127.0.0.1:8787/v1'
const MODEL = process.env.WSL_E2E_MODEL ?? 'deepseek-v4.1-flash'

const fixedNow = () => '2026-12-22T00:00:00.000Z'

function candidate(retryPolicy: string): HarnessCandidate {
  return {
    baselineVersion: 'harness-v1',
    candidateVersion: 'harness-v2',
    state: {
      systemPrompt: 'Be concise and follow the instruction exactly.',
      taskDecomposition: 'auto',
      toolSelection: 'none',
      retryPolicy,
      contextPolicy: 'plain'
    }
  }
}

/**
 * Real-model Harness improvement acceptance. Sends only synthetic prompts to the
 * authorized WorkBuddy gateway; requires RUN_MODEL_HARNESS_ACCEPTANCE=1.
 */
describe.skipIf(!enabled)('Model-backed Harness improvement loop (manual)', () => {
  it('evaluates baseline vs retry-harness candidate with real model calls and records an experiment', async () => {
    const runner = createModelHarnessRunner({
      gatewayUrl: GATEWAY,
      model: MODEL,
      suite: MODEL_HARNESS_SMALL_SUITE,
      now: fixedNow,
      caseTimeoutMs: 120_000
    })
    const tracker = new ExperimentTracker({ now: fixedNow, generateId: () => 'exp-model-1' })
    const engine = new SelfImprovementEngine<HarnessCandidate>({
      tracker,
      now: fixedNow,
      gate: { maxAttemptIncrease: 1, maxLatencyIncreaseRatio: 2 }
    })
    const evaluation = await engine.evaluateCandidate({
      hypothesis: {
        id: 'harness:model-acceptance:1',
        operator: 'harness',
        failureKind: 'transient',
        title: 'Real-model Harness acceptance',
        rationale: 'validate the improvement loop against a real gateway',
        expectedEffect: 'baseline and candidate both run real model calls'
      },
      candidate: candidate('bounded exponential backoff'),
      baselineCandidate: candidate('fail-fast'),
      runner
    })
    // Both variants must have actually executed the model suite.
    expect(evaluation.baseline.total).toBe(MODEL_HARNESS_SMALL_SUITE.length)
    expect(evaluation.candidate.total).toBe(MODEL_HARNESS_SMALL_SUITE.length)
    expect(evaluation.baseline.suiteHash).toBe(evaluation.candidate.suiteHash)
    // The experiment is recorded with the gate outcome (evaluated or rejected).
    expect(['evaluated', 'rejected']).toContain(evaluation.experiment.status)
    expect(evaluation.experiment.comparison).toBeDefined()
  }, 300_000)
})
