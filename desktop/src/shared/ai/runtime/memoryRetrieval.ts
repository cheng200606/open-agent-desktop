/**
 * Phase 2 hybrid memory retrieval and provenance tracing (OA-009).
 *
 * Builds on the four-layer store from OA-008:
 * - hybrid recall: deterministic keyword score (`scoreMemoryMatch`) combined
 *   with semantic cosine similarity when an embedder is supplied; a
 *   deterministic hashed embedder is provided for offline/local use, while a
 *   real embedding model can replace it through the `MemoryEmbedder` contract.
 * - provenance filtering: origin, sourceId, confidence range and observation
 *   time window, so recall can distinguish facts, inferences and unconfirmed
 *   items and trace every hit back to its evidence.
 * - deletion guarantees: retrieval enumerates current records on every call
 *   and cache entries are keyed by record revision, so a deleted record or
 *   scope can never be recalled; `traceMemoryProvenance` exposes the full
 *   revision/provenance chain.
 */
import {
  normalizeMemoryContent,
  type MemoryLayer,
  type MemoryProvenanceKind,
  type MemoryRecord,
  type MemoryRevision,
  type InMemoryMemoryStore
} from './memory'

export interface MemoryEmbedder {
  embed(text: string): readonly number[] | Promise<readonly number[]>
}

export interface MemoryProvenanceFilter {
  readonly origins?: readonly MemoryProvenanceKind[]
  readonly sourceId?: string
  readonly minConfidence?: number
  readonly maxConfidence?: number
  /** ISO timestamps compared against `provenance.recordedAt`. */
  readonly recordedAfter?: string
  readonly recordedBefore?: string
}

export interface HybridRetrievalQuery {
  readonly scope: string
  readonly query: string
  readonly layers?: readonly MemoryLayer[]
  readonly includeGlobal?: boolean
  readonly provenance?: MemoryProvenanceFilter
  readonly minScore?: number
  readonly limit?: number
  /** Weights for the hybrid score; defaults to 0.5 keyword / 0.5 semantic when an embedder exists. */
  readonly weights?: { readonly keyword?: number; readonly semantic?: number }
}

export interface MemoryRetrievalHit {
  readonly record: MemoryRecord
  /** Combined 0..1 score. */
  readonly score: number
  /** Normalized keyword score 0..1. */
  readonly keywordScore: number
  /** Cosine similarity 0..1 when a semantic embedder was used. */
  readonly semanticScore?: number
  /** Human-readable reasons explaining why the memory matched. */
  readonly matchReasons: readonly string[]
}

export interface MemoryRetrievalResult {
  readonly scope: string
  readonly query: string
  readonly hits: readonly MemoryRetrievalHit[]
  /** Number of candidate records considered before filtering/ranking. */
  readonly considered: number
}

function tokenizeForEmbedding(text: string): string[] {
  const normalized = normalizeMemoryContent(text)
  const tokens: string[] = []
  // Latin/number words plus CJK character bigrams so Chinese queries still match semantically.
  const words = normalized.match(/[\p{L}\p{N}_-]+/gu) ?? []
  for (const word of words) {
    if (/^[\u3400-\u9fff]+$/u.test(word)) {
      for (let index = 0; index < word.length; index += 1) {
        tokens.push(word.slice(index, index + 2))
        if (word.length === 1) tokens.push(word)
      }
    } else {
      tokens.push(word)
    }
  }
  return tokens
}

function hashToken(token: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

/**
 * Deterministic local embedder: hashed token bag with L2 normalization.
 * Same text always yields the same vector; no external model required.
 */
export function createHashedEmbedder(dimensions = 128): MemoryEmbedder {
  const size = Math.max(8, Math.floor(dimensions))
  return {
    embed(text: string): readonly number[] {
      const vector = new Array<number>(size).fill(0)
      for (const token of tokenizeForEmbedding(text)) {
        const hash = hashToken(token)
        const bucket = hash % size
        const sign = (hash >>> 16) & 1 ? -1 : 1
        vector[bucket] += sign
      }
      let norm = 0
      for (const value of vector) norm += value * value
      norm = Math.sqrt(norm)
      if (norm === 0) return vector
      return vector.map((value) => value / norm)
    }
  }
}

/** Cosine similarity in [0, 1] (negative similarity is clamped to 0). */
export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  const length = Math.min(left.length, right.length)
  if (length === 0) return 0
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < length; index += 1) {
    dot += left[index] * right[index]
    leftNorm += left[index] * left[index]
    rightNorm += right[index] * right[index]
  }
  if (leftNorm === 0 || rightNorm === 0) return 0
  const similarity = dot / Math.sqrt(leftNorm * rightNorm)
  return Math.min(1, Math.max(0, similarity))
}

