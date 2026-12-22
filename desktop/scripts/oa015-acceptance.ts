/**
 * Reproducible OA-015 acceptance: run the Self-Improvement Harness + Skill
 * loop against the real `AgentRuntime` + `AgentEvaluator` (via
 * `createRuntimeHarnessRunner`), print an evidence report, and exit non-zero
 * if any gate expectation fails.
 *
 * Usage (from repo desktop/):
 *   node scripts/oa015-acceptance.mjs   (requires built/aliased TS via tsx)
 * Run with Node 26.15.1: `tsx scripts/oa015-acceptance.ts`
 */
import { createRuntimeHarnessRunner } from '../src/main/ai/runtime/runtimeEvaluationRunner'
import { DEFAULT_AGENT_EVAL_SUITE } from '../src/shared/ai/runtime/agentEvaluator'
import type { AgentTaskRecord } from '../src/shared/ai/runtime/agentTask'
import { ExperimentTracker } from '../src/shared/ai/runtime/experimentTracker'
import {
  SelfImprovementEngine,
  type EvaluationRunner,
  type HarnessCandidate,
  type SkillCandidate
} from '../src/shared/ai/runtime/selfImprovement'
import { SkillRegistry } from '../src/shared/ai/runtime/skillVersioning'

const now = () => new Date().toISOString()
const fixedNow = () => '2026-12-22T00:00:00.000Z'

function candidate(retryPolicy: string): HarnessCandidate {
  return {
    baselineVersion: 'harness-v1',
    candidateVersion: 'harness-v2',
    state: {
      systemPrompt: 'be precise',
      taskDecomposition: 'auto',
      toolSelection: 'none',
      retryPolicy,
      contextPolicy: 'plain'
    }
  }
}

const failedTask: AgentTaskRecord = {
  id: 'acceptance-task-1',
  goal: 'summarize markdown todo files into report.md',
  state: 'FAILED',
  attempt: 1,
  maxAttempts: 3,
  createdAt: '2026-12-22T00:00:00.000Z',
  updatedAt: '2026-12-22T00:00:05.000Z',
  lastError: 'HTTP 429 rate limit exceeded'
}

