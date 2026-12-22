/**
 * Phase 4 Self-Improvement Engine MVP (OA-015).
 *
 * Implements the Harness + Skill optimization loop:
 *   Observe -> Diagnose -> Hypothesize -> Experiment -> Evaluate -> Promote/Reject -> Rollback
 *
 * It is deliberately conservative and fully injectable:
 * - Observe/Diagnose consume OA-012 `analyzeFailures` and OA-011 trajectory summaries.
 * - Hypothesize maps the dominant failure kind to a candidate improvement
 *   (Harness prompt/rules or Skill edit). No model calls happen here.
 * - Experiment/Evaluate run baseline vs candidate against an injected evaluator
 *   and record everything in OA-013 `ExperimentTracker` (with OA-010 gates).
 * - Promote applies the candidate only after the gate and an explicit approval,
 *   and Rollback restores the recorded baseline.
 *
 * Only Harness and Skill operations are modeled here; Data/Model evolution is
 * intentionally out of scope for the MVP.
 */
import type { AgentEvaluationReport, BenchmarkGateOptions } from './agentEvaluator'
import type { AgentTaskEvent, AgentTaskRecord } from './agentTask'
import type { ExperimentRecord, ExperimentTracker } from './experimentTracker'
import { analyzeFailures, type FailureAggregate, type FailureKind } from './failureAnalyzer'
import type { SkillRecord, SkillRegistry } from './skillVersioning'

export type ImprovementOperator = 'harness' | 'skill'

export interface ImprovementHypothesis {
  readonly id: string
  readonly operator: ImprovementOperator
  readonly failureKind: FailureKind
  readonly title: string
  readonly rationale: string
  readonly expectedEffect: string
}

export interface HarnessState {
  /** System prompt / task-decomposition rules / tool selection policy. */
  readonly systemPrompt: string
  readonly taskDecomposition: string
  readonly toolSelection: string
  readonly retryPolicy: string
  readonly contextPolicy: string
}

export interface HarnessCandidate {
  readonly baselineVersion: string
  readonly candidateVersion: string
  readonly state: HarnessState
  readonly notes?: string
}

export interface SkillCandidate {
  readonly skillId: string
  readonly baselineVersion: number
  readonly title: string
  readonly description: string
  readonly content: string
  readonly notes?: string
}

export interface EvaluationRunInput<T> {
  readonly label: string
  readonly variant: T
}

export interface EvaluationRunner<T> {
  run(input: EvaluationRunInput<T>): Promise<AgentEvaluationReport>
}

export interface HypothesisEvaluation<T> {
  readonly hypothesis: ImprovementHypothesis
  readonly baseline: AgentEvaluationReport
  readonly candidate: AgentEvaluationReport
  readonly experiment: ExperimentRecord
  readonly candidateVariant: T
}

export interface SelfImprovementEngineOptions {
  readonly tracker: ExperimentTracker
  readonly skills?: SkillRegistry
  readonly gate?: BenchmarkGateOptions
  readonly now?: () => string
  /** Default experiment budget per engine instance. */
  readonly maxExperiments?: number
}

interface StoredCandidate<T> {
  readonly experimentId: string
  readonly candidate: T
  readonly hypothesis: ImprovementHypothesis
}

function baselineVersionOf(candidate: HarnessCandidate | SkillCandidate): string {
  return 'candidateVersion' in candidate ? candidate.baselineVersion : `skill-v${candidate.baselineVersion}`
}

function candidateVersionOf(candidate: HarnessCandidate | SkillCandidate): string {
  return 'candidateVersion' in candidate ? candidate.candidateVersion : `${candidate.skillId}-candidate`
}

/**
 * Deterministic hypothesis generator: maps the dominant failure kind to one
 * concrete Harness/Skill change. Rules are intentionally simple and auditable.
 */