function recordedAtMs(record: MemoryRecord): number | undefined {
  const time = Date.parse(record.provenance.recordedAt)
  return Number.isFinite(time) ? time : undefined
}

export function matchesProvenance(record: MemoryRecord, filter: MemoryProvenanceFilter | undefined): boolean {
  if (!filter) return true
  const provenance = record.provenance
  if (filter.origins && filter.origins.length > 0 && !filter.origins.includes(provenance.origin)) return false
  if (filter.sourceId !== undefined && provenance.sourceId !== filter.sourceId) return false
  if (filter.minConfidence !== undefined && provenance.confidence < filter.minConfidence) return false
  if (filter.maxConfidence !== undefined && provenance.confidence > filter.maxConfidence) return false
  const recorded = recordedAtMs(record)
  if (filter.recordedAfter !== undefined) {
    const after = Date.parse(filter.recordedAfter)
    if (!Number.isFinite(after) || recorded === undefined || recorded < after) return false
  }
  if (filter.recordedBefore !== undefined) {
    const before = Date.parse(filter.recordedBefore)
    if (!Number.isFinite(before) || recorded === undefined || recorded > before) return false
  }
  return true
}

const KEYWORD_MAX = 15

export interface MemoryListSource {
  list(query: { readonly scope: string; readonly includeGlobal?: boolean }): MemoryRecord[]
}

/**
 * Hybrid memory retriever over an `InMemoryMemoryStore` (or a FileMemoryStore
 * exposing the same `list` method). Embedding cache is keyed by record id and
 * invalidated whenever the record's revision changes or the record disappears.
 */
export class MemoryRetriever {
  private readonly embedder: MemoryEmbedder | undefined
  private readonly source: MemoryListSource
  private readonly embeddings = new Map<string, { readonly revision: number; readonly vector: readonly number[] }>()

  constructor(options: { readonly embedder?: MemoryEmbedder; readonly store: MemoryListSource }) {
    this.embedder = options.embedder
    this.source = options.store
  }

  private async embeddingFor(record: MemoryRecord): Promise<readonly number[] | undefined> {
    if (!this.embedder) return undefined
    const cached = this.embeddings.get(record.id)
    if (cached && cached.revision === record.revision) return cached.vector
    const vector = await this.embedder.embed(record.content)
    this.embeddings.set(record.id, { revision: record.revision, vector })
    return vector
  }

  /** Drops cached embeddings (all, or one record) — e.g. after an external store reset. */
  invalidate(id?: string): void {
    if (id === undefined) this.embeddings.clear()
    else this.embeddings.delete(id)
  }

