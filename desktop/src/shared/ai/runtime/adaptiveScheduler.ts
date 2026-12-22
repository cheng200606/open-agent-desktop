/**
 * Phase 6 Adaptive Scheduler (resource-aware self-improvement).
 *
 * Selects the next optimization operator from Harness / Skill / Data / Model
 * using the objective from the roadmap:
 *
 *     a* = argmax_{a in A} ( E[deltaQ_a] - lambda * R_a ) / ( C_a + epsilon )
 *
 * subject to HARD constraints: API budget, experiment time, VRAM, safety level.
 * An operator whose cost or risk exceeds a hard constraint is excluded before
 * scoring; if none remain, the scheduler returns "stop" (no optimization) rather
 * than exceeding the budget. Model fine-tuning is long-term and always gated by
 * an explicit `allowModelEvolution` flag plus a safety ceiling.
 *
 * Pure and Electron-free: the scheduler scores deterministic operator estimates;
 * the actual experiments are run by OA-015 SelfImprovementEngine.
 */
import type { FailureAggregate, FailureKind, FailureLayer } from './failureAnalyzer'
import type { ImprovementOperator } from './selfImprovement'

export type AdaptiveOperator = ImprovementOperator | 'data' | 'model'

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical'

export interface ResourceBudget {
  /** Remaining API/currency budget (arbitrary units). */
  readonly apiBudget: number
  /** Remaining wall-clock experiment time in milliseconds. */
  readonly timeBudgetMs: number
  /** Remaining VRAM in MB on the local host. */
  readonly vramBudgetMb: number
  /** Maximum safety level an operation may reach. */
  readonly safetyCeiling: RiskLevel
}

export interface OperatorConstraints {
  /** Cost in API units for one experiment of this operator. */
  readonly apiCost: number
  /** Wall-clock cost in ms. */
  readonly timeMs: number
  /** VRAM required in MB (0 for prompt/skill work). */
  readonly vramMb: number
  /** Worst-case safety level this operator can reach. */
  readonly safetyLevel: RiskLevel
}

export interface OperatorCandidate {
  readonly operator: AdaptiveOperator
  /** Expected quality gain (0..1). */
  readonly expectedGain: number
  /** Risk score (0..1, higher is riskier). */
  readonly risk: number
  readonly constraints: OperatorConstraints
  readonly reason: string
  /** Model evolution is opt-in even when it scores highest. */
  readonly requiresModelOptIn?: boolean
}

export interface SchedulingDecision {
  readonly selected: AdaptiveOperator | 'stop'
  readonly score: number
  readonly rank: readonly { readonly operator: AdaptiveOperator; readonly score: number }[]
  readonly excluded: readonly { readonly operator: AdaptiveOperator; readonly reason: string }[]
  readonly rationale: string
}

export interface SchedulerOptions {
  /** Risk weight lambda in the objective. Default 1. */
  readonly lambda?: number
  /** Epsilon added to cost denominator to avoid division by zero. Default 0.01. */
  readonly epsilon?: number
  /** Explicit opt-in required before the model operator can be selected. Default false. */
  readonly allowModelEvolution?: boolean
}

const RISK_RANK: Readonly<Record<RiskLevel, number>> = { low: 0, medium: 1, high: 2, critical: 3 }

/** Deterministic baseline cost/risk profile for each operator. */
export const OPERATOR_PROFILES: Readonly<Record<AdaptiveOperator, OperatorConstraints>> = {
  harness: { apiCost: 1, timeMs: 60_000, vramMb: 0, safetyLevel: 'low' },
  skill: { apiCost: 2, timeMs: 120_000, vramMb: 0, safetyLevel: 'low' },
  data: { apiCost: 6, timeMs: 600_000, vramMb: 0, safetyLevel: 'medium' },
  model: { apiCost: 20, timeMs: 3_600_000, vramMb: 7_000, safetyLevel: 'high' }
}

/**
 * Maps a failure layer/kind to candidate operators with expected gains.
 * Rules follow the roadmap: prompt issues -> Harness; missing reusable
 * experience -> Skill; insufficient data coverage -> Data; persistent model
 * capability gaps -> Model. Unknown failures get a low-gain Harness probe.
 */
export function candidatesFromFailures(
  aggregate: FailureAggregate,
  options: {
    readonly dataCoverage?: number
    readonly modelCapabilityGap?: number
  } = {}
): OperatorCandidate[] {
  const layer: FailureLayer | undefined = aggregate.dominantLayer
  const kind: FailureKind | undefined = aggregate.dominantKind
  const candidates: OperatorCandidate[] = []

  const harness = (gain: number, reason: string) =>
    candidates.push({
      operator: 'harness',
      expectedGain: gain,
      risk: 0.1,
      constraints: OPERATOR_PROFILES.harness,
      reason
    })
  const skill = (gain: number, reason: string) =>
    candidates.push({
      operator: 'skill',
      expectedGain: gain,
      risk: 0.2,
      constraints: OPERATOR_PROFILES.skill,
      reason
    })

  if (layer === 'prompt' || kind === 'invalid_plan' || kind === 'context_length') {
    harness(0.8, 'Prompt/plan context failures dominate; improve harness strategy')
  } else if (layer === 'tool' || kind === 'tool_failed') {
    skill(0.7, 'Tool failures dominate; capture reusable tool preconditions as a skill')
  } else if (layer === 'runtime' || kind === 'transient' || kind === 'rate_limited' || kind === 'checkpoint_failed') {
    harness(0.6, 'Transient/runtime failures dominate; tune retry and checkpoint policy')
  } else if (layer === 'model' || kind === 'auth' || kind === 'quota') {
    harness(0.4, 'Model/auth failures dominate; fail fast with clearer remediation')
  } else if (layer === 'memory') {
    skill(0.5, 'Memory failures dominate; consolidate reusable project knowledge')
  } else if (layer === 'approval') {
    harness(0.5, 'Approval denials dominate; request approval with explicit target/diff')
  } else {
    harness(0.2, 'Failures are unclassified; probe with richer harness evidence')
  }

  // Data operator only when coverage is measurably insufficient.
  const coverage = options.dataCoverage ?? 1
  if (coverage < 0.8) {
    candidates.push({
      operator: 'data',
      expectedGain: Math.min(0.9, (0.8 - coverage) * 2),
      risk: 0.45,
      constraints: OPERATOR_PROFILES.data,
      reason: `Data coverage is low (${coverage.toFixed(2)}); generate targeted samples`
    })
  }

  // Model operator only for a persistent capability gap and explicit opt-in downstream.
  const gap = options.modelCapabilityGap ?? 0
  if (gap > 0.6) {
    candidates.push({
      operator: 'model',
      expectedGain: Math.min(0.95, gap),
      risk: 0.8,
      constraints: OPERATOR_PROFILES.model,
      reason: `Persistent model capability gap (${gap.toFixed(2)}); consider controlled fine-tuning`,
      requiresModelOptIn: true
    })
  }

  return candidates
}

