/**
 * Phase 5 minimal read-only parallel subagent manager.
 *
 * Splits independent read-only subagent specs across a bounded worker pool,
 * enforces per-subagent timeouts and batch cancellation, rejects non read-only
 * work through the unified risk model before invoking the runner, and reduces
 * outcomes into an order-preserving batch result. Pure orchestration: the
 * runner is injected and this module does not touch Electron or the filesystem.
 */
import { assessToolRisk } from '@shared/ai/permissionRiskModel'
import {
  aggregateSubagentResults,
  countSubagentResults,
  type SubagentBatchResult,
  type SubagentBatchStatus,
  type SubagentResult,
  type SubagentSpec,
  type SubagentStatus
} from '@shared/ai/runtime/subagent'

export interface SubagentRunnerOutcome {
  readonly ok: boolean
  readonly summary?: string
  readonly error?: string
}

export type SubagentRunner = (input: {
  readonly spec: SubagentSpec
  readonly signal: AbortSignal
}) => Promise<SubagentRunnerOutcome> | SubagentRunnerOutcome

export type SubagentEvent =
  | { readonly type: 'batch.started'; readonly batchId: string; readonly at: string; readonly total: number }
  | { readonly type: 'subagent.started'; readonly batchId: string; readonly at: string; readonly subagentId: string }
  | {
      readonly type: 'subagent.settled'
      readonly batchId: string
      readonly at: string
      readonly subagentId: string
      readonly status: SubagentStatus
    }
  | {
      readonly type: 'batch.completed'
      readonly batchId: string
      readonly at: string
      readonly status: SubagentBatchStatus
    }

export interface SubagentManagerOptions {
  readonly runner: SubagentRunner
  /** Maximum number of subagents running at once; defaults to 3, minimum 1. */
  readonly maxConcurrency?: number
  /** Timeout applied when a spec does not set its own; defaults to 60s. 0 disables it. */
  readonly defaultTimeoutMs?: number
  readonly now?: () => string
  readonly generateBatchId?: () => string
  /** Observer only; throwing from it never affects batch execution. */
  readonly onEvent?: (event: SubagentEvent) => void
}

export interface SubagentBatchRunOptions {
  readonly signal?: AbortSignal
}

const DEFAULT_MAX_CONCURRENCY = 3
const DEFAULT_TIMEOUT_MS = 60_000

function normalizeMaxConcurrency(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MAX_CONCURRENCY
  return Math.max(1, Math.floor(value))
}

function normalizeTimeoutMs(value: number | undefined, fallback: number): number {
  const raw = value ?? fallback
  if (!Number.isFinite(raw) || raw <= 0) return 0
  return raw
}

function displayTitle(spec: SubagentSpec): string {
  const title = typeof spec.title === 'string' ? spec.title.trim() : ''
  return title.length > 0 ? title : spec.id.trim()
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message
  if (typeof error === 'string' && error.trim().length > 0) return error
  return 'Subagent runner threw an error'
}

function durationBetween(startedAt: string | undefined, finishedAt: string | undefined): number | undefined {
  if (!startedAt || !finishedAt) return undefined
  const delta = Date.parse(finishedAt) - Date.parse(startedAt)
  return Number.isFinite(delta) && delta >= 0 ? delta : undefined
}

export class SubagentManager {
  private readonly runner: SubagentRunner
  private readonly maxConcurrency: number
  private readonly defaultTimeoutMs: number
  private readonly now: () => string
  private readonly generateBatchId: () => string
  private readonly onEvent: ((event: SubagentEvent) => void) | undefined
  private readonly activeBatches = new Map<string, AbortController>()

  constructor(options: SubagentManagerOptions) {
    this.runner = options.runner
    this.maxConcurrency = normalizeMaxConcurrency(options.maxConcurrency)
    this.defaultTimeoutMs = normalizeTimeoutMs(options.defaultTimeoutMs, DEFAULT_TIMEOUT_MS)
    this.now = options.now ?? (() => new Date().toISOString())
    this.generateBatchId = options.generateBatchId ?? (() => `batch-${crypto.randomUUID()}`)
    this.onEvent = options.onEvent
  }

  private emit(event: SubagentEvent): void {
    try {
      this.onEvent?.(event)
    } catch {
      // Observers must never break batch execution.
    }
  }

  private validateSpecs(specs: readonly SubagentSpec[]): void {
    if (specs.length === 0) throw new Error('Subagent batch requires at least one spec')
    const seen = new Set<string>()
    specs.forEach((spec, index) => {
      const id = typeof spec.id === 'string' ? spec.id.trim() : ''
      if (id.length === 0) throw new Error(`Subagent spec at index ${index} requires a non-empty id`)
      if (seen.has(id)) throw new Error(`Duplicate subagent id: ${id}`)
      seen.add(id)
      const goal = typeof spec.goal === 'string' ? spec.goal.trim() : ''
      if (goal.length === 0) throw new Error(`Subagent "${id}" requires a non-empty goal`)
    })
  }

  /**
   * Cancels an in-flight batch: running subagents are aborted and queued ones
   * never start. Returns false when the batch id is unknown or already settled.
   */
  cancelBatch(batchId: string): boolean {
    const controller = this.activeBatches.get(batchId)
    if (!controller) return false
    controller.abort()
    return true
  }

