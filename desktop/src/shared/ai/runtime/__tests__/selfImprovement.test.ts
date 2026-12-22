import { describe, expect, it } from 'vitest'

import type { AgentEvaluationReport } from '../agentEvaluator'
import { hashEvaluationSuite } from '../agentEvaluator'
import type { AgentTaskEvent, AgentTaskRecord } from '../agentTask'
import { ExperimentTracker } from '../experimentTracker'
import { SelfImprovementEngine, hypothesizeImprovements } from '../selfImprovement'
import type { HarnessCandidate, SkillCandidate } from '../selfImprovement'
import { SkillRegistry } from '../skillVersioning'

const now = () => '2026-12-22T00:00:00.000Z'

function task(overrides: Partial<AgentTaskRecord> = {}): AgentTaskRecord {
  return {
    id: 't-1',
    goal: 'summarize',
    state: 'FAILED',
    attempt: 1,
    maxAttempts: 3,
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:05.000Z',
    lastError: 'HTTP 429 rate limit exceeded',
    ...overrides
  }
}

const EVENTS: AgentTaskEvent[] = [{ type: 'retry.scheduled', at: '2026-12-22T00:00:01.000Z', attempt: 1 }]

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
    suiteHash: hashEvaluationSuite([{ id: 'c1', goal: 'g', expectedSteps: 1, simulate: 'success' as const }])
  }
}

function tracker() {
  let counter = 0
  return new ExperimentTracker({ now, generateId: () => `exp-${++counter}` })
}

const harnessCandidate: HarnessCandidate = {
  baselineVersion: 'v1',
  candidateVersion: 'v2',
  state: {
    systemPrompt: 'retry transient failures up to twice',
    taskDecomposition: 'same',
    toolSelection: 'same',
    retryPolicy: 'bounded exponential backoff',
    contextPolicy: 'same'
  }
}

describe('hypothesizeImprovements', () => {
  it('maps each dominant failure kind to a concrete operator and hypothesis', () => {
    const cases: [string, string, string][] = [
      ['rate_limited', 'harness', 'backoff'],
      ['transient', 'harness', 'backoff'],
      ['context_length', 'harness', 'context'],
      ['invalid_plan', 'harness', 'plan validation'],
      ['tool_failed', 'skill', 'skill'],
      ['approval_denied', 'harness', 'approval'],
      ['checkpoint_failed', 'harness', 'checkpoint'],
      ['auth', 'harness', 'auth'],
      ['cancelled', 'harness', 'cancellation']
    ]
    for (const [kind, operator, word] of cases) {
      const hypotheses = hypothesizeImprovements({
        failures: [],
        totalFailures: 1,
        byKind: [{ kind: kind as never, count: 1 }],
        byLayer: [],
        dominantKind: kind as never,
        transientRecovered: 0,
        describedTotal: 1
      })
      expect(hypotheses, kind).toHaveLength(1)
      expect(hypotheses[0]?.operator, kind).toBe(operator)
      expect(`${hypotheses[0]?.title} ${hypotheses[0]?.expectedEffect}`.toLowerCase(), kind).toContain(word)
    }
  })

  it('returns no hypotheses when there are no failures', () => {
    expect(
      hypothesizeImprovements({
        failures: [],
        totalFailures: 0,
        byKind: [],
        byLayer: [],
        transientRecovered: 0,
        describedTotal: 0
      })
    ).toEqual([])
  })
})

