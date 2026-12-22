/**
 * Phase 5 read-only parallel subagent contracts.
 *
 * Shared, Electron-free vocabulary for splitting independent read-only
 * research/analysis work across parallel subagents and aggregating their
 * outcomes deterministically. Pure data and pure functions only.
 */
export type SubagentStatus = 'pending' | 'running' | 'completed' | 'failed' | 'timeout' | 'cancelled' | 'rejected'

/**
 * Risk metadata a subagent must declare so the manager can decide whether the
 * work is strictly read-only before dispatching it. This is a policy contract
 * consumed by `assessToolRisk`, not a security sandbox.
 */
export interface SubagentRiskMetadata {
  readonly category?: string
  readonly toolName?: string
  readonly source?: string
  readonly readOnly?: boolean
}

export interface SubagentSpec extends SubagentRiskMetadata {
  readonly id: string
  readonly title: string
  readonly goal: string
  /** Per-subagent timeout in milliseconds; overrides the manager default. */
  readonly timeoutMs?: number
}

export interface SubagentResult {
  readonly id: string
  readonly title: string
  readonly status: SubagentStatus
  /** Present for completed subagents when the runner returned a summary. */
  readonly summary?: string
  /** Failure/timeout/cancellation/rejection detail; never set for completed work. */
  readonly error?: string
  readonly startedAt?: string
  readonly finishedAt?: string
  readonly durationMs?: number
}

export interface SubagentCounts {
  readonly total: number
  readonly completed: number
  readonly failed: number
  readonly timeout: number
  readonly cancelled: number
  readonly rejected: number
}

export type SubagentBatchStatus = 'completed' | 'partial' | 'failed' | 'cancelled'

export interface SubagentBatchResult {
  readonly batchId: string
  readonly status: SubagentBatchStatus
  /** Results in the same order as the input specs. */
  readonly results: readonly SubagentResult[]
  readonly counts: SubagentCounts
  readonly startedAt: string
  readonly finishedAt: string
  readonly aggregateSummary: string
}

export function countSubagentResults(results: readonly SubagentResult[]): SubagentCounts {
  const counts = { total: results.length, completed: 0, failed: 0, timeout: 0, cancelled: 0, rejected: 0 }
  for (const result of results) {
    if (result.status === 'completed') counts.completed += 1
    else if (result.status === 'failed') counts.failed += 1
    else if (result.status === 'timeout') counts.timeout += 1
    else if (result.status === 'cancelled') counts.cancelled += 1
    else if (result.status === 'rejected') counts.rejected += 1
  }
  return counts
}

function sanitizeLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function fallbackDetail(status: SubagentStatus): string | undefined {
  switch (status) {
    case 'failed':
      return 'failed'
    case 'timeout':
      return 'timed out'
    case 'cancelled':
      return 'cancelled'
    case 'rejected':
      return 'rejected'
    default:
      return undefined
  }
}

function formatResultLine(result: SubagentResult): string {
  const id = sanitizeLine(result.id)
  const title = sanitizeLine(result.title)
  const detailSource = result.status === 'completed' ? result.summary : result.error
  const detail = (detailSource ? sanitizeLine(detailSource) : '') || fallbackDetail(result.status) || ''
  return `[${result.status}] ${id} (${title})${detail ? `: ${detail}` : ''}`
}

/**
 * Builds a deterministic, one-line-per-result summary in input order.
 * Failed, timed out, cancelled or rejected work is always labeled with its
 * real status and never reported as completed.
 */
export function aggregateSubagentResults(results: readonly SubagentResult[]): string {
  if (results.length === 0) return '(no subagent results)'
  return results.map(formatResultLine).join('\n')
}