  async runBatch(specs: readonly SubagentSpec[], options: SubagentBatchRunOptions = {}): Promise<SubagentBatchResult> {
    this.validateSpecs(specs)
    const batchId = this.generateBatchId()
    const startedAt = this.now()
    const batchController = new AbortController()
    const externalSignal = options.signal
    const onExternalAbort = () => batchController.abort()
    if (externalSignal) {
      if (externalSignal.aborted) batchController.abort()
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
    this.activeBatches.set(batchId, batchController)
    this.emit({ type: 'batch.started', batchId, at: startedAt, total: specs.length })

    const results: Array<SubagentResult | undefined> = new Array<SubagentResult | undefined>(specs.length).fill(
      undefined
    )
    const total = specs.length
    let nextIndex = 0
    try {
      const workerCount = Math.min(this.maxConcurrency, total)
      const workers = Array.from({ length: workerCount }, async () => {
        while (!batchController.signal.aborted) {
          const index = nextIndex
          nextIndex += 1
          if (index >= total) return
          results[index] = await this.executeSpec(batchId, specs[index], batchController.signal)
        }
      })
      await Promise.all(workers)
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort)
      this.activeBatches.delete(batchId)
    }

    // Anything the workers never started (batch aborted or cancelled) is reported as cancelled.
    const finalResults: SubagentResult[] = []
    for (let index = 0; index < total; index += 1) {
      const settled = results[index]
      if (settled) {
        finalResults.push(settled)
        continue
      }
      const finishedAt = this.now()
      finalResults.push(this.cancelledResult(batchId, specs[index], finishedAt, 'Batch cancelled before start'))
    }

    const counts = countSubagentResults(finalResults)
    const finishedAt = this.now()
    let status: SubagentBatchStatus
    if (batchController.signal.aborted) status = 'cancelled'
    else if (counts.completed === counts.total) status = 'completed'
    else if (counts.completed === 0) status = 'failed'
    else status = 'partial'

    this.emit({ type: 'batch.completed', batchId, at: finishedAt, status })

    return {
      batchId,
      status,
      results: finalResults,
      counts,
      startedAt,
      finishedAt,
      aggregateSummary: aggregateSubagentResults(finalResults)
    }
  }

  private cancelledResult(batchId: string, spec: SubagentSpec, finishedAt: string, error: string): SubagentResult {
    const result: SubagentResult = {
      id: spec.id,
      title: displayTitle(spec),
      status: 'cancelled',
      error,
      finishedAt
    }
    this.emit({ type: 'subagent.settled', batchId, at: finishedAt, subagentId: spec.id, status: 'cancelled' })
    return result
  }

  private async executeSpec(batchId: string, spec: SubagentSpec, batchSignal: AbortSignal): Promise<SubagentResult> {
    const title = displayTitle(spec)
    if (batchSignal.aborted) {
      return this.cancelledResult(batchId, spec, this.now(), 'Batch cancelled before start')
    }

    // Read-only guard: this is a policy/contract check using the unified risk
    // model, not a security sandbox. Real isolation still depends on the runner
    // and the tools it is allowed to touch. Only explicitly read-only low/auto
    // work may run; anything requiring approval or forbidden is rejected.
    const assessment = assessToolRisk({
      category: spec.category,
      toolName: spec.toolName,
      source: spec.source,
      readOnly: spec.readOnly
    })
    if (assessment.approval !== 'auto' || assessment.level !== 'low') {
      const finishedAt = this.now()
      const reasons = assessment.reasons.length > 0 ? assessment.reasons.join('; ') : 'no risk metadata'
      const result: SubagentResult = {
        id: spec.id,
        title,
        status: 'rejected',
        error: `Read-only guard rejected subagent (${assessment.level}/${assessment.approval}): ${reasons}`,
        finishedAt
      }
      this.emit({ type: 'subagent.settled', batchId, at: finishedAt, subagentId: spec.id, status: 'rejected' })
      return result
    }

    const controller = new AbortController()
    const startedAt = this.now()
    const timeoutMs = normalizeTimeoutMs(spec.timeoutMs, this.defaultTimeoutMs)
    this.emit({ type: 'subagent.started', batchId, at: startedAt, subagentId: spec.id })

    return await new Promise<SubagentResult>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const finish = (status: SubagentStatus, detail: { readonly summary?: string; readonly error?: string }): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        timer = undefined
        batchSignal.removeEventListener('abort', onBatchAbort)
        const finishedAt = this.now()
        const result: SubagentResult = {
          id: spec.id,
          title,
          status,
          ...(detail.summary !== undefined ? { summary: detail.summary } : {}),
          ...(detail.error !== undefined ? { error: detail.error } : {}),
          startedAt,
          finishedAt,
          ...(durationBetween(startedAt, finishedAt) !== undefined
            ? { durationMs: durationBetween(startedAt, finishedAt) }
            : {})
        }
        this.emit({ type: 'subagent.settled', batchId, at: finishedAt, subagentId: spec.id, status })
        resolve(result)
      }

      const onBatchAbort = (): void => {
        controller.abort()
        finish('cancelled', { error: 'Batch cancelled' })
      }

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          controller.abort()
          finish('timeout', { error: `Timed out after ${timeoutMs}ms` })
        }, timeoutMs)
      }
      batchSignal.addEventListener('abort', onBatchAbort, { once: true })

      // Late runner settlements after timeout/cancel are ignored, but must be handled.
      Promise.resolve()
        .then(() => this.runner({ spec, signal: controller.signal }))
        .then(
          (outcome) => {
            if (settled) return
            if (outcome.ok) {
              finish('completed', outcome.summary !== undefined ? { summary: outcome.summary } : {})
            } else {
              finish('failed', { error: outcome.error ?? outcome.summary ?? 'Subagent reported failure' })
            }
          },
          (error: unknown) => {
            if (settled) return
            finish('failed', { error: errorMessage(error) })
          }
        )
    })
  }
}
