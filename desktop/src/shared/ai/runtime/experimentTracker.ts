/**
 * Phase 3 Experiment Tracker (OA-013).
 *
 * Persists the full record of a self-improvement experiment: original and
 * modified version, reason, experiment configuration, benchmark report,
 * cost, approval decision and rollback state. Enforces the promotion/rollback
 * contract: only evaluated, gate-approved candidates may be promoted, and any
 * promotion can be rolled back to the recorded baseline.
 */
import {
  compareEvaluationReports,
  parseEvaluationReport,
  serializeEvaluationReport,
  type AgentEvaluationReport,
  type BenchmarkComparison,
  type BenchmarkGateOptions
} from './agentEvaluator'

export const EXPERIMENT_TRACKER_VERSION = 1

export type ExperimentStatus = 'draft' | 'evaluated' | 'rejected' | 'promoted' | 'rolled_back'

export interface VersionPair {
  readonly originalVersion: string
  readonly modifiedVersion: string
}

export interface ExperimentRecord {
  readonly id: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly title: string
  /** Why this change was attempted (error pattern, failure analysis, etc.). */
  readonly reason: string
  readonly versions: VersionPair
  /** Free-form experiment configuration snapshot (model, prompt, budget, ...). */
  readonly config: Readonly<Record<string, unknown>>
  readonly status: ExperimentStatus
  readonly baselineReport?: AgentEvaluationReport
  readonly candidateReport?: AgentEvaluationReport
  readonly comparison?: BenchmarkComparison
  readonly cost?: { readonly tokens?: number; readonly wallMs?: number; readonly currencyUnits?: number }
  readonly approval?: {
    readonly approved: boolean
    readonly approver?: string
    readonly decidedAt: string
    readonly note?: string
  }
  readonly rollback?: { readonly rolledBackAt: string; readonly reason?: string }
  readonly promotion?: { readonly promotedAt: string; readonly note?: string }
}

export interface ExperimentTrackerOptions {
  readonly now?: () => string
  readonly generateId?: () => string
  readonly gate?: BenchmarkGateOptions
}

function cloneReport(report: AgentEvaluationReport | undefined): AgentEvaluationReport | undefined {
  if (!report) return undefined
  return JSON.parse(serializeEvaluationReport(report)) as AgentEvaluationReport
}

/**
 * In-memory experiment tracker. Callers can persist `toJSON()`/`fromJSON()`
 * wherever they keep state; the tracker owns state transitions and evidence.
 */
export class ExperimentTracker {
  private readonly records = new Map<string, ExperimentRecord>()
  private readonly now: () => string
  private readonly generateId: () => string
  private readonly gate: BenchmarkGateOptions