export function hypothesizeImprovements(aggregate: FailureAggregate): ImprovementHypothesis[] {
  const hypotheses: ImprovementHypothesis[] = []
  const dominant = aggregate.dominantKind
  if (!dominant) return hypotheses
  const add = (operator: ImprovementOperator, title: string, rationale: string, expectedEffect: string) => {
    hypotheses.push({
      id: `${operator}:${dominant}:${hypotheses.length + 1}`,
      operator,
      failureKind: dominant,
      title,
      rationale,
      expectedEffect
    })
  }
  switch (dominant) {
    case 'rate_limited':
    case 'transient':
      add(
        'harness',
        'Add bounded retry with backoff and clearer transient-failure guidance',
        'Transient/rate-limited failures dominate the observed traces',
        'Fewer failed attempts; retry policy follows the transient error class'
      )
      break
    case 'context_length':
      add(
        'harness',
        'Add context compaction and size guards before model calls',
        'Context-length failures dominate the observed traces',
        'Long tasks no longer fail on context overflow'
      )
      break
    case 'invalid_plan':
      add(
        'harness',
        'Strengthen plan validation (unique non-empty steps) and repair prompt',
        'Plans were rejected as invalid or duplicated',
        'Invalid plans are caught before execution'
      )
      break
    case 'tool_failed':
      add(
        'skill',
        'Capture the tool invocation preconditions into a reusable skill',
        'Tool failures dominate the observed traces',
        'Tool selection and arguments are corrected before execution'
      )
      break
    case 'approval_denied':
      add(
        'harness',
        'Request approval with explicit target/diff context before write steps',
        'Approval was denied on tool steps',
        'Approval requests carry clear evidence and re-request policy'
      )
      break
    case 'checkpoint_failed':
      add(
        'harness',
        'Persist checkpoints before side effects and verify after restart',
        'Checkpoint persistence failed during execution',
        'Crash recovery never loses task state'
      )
      break
    case 'auth':
    case 'quota':
      add(
        'harness',
        'Fail fast on auth/quota errors with a clear remediation message',
        'Auth/quota errors dominate the observed traces',
        'Task fails cleanly instead of retrying unusable credentials'
      )
      break
    case 'cancelled':
      add(
        'harness',
        'Clarify cancellation boundaries and stop promptly without side effects',
        'Cancellations dominate the observed traces',
        'Cancellation is honored between steps and never commits partial work'
      )
      break
    default:
      add(
        'harness',
        'Record richer failure context and add a targeted repair rule',
        'Failures were unclassified; more evidence is required',
        'Failure text becomes classifiable for the next iteration'
      )
      break
  }
  return hypotheses
}

/**
 * The self-improvement engine. It never decides by itself that it improved:
 * promotion requires `evaluateCandidate` to pass the OA-010 comparison gate
 * and `promote` to be called explicitly (simulating L2 user approval).
 */
export class SelfImprovementEngine<T extends HarnessCandidate | SkillCandidate = HarnessCandidate> {
  private readonly tracker: ExperimentTracker
  private readonly skills: SkillRegistry | undefined
  private readonly maxExperiments: number
  private readonly gate: BenchmarkGateOptions | undefined
  private readonly candidates = new Map<string, StoredCandidate<T>>()
  private spent = 0

  constructor(options: SelfImprovementEngineOptions) {
    this.tracker = options.tracker
    this.skills = options.skills
    this.maxExperiments = Math.max(1, options.maxExperiments ?? 20)
    this.gate = options.gate
  }

  /** Observe + Diagnose from persisted task traces. */
  observe(
    traces: readonly { readonly task: AgentTaskRecord; readonly events?: readonly AgentTaskEvent[] }[]
  ): FailureAggregate {
    return analyzeFailures(traces)
  }

  /** Hypothesize candidate improvements from an aggregate failure report. */
  hypothesize(aggregate: FailureAggregate): ImprovementHypothesis[] {
    return hypothesizeImprovements(aggregate)
  }

  remainingBudget(): number {
    return Math.max(0, this.maxExperiments - this.spent)
  }

  /**
   * Experiment + Evaluate: scores baseline and candidate, records an
   * OA-013 experiment, and stores the candidate for later promotion.
   */
  async evaluateCandidate(input: {
    readonly hypothesis: ImprovementHypothesis
    readonly candidate: T
    /** Explicit baseline variant; defaults to the candidate when omitted. */
    readonly baselineCandidate?: T
    readonly runner: EvaluationRunner<T>
  }): Promise<HypothesisEvaluation<T>> {
    if (this.remainingBudget() <= 0) {
      throw new Error(`Self-improvement experiment budget exhausted (${this.maxExperiments})`)
    }
    this.spent += 1
    const { hypothesis, candidate, runner } = input
    const baselineVariant = input.baselineCandidate ?? candidate
    const baselineVersion = baselineVersionOf(candidate)
    const candidateVersion = candidateVersionOf(candidate)
    const experiment = this.tracker.create({
      title: hypothesis.title,
      reason: `${hypothesis.rationale} (dominant ${hypothesis.failureKind})`,
      versions: { originalVersion: baselineVersion, modifiedVersion: candidateVersion },
      config: { operator: hypothesis.operator, failureKind: hypothesis.failureKind }
    })
    const baseline = await runner.run({ label: baselineVersion, variant: baselineVariant })
    const candidateReport = await runner.run({ label: candidateVersion, variant: candidate })
    const evaluated = this.tracker.evaluate(experiment.id, {
      baseline,
      candidate: candidateReport,
      ...(this.gate ? { gate: this.gate } : {})
    })
    this.candidates.set(experiment.id, { experimentId: experiment.id, candidate, hypothesis })
    return {
      hypothesis,
      baseline,
      candidate: candidateReport,
      experiment: evaluated,
      candidateVariant: candidate
    }
  }