  async retrieve(query: HybridRetrievalQuery): Promise<MemoryRetrievalResult> {
    const scope = query.scope?.trim()
    if (!scope) throw new Error('Memory retrieval requires a scope')
    const layers = query.layers && query.layers.length > 0 ? new Set(query.layers) : undefined
    // Enumerate current records on every call so deleted records/scopes are never recalled.
    const candidates = this.listCandidates(scope, query.includeGlobal === true)
      .filter((record) => (layers ? layers.has(record.layer) : true))
      .filter((record) => matchesProvenance(record, query.provenance))

    const keywordWeight = query.weights?.keyword ?? 0.5
    const semanticWeight = query.weights?.semantic ?? 0.5
    const queryText = query.query?.trim() ?? ''
    const queryVector = queryText && this.embedder ? await this.embedder.embed(queryText) : undefined

    const hits: MemoryRetrievalHit[] = []
    for (const record of candidates) {
      const reasons: string[] = []
      let keywordScore = 0
      if (queryText) {
        // Reuse the OA-008 deterministic scorer by constructing a query-shaped call.
        keywordScore = keywordSimilarity(record, queryText)
        if (keywordScore > 0) reasons.push('keyword')
      }
      let semanticScore: number | undefined
      if (queryVector) {
        const vector = await this.embeddingFor(record)
        if (vector) {
          semanticScore = cosineSimilarity(queryVector, vector)
          if (semanticScore > 0) reasons.push('semantic')
        }
      }
      let score: number
      if (!queryText) {
        score = 0
      } else if (semanticScore === undefined) {
        score = keywordScore
      } else {
        const totalWeight = keywordWeight + semanticWeight
        score = totalWeight === 0 ? 0 : (keywordScore * keywordWeight + semanticScore * semanticWeight) / totalWeight
      }
      if (query.provenance) reasons.push('provenance')
      if (score < (query.minScore ?? 0)) continue
      if (queryText && score <= 0) continue
      hits.push({
        record,
        score,
        keywordScore,
        ...(semanticScore !== undefined ? { semanticScore } : {}),
        matchReasons: reasons
      })
    }

    hits.sort(
      (left, right) =>
        right.score - left.score ||
        (right.record.importance ?? 0) - (left.record.importance ?? 0) ||
        right.record.updatedAt.localeCompare(left.record.updatedAt) ||
        left.record.id.localeCompare(right.record.id)
    )
    return {
      scope,
      query: queryText,
      hits: hits.slice(0, query.limit ?? 20),
      considered: candidates.length
    }
  }

  private listCandidates(scope: string, includeGlobal: boolean): MemoryRecord[] {
    return this.source.list({ scope, ...(includeGlobal ? { includeGlobal: true } : {}) })
  }
}

function keywordSimilarity(record: MemoryRecord, query: string): number {
  const normalizedQuery = normalizeMemoryContent(query)
  if (!normalizedQuery) return 0
  const haystack = normalizeMemoryContent(record.content)
  const tags = record.tags.map((tag) => normalizeMemoryContent(tag))
  let raw = 0
  if (haystack.includes(normalizedQuery)) raw += 10
  const tokens = tokenizeForEmbedding(normalizedQuery)
  if (tokens.length > 0) {
    let hits = 0
    for (const token of tokens) {
      if (haystack.includes(token) || tags.some((tag) => tag.includes(token))) hits += 1
    }
    raw += (hits / tokens.length) * 5
  }
  return Math.min(1, raw / KEYWORD_MAX)
}

export interface MemoryProvenanceStep {
  readonly revision: number
  readonly content: string
  readonly provenance: MemoryRecord['provenance']
  readonly at: string
}

export interface MemoryProvenanceTrace {
  readonly id: string
  readonly current: MemoryRecord
  readonly steps: readonly MemoryProvenanceStep[]
}

/**
 * Returns the provenance/revision chain for a still-present memory. Throws when
 * the record was deleted so callers cannot trace deleted evidence.
 */
export function traceMemoryProvenance(
  store: Pick<InMemoryMemoryStore, 'get' | 'getHistory'>,
  id: string
): MemoryProvenanceTrace {
  const current = store.get(id)
  if (!current) throw new Error(`Memory not found: ${id}`)
  const history: readonly MemoryRevision[] = store.getHistory(id)
  // History is append-only; the current record is always the latest revision.
  const steps: MemoryProvenanceStep[] = history
    .slice()
    .sort((left, right) => left.revision - right.revision)
    .map((revision) => ({ ...revision }))
  return { id, current, steps }
}

/** Aggregates provenance origin counts for one scope (for the memory center UI). */
export function provenanceSummary(records: readonly MemoryRecord[]): {
  readonly total: number
  readonly byOrigin: readonly { readonly origin: MemoryProvenanceKind; readonly count: number }[]
} {
  const counts = new Map<MemoryProvenanceKind, number>()
  for (const record of records) {
    counts.set(record.provenance.origin, (counts.get(record.provenance.origin) ?? 0) + 1)
  }
  return {
    total: records.length,
    byOrigin: [...counts.entries()]
      .map(([origin, count]) => ({ origin, count }))
      .sort((left, right) => right.count - left.count || left.origin.localeCompare(right.origin))
  }
}
