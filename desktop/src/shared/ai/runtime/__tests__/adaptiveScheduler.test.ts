import { describe, expect, it } from 'vitest'

import {
  OPERATOR_PROFILES,
  candidatesFromFailures,
  constraintViolation,
  scheduleFromFailures,
  scheduleNext,
  scoreCandidate,
  spendBudget,
  type OperatorCandidate,
  type ResourceBudget
} from '../adaptiveScheduler'
import type { FailureAggregate } from '../failureAnalyzer'

function aggregate(overrides: Partial<FailureAggregate> = {}): FailureAggregate {
  return {
    failures: [],
    totalFailures: 1,
    byKind: [],
    byLayer: [],
    transientRecovered: 0,
    describedTotal: 1,
    ...overrides
  }
}

const generousBudget: ResourceBudget = {
  apiBudget: 100,
  timeBudgetMs: 10_000_000,
  vramBudgetMb: 16_000,
  safetyCeiling: 'high'
}

function candidate(overrides: Partial<OperatorCandidate> = {}): OperatorCandidate {
  return {
    operator: 'harness',
    expectedGain: 0.8,
    risk: 0.1,
    constraints: OPERATOR_PROFILES.harness,
    reason: 'test',
    ...overrides
  }
}

describe('candidatesFromFailures', () => {
  it('maps prompt/plan failures to harness', () => {
    const candidates = candidatesFromFailures(aggregate({ dominantLayer: 'prompt', dominantKind: 'invalid_plan' }))
    expect(candidates.map((entry) => entry.operator)).toEqual(['harness'])
    expect(candidates[0]?.reason).toMatch(/prompt/i)
  })

  it('maps tool failures to skill and runtime failures to harness', () => {
    expect(candidatesFromFailures(aggregate({ dominantLayer: 'tool', dominantKind: 'tool_failed' }))[0]?.operator).toBe(
      'skill'
    )
    expect(
      candidatesFromFailures(aggregate({ dominantLayer: 'runtime', dominantKind: 'transient' }))[0]?.operator
    ).toBe('harness')
  })

  it('adds data operator only when coverage is low', () => {
    expect(
      candidatesFromFailures(aggregate({ dominantLayer: 'prompt' }), { dataCoverage: 1 }).some(
        (c) => c.operator === 'data'
      )
    ).toBe(false)
    const low = candidatesFromFailures(aggregate({ dominantLayer: 'prompt' }), { dataCoverage: 0.3 })
    expect(low.find((c) => c.operator === 'data')?.expectedGain).toBeGreaterThan(0)
  })

  it('adds model operator only for a persistent capability gap and marks it opt-in', () => {
    expect(
      candidatesFromFailures(aggregate({ dominantLayer: 'model' }), { modelCapabilityGap: 0.2 }).some(
        (c) => c.operator === 'model'
      )
    ).toBe(false)
    const gap = candidatesFromFailures(aggregate({ dominantLayer: 'model' }), { modelCapabilityGap: 0.9 })
    const model = gap.find((c) => c.operator === 'model')
    expect(model?.requiresModelOptIn).toBe(true)
    expect(model?.expectedGain).toBeGreaterThan(0)
  })

  it('probes an unclassified failure with a low-gain harness candidate', () => {
    const candidates = candidatesFromFailures(aggregate())
    expect(candidates[0]?.operator).toBe('harness')
    expect(candidates[0]?.expectedGain).toBeLessThan(0.5)
  })
})

describe('objective and constraints', () => {
  it('scores (expected gain - lambda*risk)/(cost + epsilon)', () => {
    const c = candidate({ expectedGain: 0.9, risk: 0.1, constraints: { ...OPERATOR_PROFILES.harness, apiCost: 2 } })
    expect(scoreCandidate(c, { lambda: 1, epsilon: 0.01 })).toBeCloseTo(0.8 / 2.01)
    expect(scoreCandidate(c, { lambda: 3 })).toBeLessThan(scoreCandidate(c, { lambda: 1 }))
  })

  it('excludes candidates exceeding api/time/vram/safety constraints', () => {
    const model = candidate({ operator: 'model', constraints: OPERATOR_PROFILES.model, expectedGain: 1, risk: 0 })
    expect(constraintViolation(model, { ...generousBudget, apiBudget: 5 })).toMatch(/api cost/)
    expect(constraintViolation(model, { ...generousBudget, timeBudgetMs: 1000 })).toMatch(/time/)
    expect(constraintViolation(model, { ...generousBudget, vramBudgetMb: 4000 })).toMatch(/vram/)
    expect(constraintViolation(model, { ...generousBudget, safetyCeiling: 'medium' })).toMatch(/safety/)
  })

  it('excludes model operator without explicit opt-in', () => {
    const model = candidate({
      operator: 'model',
      requiresModelOptIn: true,
      constraints: OPERATOR_PROFILES.model,
      expectedGain: 1,
      risk: 0
    })
    expect(constraintViolation(model, generousBudget)).toMatch(/opt-in/)
  })
})

describe('scheduleNext', () => {
  it('selects the highest scoring feasible operator with a full rank', () => {
    const candidates = [
      candidate({ operator: 'harness', expectedGain: 0.5, risk: 0.1, reason: 'harness path' }),
      candidate({
        operator: 'skill',
        expectedGain: 0.8,
        risk: 0.2,
        constraints: OPERATOR_PROFILES.skill,
        reason: 'skill path'
      })
    ]
    const decision = scheduleNext(candidates, generousBudget)
    expect(decision.selected).toBe('harness')
    expect(decision.rank).toHaveLength(2)
    expect(decision.rank[0]?.operator).toBe('harness')
    expect(decision.rationale).toContain('harness path')
  })

  it('stops when no candidate is feasible', () => {
    const decision = scheduleNext(
      [candidate({ operator: 'model', constraints: OPERATOR_PROFILES.model, expectedGain: 1, risk: 0 })],
      { ...generousBudget, apiBudget: 1 }
    )
    expect(decision.selected).toBe('stop')
    expect(decision.excluded[0]?.reason).toMatch(/budget/)
  })

  it('stops when all feasible scores are non-positive', () => {
    const decision = scheduleNext([candidate({ expectedGain: 0.05, risk: 0.5 })], generousBudget)
    expect(decision.selected).toBe('stop')
    expect(decision.excluded[0]?.reason).toMatch(/non-positive/)
  })

  it('applies risk weight lambda to ranking', () => {
    const safe = candidate({ operator: 'harness', expectedGain: 0.6, risk: 0.05 })
    const risky = candidate({ operator: 'skill', expectedGain: 0.7, risk: 0.5 })
    expect(scheduleNext([safe, risky], generousBudget).selected).toBe('harness')
    expect(scheduleNext([safe, risky], generousBudget, { lambda: 10 }).selected).toBe('harness')
  })

  it('scheduleFromFailures combines diagnosis and scheduling', () => {
    const decision = scheduleFromFailures(
      aggregate({ dominantLayer: 'tool', dominantKind: 'tool_failed' }),
      generousBudget
    )
    expect(decision.selected).toBe('skill')
  })

  it('spends resources from a budget without mutating VRAM or safety ceiling', () => {
    const before: ResourceBudget = { apiBudget: 10, timeBudgetMs: 500_000, vramBudgetMb: 8000, safetyCeiling: 'medium' }
    const after = spendBudget(before, 'skill')
    expect(after.apiBudget).toBe(8)
    expect(after.timeBudgetMs).toBe(380_000)
    expect(after.vramBudgetMb).toBe(8000)
    expect(after.safetyCeiling).toBe('medium')
    expect(before.apiBudget).toBe(10)
  })
})