async function main(): Promise<void> {
  const checks: { name: string; ok: boolean; detail: string }[] = []
  const check = (name: string, ok: boolean, detail: string) => {
    checks.push({ name, ok, detail })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`)
  }

  const tracker = new ExperimentTracker({ now: fixedNow, generateId: () => 'exp-acceptance-1' })
  const skills = new SkillRegistry({ now: fixedNow, generateId: () => 'skill-acceptance-1' })
  const engine = new SelfImprovementEngine({ tracker, skills, now: fixedNow, gate: { maxAttemptIncrease: 1 } })
  const runner = createRuntimeHarnessRunner({ suite: DEFAULT_AGENT_EVAL_SUITE, now: fixedNow })

  // 1. Observe + Diagnose
  const aggregate = engine.observe([{ task: failedTask }])
  check(
    'observe/diagnose',
    aggregate.dominantKind === 'rate_limited' && aggregate.dominantLayer === 'model',
    `dominant=${aggregate.dominantKind}/${aggregate.dominantLayer} failures=${aggregate.totalFailures}`
  )

  // 2. Hypothesize
  const hypotheses = engine.hypothesize(aggregate)
  check(
    'hypothesize',
    hypotheses.length === 1 && hypotheses[0].operator === 'harness',
    `${hypotheses[0]?.id} -> ${hypotheses[0]?.title}`
  )

  // 3. Experiment + Evaluate (baseline fail-fast vs candidate bounded retry)
  const evaluation = await engine.evaluateCandidate({
    hypothesis: hypotheses[0],
    candidate: candidate('bounded exponential backoff'),
    baselineCandidate: candidate('fail-fast'),
    runner
  })
  check(
    'experiment recorded',
    evaluation.experiment.status === 'evaluated' && evaluation.experiment.comparison?.promoted === true,
    `status=${evaluation.experiment.status} regressions=${JSON.stringify(evaluation.experiment.comparison?.regressions)}`
  )
  check(
    'measured improvement',
    evaluation.candidate.metrics.taskSuccessRate > evaluation.baseline.metrics.taskSuccessRate,
    `baseline=${evaluation.baseline.metrics.taskSuccessRate} candidate=${evaluation.candidate.metrics.taskSuccessRate}`
  )

  // 4. Promote requires explicit approval
  let applied: HarnessCandidate | undefined
  const promoted = engine.promote(
    evaluation.experiment.id,
    { approved: true, approver: 'acceptance-owner', note: 'validated on fixed suite' },
    (value) => {
      applied = value
    }
  )
  check(
    'promote with approval',
    promoted.experiment.status === 'promoted' && applied?.candidateVersion === 'harness-v2',
    `status=${promoted.experiment.status} applied=${applied?.candidateVersion}`
  )

  // 5. Rollback restores baseline
  let rolledBackTo: string | undefined
  const rolled = engine.rollback(evaluation.experiment.id, 'acceptance rollback check', (value) => {
    rolledBackTo = value.baselineVersion
  })
  check(
    'rollback',
    rolled.experiment.status === 'rolled_back' && rolledBackTo === 'harness-v1',
    `status=${rolled.experiment.status} restored=${rolledBackTo}`
  )

  // 6. Skill candidate: promote a passing candidate through the experiment gate, then roll back
  skills.create({
    id: 'retry-skill',
    name: 'retry-skill',
    description: 'Retry transient failures with bounded backoff',
    content: 'If a tool fails transiently, retry with backoff before giving up.',
    provenance: { source: 'authored', author: 'owner' }
  })
  const skillTracker = new ExperimentTracker({ now: fixedNow, generateId: () => 'exp-skill-1' })
  const skillHarness = candidate('bounded exponential backoff')
  const skillBaselineHarness = candidate('fail-fast')
  const skillCandidate: SkillCandidate = {
    skillId: 'retry-skill',
    baselineVersion: 1,
    title: 'Capture retry guidance into a skill',
    description: 'Retry transient failures with bounded backoff',
    content: 'If a tool fails transiently, retry with backoff before giving up.'
  }
  // The skill edit encodes bounded-retry guidance; baseline runs fail-fast, the
  // candidate label (skillId-candidate) runs the harness variant it represents.
  const skillRunner: EvaluationRunner<SkillCandidate> = {
    run: (input) =>
      runner.run({
        label: input.label,
        variant: input.label === `skill-v${skillCandidate.baselineVersion}` ? skillBaselineHarness : skillHarness
      })
  }
  const skillEngine = new SelfImprovementEngine<SkillCandidate>({
    tracker: skillTracker,
    skills,
    now: fixedNow,
    gate: { maxAttemptIncrease: 1 }
  })
  const skillEvaluation = await skillEngine.evaluateCandidate({
    hypothesis: {
      id: 'skill:rate_limited:1',
      operator: 'skill',
      failureKind: 'rate_limited',
      title: 'Capture retry guidance into a skill',
      rationale: 'rate-limited failures dominate',
      expectedEffect: 'fewer failed attempts'
    },
    candidate: skillCandidate,
    runner: skillRunner
  })
  const skillPromoted = skillEngine.promote(skillEvaluation.experiment.id, {
    approved: true,
    approver: 'acceptance-owner'
  })
  check(
    'skill promote via experiment gate',
    skillPromoted.skill?.currentVersion === 2 && skillPromoted.skill.versions[1]?.experimentId === 'exp-skill-1',
    `skill=v${skillPromoted.skill?.currentVersion} experiment=${skillPromoted.skill?.versions[1]?.experimentId}`
  )
  const skillRolled = skillEngine.rollback(skillEvaluation.experiment.id, 'acceptance skill rollback')
  check(
    'skill rollback',
    skillRolled.skill?.currentVersion === 3 && skillRolled.experiment.status === 'rolled_back',
    `skill=v${skillRolled.skill?.currentVersion} experiment=${skillRolled.experiment.status}`
  )

  const failed = checks.filter((entry) => !entry.ok)
  console.log(
    JSON.stringify({ timestamp: now(), checks, passed: checks.length - failed.length, failed: failed.length })
  )
  if (failed.length > 0) process.exit(1)
}

main().catch((error) => {
  console.error('ACCEPTANCE ERROR', error)
  process.exit(1)
})