describe('SelfImprovementEngine (Harness loop)', () => {
  it('observes traces, hypothesizes, evaluates and records a gate-passing experiment', async () => {
    const experiments = tracker()
    const engine = new SelfImprovementEngine<HarnessCandidate>({ tracker: experiments, now })
    const aggregate = engine.observe([{ task: task(), events: EVENTS }])
    expect(aggregate.totalFailures).toBe(1)
    expect(aggregate.dominantKind).toBe('rate_limited')

    const hypotheses = engine.hypothesize(aggregate)
    expect(hypotheses).toHaveLength(1)
    expect(hypotheses[0]?.operator).toBe('harness')

    let runs = 0
    const evaluation = await engine.evaluateCandidate({
      hypothesis: hypotheses[0],
      candidate: harnessCandidate,
      runner: {
        run: async () => {
          runs += 1
          return runs === 1 ? report() : report({ taskSuccessRate: 1 })
        }
      }
    })
    expect(runs).toBe(2)
    expect(evaluation.experiment.status).toBe('evaluated')
    expect(evaluation.experiment.comparison?.promoted).toBe(true)
    expect(evaluation.experiment.reason).toContain('rate_limited')
    expect(evaluation.experiment.versions).toEqual({ originalVersion: 'v1', modifiedVersion: 'v2' })
  })

  it('refuses promotion without approval or when the gate rejects, and applies on approval', async () => {
    const experiments = tracker()
    const engine = new SelfImprovementEngine<HarnessCandidate>({ tracker: experiments, now })
    const hypothesis = engine.hypothesize(engine.observe([{ task: task() }]))[0]
    let runs = 0
    const passed = await engine.evaluateCandidate({
      hypothesis,
      candidate: harnessCandidate,
      runner: {
        run: async () => {
          runs += 1
          return runs === 1 ? report() : report({ taskSuccessRate: 1 })
        }
      }
    })
    let applied = false
    const notApproved = engine.promote(passed.experiment.id, { approved: false, note: 'not now' }, () => {
      applied = true
    })
    expect(notApproved.experiment.status).toBe('evaluated')
    expect(applied).toBe(false)
    expect(() => engine.rollback(passed.experiment.id, 'x')).toThrow('in state evaluated')

    const approved = engine.promote(passed.experiment.id, { approved: true, approver: 'owner' }, () => {
      applied = true
    })
    expect(approved.experiment.status).toBe('promoted')
    expect(applied).toBe(true)

    const failedExperiment = await engine.evaluateCandidate({
      hypothesis,
      candidate: harnessCandidate,
      runner: {
        run: async () => report({ safetyViolations: 1 })
      }
    })
    expect(failedExperiment.experiment.status).toBe('rejected')
    expect(() => engine.promote(failedExperiment.experiment.id, { approved: true })).toThrow(
      'has not passed the evaluation gate'
    )
  })

  it('rolls back a promoted harness experiment through the rollback hook', async () => {
    const experiments = tracker()
    const engine = new SelfImprovementEngine<HarnessCandidate>({ tracker: experiments, now })
    const hypothesis = engine.hypothesize(engine.observe([{ task: task() }]))[0]
    let runs = 0
    const evaluation = await engine.evaluateCandidate({
      hypothesis,
      candidate: harnessCandidate,
      runner: {
        run: async () => {
          runs += 1
          return runs === 1 ? report() : report({ taskSuccessRate: 1 })
        }
      }
    })
    engine.promote(evaluation.experiment.id, { approved: true })
    let rolledBackTo: string | undefined
    const rolled = engine.rollback(evaluation.experiment.id, 'regression observed', (candidate) => {
      rolledBackTo = candidate.baselineVersion
    })
    expect(rolledBackTo).toBe('v1')
    expect(rolled.experiment.status).toBe('rolled_back')
    expect(rolled.experiment.rollback?.reason).toBe('regression observed')
  })

  it('enforces the experiment budget', async () => {
    const experiments = tracker()
    const engine = new SelfImprovementEngine<HarnessCandidate>({ tracker: experiments, now, maxExperiments: 1 })
    const hypothesis = engine.hypothesize(engine.observe([{ task: task() }]))[0]
    await engine.evaluateCandidate({
      hypothesis,
      candidate: harnessCandidate,
      runner: { run: async () => report() }
    })
    expect(engine.remainingBudget()).toBe(0)
    await expect(
      engine.evaluateCandidate({
        hypothesis,
        candidate: harnessCandidate,
        runner: { run: async () => report() }
      })
    ).rejects.toThrow('budget exhausted')
  })

  it('rejects an experiment explicitly and tracks statistics', async () => {
    const experiments = tracker()
    const engine = new SelfImprovementEngine<HarnessCandidate>({ tracker: experiments, now })
    const hypothesis = engine.hypothesize(engine.observe([{ task: task() }]))[0]
    const evaluation = await engine.evaluateCandidate({
      hypothesis,
      candidate: harnessCandidate,
      runner: { run: async () => report({ safetyViolations: 1 }) }
    })
    const rejected = engine.reject(evaluation.experiment.id, 'manual reject')
    expect(rejected.approval).toMatchObject({ approved: false, note: 'manual reject' })
    expect(engine.statistics()).toEqual({ experiments: 1, promoted: 0, rejected: 1, rolledBack: 0 })
    expect(() => engine.promote('missing', { approved: true })).toThrow('Unknown self-improvement experiment')
  })
})