  constructor(options: ExperimentTrackerOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString())
    this.generateId = options.generateId ?? (() => `exp-${Math.random().toString(36).slice(2, 10)}`)
    this.gate = options.gate ?? {}
  }

  /** Creates a draft experiment and returns its id. */
  create(input: {
    readonly title: string
    readonly reason: string
    readonly versions: VersionPair
    readonly config?: Readonly<Record<string, unknown>>
    readonly id?: string
  }): ExperimentRecord {
    const id = input.id ?? this.generateId()
    if (!input.title.trim()) throw new Error('Experiment title is required')
    if (!input.reason.trim()) throw new Error('Experiment reason is required')
    if (!input.versions.originalVersion.trim() || !input.versions.modifiedVersion.trim()) {
      throw new Error('Experiment versions require originalVersion and modifiedVersion')
    }
    if (input.versions.originalVersion === input.versions.modifiedVersion) {
      throw new Error('Experiment versions must differ')
    }
    if (this.records.has(id)) throw new Error(`Experiment already exists: ${id}`)
    const now = this.now()
    const record: ExperimentRecord = {
      id,
      createdAt: now,
      updatedAt: now,
      title: input.title.trim(),
      reason: input.reason.trim(),
      versions: { ...input.versions },
      config: { ...input.config },
      status: 'draft'
    }
    this.records.set(id, record)
    return record
  }

  get(id: string): ExperimentRecord | undefined {
    return this.records.get(id)
  }

  list(): ExperimentRecord[] {
    return [...this.records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  /** Attaches evaluation reports and computes the promotion comparison. */
  evaluate(
    id: string,
    input: {
      readonly baseline: AgentEvaluationReport
      readonly candidate: AgentEvaluationReport
      /** Optional per-evaluation gate override (defaults to the tracker's gate). */
      readonly gate?: BenchmarkGateOptions
    }
  ): ExperimentRecord {
    const record = this.require(id)
    if (record.status !== 'draft' && record.status !== 'evaluated') {
      throw new Error(`Cannot evaluate experiment in state ${record.status}`)
    }
    const comparison = compareEvaluationReports(input.baseline, input.candidate, input.gate ?? this.gate)
    const updated: ExperimentRecord = {
      ...record,
      status: comparison.promoted ? 'evaluated' : 'rejected',
      baselineReport: cloneReport(input.baseline),
      candidateReport: cloneReport(input.candidate),
      comparison,
      updatedAt: this.now()
    }
    this.records.set(id, updated)
    return updated
  }

  /** Records a user/approver decision. Only gate-passing experiments may be promoted. */
  decide(
    id: string,
    decision: { readonly approved: boolean; readonly approver?: string; readonly note?: string }
  ): ExperimentRecord {
    const record = this.require(id)
    const decidedAt = this.now()
    const approval = {
      approved: decision.approved,
      ...(decision.approver ? { approver: decision.approver } : {}),
      decidedAt,
      ...(decision.note ? { note: decision.note } : {})
    }
    if (!decision.approved) {
      const updated: ExperimentRecord = { ...record, approval, updatedAt: decidedAt }
      this.records.set(id, updated)
      return updated
    }
    if (record.status !== 'evaluated') {
      throw new Error(`Cannot promote experiment in state ${record.status}: it has not passed the evaluation gate`)
    }
    const updated: ExperimentRecord = {
      ...record,
      approval,
      status: 'promoted',
      promotion: { promotedAt: decidedAt, ...(decision.note ? { note: decision.note } : {}) },
      updatedAt: decidedAt
    }
    this.records.set(id, updated)
    return updated
  }

  /** Records cost spent on the experiment. */
  recordCost(id: string, cost: NonNullable<ExperimentRecord['cost']>): ExperimentRecord {
    const record = this.require(id)
    const updated: ExperimentRecord = {
      ...record,
      cost: { ...record.cost, ...cost },
      updatedAt: this.now()
    }
    this.records.set(id, updated)
    return updated
  }

  /** Rolls back a promoted experiment to its recorded original version. */
  rollback(id: string, reason?: string): ExperimentRecord {
    const record = this.require(id)
    if (record.status !== 'promoted') throw new Error(`Cannot roll back experiment in state ${record.status}`)
    const rolledBackAt = this.now()
    const updated: ExperimentRecord = {
      ...record,
      status: 'rolled_back',
      rollback: { rolledBackAt, ...(reason ? { reason } : {}) },
      updatedAt: rolledBackAt
    }
    this.records.set(id, updated)
    return updated
  }

  /** Serializes all records to a versioned JSON payload. */
  toJSON(): string {
    return JSON.stringify({ version: EXPERIMENT_TRACKER_VERSION, experiments: [...this.records.values()] })
  }

  /** Restores records from a serialized payload; returns the number restored. */
  loadJSON(raw: string): number {
    const parsed = JSON.parse(raw) as { version?: number; experiments?: ExperimentRecord[] }
    if (parsed.version !== EXPERIMENT_TRACKER_VERSION || !Array.isArray(parsed.experiments)) {
      throw new Error('Unsupported experiment tracker payload')
    }
    this.records.clear()
    for (const experiment of parsed.experiments) {
      this.records.set(experiment.id, experiment)
    }
    return this.records.size
  }

  private require(id: string): ExperimentRecord {
    const record = this.records.get(id)
    if (!record) throw new Error(`Experiment not found: ${id}`)
    return record
  }
}

/** Validates a stored report string and returns it parsed (used when loading experiments). */
export function parseExperimentReport(raw: string): AgentEvaluationReport | undefined {
  return parseEvaluationReport(raw)
}