/** Checks the hard resource/safety constraints for a candidate. */
export function constraintViolation(candidate: OperatorCandidate, budget: ResourceBudget): string | undefined {
  const constraints = candidate.constraints
  if (constraints.apiCost > budget.apiBudget) {
    return `api cost ${constraints.apiCost} exceeds budget ${budget.apiBudget}`
  }
  if (constraints.timeMs > budget.timeBudgetMs) {
    return `time ${constraints.timeMs}ms exceeds budget ${budget.timeBudgetMs}ms`
  }
  if (constraints.vramMb > budget.vramBudgetMb) {
    return `vram ${constraints.vramMb}MB exceeds budget ${budget.vramBudgetMb}MB`
  }
  if (RISK_RANK[constraints.safetyLevel] > RISK_RANK[budget.safetyCeiling]) {
    return `safety ${constraints.safetyLevel} exceeds ceiling ${budget.safetyCeiling}`
  }
  if (candidate.requiresModelOptIn) return 'model evolution requires explicit opt-in'
  return undefined
}

/** Computes the objective score for a candidate. */
export function scoreCandidate(candidate: OperatorCandidate, options: SchedulerOptions = {}): number {
  const lambda = options.lambda ?? 1
  const epsilon = options.epsilon ?? 0.01
  const netGain = candidate.expectedGain - lambda * candidate.risk
  const denominator = candidate.constraints.apiCost + epsilon
  return denominator > 0 ? netGain / denominator : 0
}

/**
 * Selects the next optimization operator under budget and safety constraints.
 * Returns `stop` when no candidate is feasible or all scores are non-positive.
 */
export function scheduleNext(
  candidates: readonly OperatorCandidate[],
  budget: ResourceBudget,
  options: SchedulerOptions = {}
): SchedulingDecision {
  const feasible: { readonly candidate: OperatorCandidate; readonly score: number }[] = []
  const excluded: { readonly operator: AdaptiveOperator; readonly reason: string }[] = []

  for (const candidate of candidates) {
    const violation = constraintViolation(candidate, budget)
    if (violation) {
      excluded.push({ operator: candidate.operator, reason: violation })
      continue
    }
    const score = scoreCandidate(candidate, options)
    if (score <= 0) {
      excluded.push({ operator: candidate.operator, reason: `non-positive objective score ${score.toFixed(4)}` })
      continue
    }
    feasible.push({ candidate, score })
  }

  feasible.sort(
    (left, right) => right.score - left.score || left.candidate.operator.localeCompare(right.candidate.operator)
  )
  const rank = feasible.map((entry) => ({ operator: entry.candidate.operator, score: entry.score }))
  const best = feasible[0]

  if (!best) {
    return {
      selected: 'stop',
      score: 0,
      rank,
      excluded,
      rationale: 'No feasible optimization operator under the current budget and safety constraints'
    }
  }
  return {
    selected: best.candidate.operator,
    score: best.score,
    rank,
    excluded,
    rationale: `Selected ${best.candidate.operator}: ${best.candidate.reason} (score ${best.score.toFixed(4)})`
  }
}

/**
 * Convenience: derive candidates from a failure aggregate and immediately schedule
 * under a resource budget. `allowModelEvolution` must be true for the model
 * operator to be considered (it is otherwise excluded by constraintViolation).
 */
export function scheduleFromFailures(
  aggregate: FailureAggregate,
  budget: ResourceBudget,
  options: SchedulerOptions & {
    readonly dataCoverage?: number
    readonly modelCapabilityGap?: number
  } = {}
): SchedulingDecision {
  const candidates = candidatesFromFailures(aggregate, options)
  return scheduleNext(candidates, budget, options)
}

/** Spends a selected operator's resources from a budget (immutable update). */
export function spendBudget(budget: ResourceBudget, operator: AdaptiveOperator): ResourceBudget {
  const cost = OPERATOR_PROFILES[operator]
  return {
    apiBudget: Math.max(0, budget.apiBudget - cost.apiCost),
    timeBudgetMs: Math.max(0, budget.timeBudgetMs - cost.timeMs),
    vramBudgetMb: budget.vramBudgetMb,
    safetyCeiling: budget.safetyCeiling
  }
}
