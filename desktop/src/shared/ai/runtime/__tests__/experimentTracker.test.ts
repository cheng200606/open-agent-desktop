import { describe, expect, it } from 'vitest'

import type { AgentEvaluationReport } from '../agentEvaluator'
import { hashEvaluationSuite } from '../agentEvaluator'
import { EXPERIMENT_TRACKER_VERSION, ExperimentTracker, parseExperimentReport } from '../experimentTracker'

const SUITE_HASH = hashEvaluationSuite([{ id: 'c1', goal: 'g', expectedSteps: 1, simulate: 'success' as const }])

function report(overrides: Partial<AgentEvaluationReport['metrics']> = {}): AgentEvaluationReport {
  return {
    total: 4,
    passed: 4,
    failed: 0,
    metrics: {
      taskSuccessRate: 0.75,
      averageAttempts: 1.25,
      recoveryRate: 1,
      latencyMs: 100,
      toolAccuracy: 1,
      planningQuality: 1,
      memoryAccuracy: 1,
      executionCost: 10,
      safetyViolations: 0,
      ...overrides
    },
    cases: [],
    suiteHash: SUITE_HASH,
    label: 'v1'
  }
}

function tracker() {
  return new ExperimentTracker({ now: () => '2026-12-22T00:00:00.000Z', generateId: () => 'exp-1' })
}

describe('ExperimentTracker', () => {
  it('creates a valid draft and rejects invalid records', () => {
    const experiments = tracker()
    const created = experiments.create({
      title: 'prompt tweak',
      reason: 'repeated tool selection failures',
      versions: { originalVersion: 'v1', modifiedVersion: 'v2' }
    })
    expect(created).toMatchObject({ id: 'exp-1', status: 'draft', config: {} })
    expect(created.createdAt).toBe('2026-12-22T00:00:00.000Z')
    expect(() =>
      experiments.create({ title: '', reason: 'x', versions: { originalVersion: 'a', modifiedVersion: 'b' } })
    ).toThrow()
    expect(() =>
      experiments.create({
        title: 'x',
        reason: 'y',
        versions: { originalVersion: 'v1', modifiedVersion: 'v1' }
      })
    ).toThrow('must differ')
    expect(() =>
      experiments.create({ title: 'x', reason: 'y', versions: { originalVersion: 'v1', modifiedVersion: 'v2' } })
    ).toThrow('already exists')
  })

  it('evaluates a candidate and marks passing gate candidates as evaluated', () => {
    const experiments = tracker()
    experiments.create({
      title: 't',
      reason: 'r',
      versions: { originalVersion: 'v1', modifiedVersion: 'v2' }
    })
    const evaluated = experiments.evaluate('exp-1', { baseline: report(), candidate: report({ taskSuccessRate: 1 }) })
    expect(evaluated.status).toBe('evaluated')
    expect(evaluated.comparison?.promoted).toBe(true)
    expect(evaluated.baselineReport?.label).toBe('v1')
    expect(evaluated.candidateReport?.metrics.taskSuccessRate).toBe(1)
  })

  it('rejects candidates failing the gate and forbids promotion', () => {
    const experiments = tracker()
    experiments.create({
      title: 't',
      reason: 'r',
      versions: { originalVersion: 'v1', modifiedVersion: 'v2' }
    })
    const evaluated = experiments.evaluate('exp-1', {
      baseline: report(),
      candidate: report({ safetyViolations: 1 })
    })
    expect(evaluated.status).toBe('rejected')
    expect(evaluated.comparison?.promoted).toBe(false)
    expect(() => experiments.decide('exp-1', { approved: true })).toThrow('has not passed the evaluation gate')
  })

  it('promotes an evaluated experiment and rolls it back', () => {
    const experiments = tracker()
    experiments.create({
      title: 't',
      reason: 'r',
      versions: { originalVersion: 'v1', modifiedVersion: 'v2' }
    })
    experiments.evaluate('exp-1', { baseline: report(), candidate: report({ taskSuccessRate: 1 }) })
    const promoted = experiments.decide('exp-1', { approved: true, approver: 'owner', note: 'go' })
    expect(promoted.status).toBe('promoted')
    expect(promoted.approval).toMatchObject({ approved: true, approver: 'owner' })
    expect(promoted.promotion?.note).toBe('go')

    const rolledBack = experiments.rollback('exp-1', 'regression observed')
    expect(rolledBack.status).toBe('rolled_back')
    expect(rolledBack.rollback?.reason).toBe('regression observed')
    expect(() => experiments.rollback('exp-1')).toThrow('in state rolled_back')
  })

  it('records rejection and cost, and round-trips through JSON', () => {
    const experiments = tracker()
    experiments.create({
      title: 't',
      reason: 'r',
      versions: { originalVersion: 'v1', modifiedVersion: 'v2' },
      config: { model: 'm', budget: 100 }
    })
    experiments.evaluate('exp-1', { baseline: report(), candidate: report({ taskSuccessRate: 1 }) })
    experiments.recordCost('exp-1', { tokens: 500, wallMs: 1200, currencyUnits: 0.5 })
    experiments.decide('exp-1', { approved: false, note: 'not now' })
    const stored = experiments.get('exp-1')
    expect(stored?.approval).toMatchObject({ approved: false, note: 'not now' })
    expect(stored?.cost).toEqual({ tokens: 500, wallMs: 1200, currencyUnits: 0.5 })

    const raw = experiments.toJSON()
    const parsed = JSON.parse(raw)
    expect(parsed.version).toBe(EXPERIMENT_TRACKER_VERSION)
    const restored = new ExperimentTracker()
    expect(restored.loadJSON(raw)).toBe(1)
    expect(restored.get('exp-1')).toEqual(stored)
    expect(() => restored.loadJSON('{"version":99}')).toThrow('Unsupported')
  })

  it('parses stored reports through the shared report parser', () => {
    expect(
      parseExperimentReport(JSON.stringify({ version: 1, metrics: {}, total: 0, passed: 0, failed: 0, cases: [] }))
    ).toBeUndefined()
    expect(parseExperimentReport('bad')).toBeUndefined()
  })
})