  /**
   * Promote: only an evaluated (gate-passing) experiment with explicit
   * approval may be applied. Returns the tracker record and, for skill
   * operators, the updated skill record.
   */
  promote(
    experimentId: string,
    decision: { readonly approved: boolean; readonly approver?: string; readonly note?: string },
    apply?: (candidate: T) => void
  ): { readonly experiment: ExperimentRecord; readonly skill?: SkillRecord } {
    const stored = this.candidates.get(experimentId)
    if (!stored) throw new Error(`Unknown self-improvement experiment: ${experimentId}`)
    const decided = this.tracker.decide(experimentId, decision)
    if (decided.status !== 'promoted') return { experiment: decided }
    if (stored.hypothesis.operator === 'skill') {
      const skill = stored.candidate as SkillCandidate
      if (!this.skills) throw new Error('Skill registry is required to promote a skill candidate')
      const updated = this.skills.promoteWithExperiment(skill.skillId, experimentId, this.tracker, {
        description: skill.description,
        content: skill.content,
        provenance: { source: 'extracted', author: decision.approver ?? 'self-improvement', sourceId: experimentId },
        ...(skill.notes ? { notes: skill.notes } : {})
      })
      return { experiment: decided, skill: updated }
    }
    apply?.(stored.candidate)
    return { experiment: decided }
  }

  /** Reject a candidate experiment (explicit decision, no promotion). */
  reject(experimentId: string, reason: string): ExperimentRecord {
    if (!this.candidates.has(experimentId)) throw new Error(`Unknown self-improvement experiment: ${experimentId}`)
    return this.tracker.decide(experimentId, { approved: false, note: reason })
  }

  /**
   * Rollback: reverts a promoted experiment. For skill candidates the skill is
   * rolled back to its baseline version; for harness candidates the caller's
   * rollback hook restores the baseline state.
   */
  rollback(
    experimentId: string,
    reason: string,
    rollbackHook?: (candidate: T) => void
  ): { readonly experiment: ExperimentRecord; readonly skill?: SkillRecord } {
    const stored = this.candidates.get(experimentId)
    if (!stored) throw new Error(`Unknown self-improvement experiment: ${experimentId}`)
    let skill: SkillRecord | undefined
    if (stored.hypothesis.operator === 'skill') {
      const candidate = stored.candidate as SkillCandidate
      if (this.skills) {
        const current = this.skills.get(candidate.skillId)
        if (current && current.currentVersion !== candidate.baselineVersion) {
          skill = this.skills.rollback(
            candidate.skillId,
            candidate.baselineVersion,
            { source: 'authored', author: 'rollback', sourceId: experimentId },
            `rollback: ${reason}`
          )
        }
      }
    } else {
      rollbackHook?.(stored.candidate)
    }
    const rolledBack = this.tracker.rollback(experimentId, reason)
    return { experiment: rolledBack, ...(skill ? { skill } : {}) }
  }

  /** Returns the stored candidate for an experiment, if any. */
  candidateFor(experimentId: string): T | undefined {
    return this.candidates.get(experimentId)?.candidate
  }

  statistics(): {
    readonly experiments: number
    readonly promoted: number
    readonly rejected: number
    readonly rolledBack: number
  } {
    const records = this.tracker.list()
    return {
      experiments: records.length,
      promoted: records.filter((record) => record.status === 'promoted').length,
      rejected: records.filter((record) => record.status === 'rejected').length,
      rolledBack: records.filter((record) => record.status === 'rolled_back').length
    }
  }
}