describe('SelfImprovementEngine (Skill loop)', () => {
  function skillSetup() {
    let counter = 0
    const skills = new SkillRegistry({ now, generateId: () => `skill-${++counter}` })
    const skill = skills.create({
      id: 'todo-summary',
      name: 'todo-summary',
      description: 'Summarize markdown todo inputs',
      content: 'Read a.md and b.md; write report.md with source lines.',
      tags: ['report'],
      provenance: { source: 'authored', author: 'owner' }
    })
    const experiments = tracker()
    const engine = new SelfImprovementEngine<SkillCandidate>({ tracker: experiments, skills, now })
    return { skills, skill, experiments, engine }
  }

  const skillCandidate: SkillCandidate = {
    skillId: 'todo-summary',
    baselineVersion: 1,
    title: 'Clarify tool invocation preconditions',
    description: 'Summarize markdown todo inputs with tool preconditions',
    content: 'Read inputs, verify file exists, then write report.md with source lines.'
  }

  it('promotes a skill candidate through experiment gating and rolls back to baseline', async () => {
    const { skills, skill, engine } = skillSetup()
    const hypothesis = engine.hypothesize(engine.observe([{ task: task(), events: EVENTS }]))[0]
    let runs = 0
    const evaluation = await engine.evaluateCandidate({
      hypothesis: {
        ...hypothesis,
        operator: 'skill',
        title: 'Capture tool preconditions'
      },
      candidate: skillCandidate,
      runner: {
        run: async () => {
          runs += 1
          return runs === 1 ? report() : report({ taskSuccessRate: 1 })
        }
      }
    })
    expect(evaluation.experiment.status).toBe('evaluated')
    expect(evaluation.experiment.versions.originalVersion).toBe('skill-v1')

    const promoted = engine.promote(evaluation.experiment.id, { approved: true, approver: 'owner' })
    expect(promoted.experiment.status).toBe('promoted')
    expect(promoted.skill?.currentVersion).toBe(2)
    expect(promoted.skill?.versions[1]?.content).toContain('verify file exists')
    expect(promoted.skill?.versions[1]?.experimentId).toBe(evaluation.experiment.id)

    const rolled = engine.rollback(evaluation.experiment.id, 'harmful regression')
    expect(rolled.experiment.status).toBe('rolled_back')
    expect(rolled.skill?.currentVersion).toBe(3)
    expect(rolled.skill?.versions[2]?.content).toBe('Read a.md and b.md; write report.md with source lines.')
    expect(skills.get(skill.id)?.currentVersion).toBe(3)
  })

  it('does not promote a rejected skill experiment and requires a registry', async () => {
    const { engine } = skillSetup()
    const hypothesis = engine.hypothesize(engine.observe([{ task: task() }]))[0]
    const evaluation = await engine.evaluateCandidate({
      hypothesis: { ...hypothesis, operator: 'skill' },
      candidate: skillCandidate,
      runner: { run: async () => report({ safetyViolations: 1 }) }
    })
    expect(evaluation.experiment.status).toBe('rejected')
    expect(() => engine.promote(evaluation.experiment.id, { approved: true })).toThrow(
      'has not passed the evaluation gate'
    )

    const noSkills = new SelfImprovementEngine<SkillCandidate>({ tracker: tracker(), now })
    const hyp = noSkills.hypothesize(noSkills.observe([{ task: task() }]))[0]
    let runs = 0
    const passed = await noSkills.evaluateCandidate({
      hypothesis: { ...hyp, operator: 'skill' },
      candidate: skillCandidate,
      runner: {
        run: async () => {
          runs += 1
          return runs === 1 ? report() : report({ taskSuccessRate: 1 })
        }
      }
    })
    expect(() => noSkills.promote(passed.experiment.id, { approved: true })).toThrow('Skill registry is required')
  })
})
