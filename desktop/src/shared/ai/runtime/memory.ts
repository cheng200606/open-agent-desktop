/**
 * Phase 2 four-layer memory contracts (OA-008).
 *
 * Shared, Electron-free vocabulary for the unified memory system:
 * - Working: current task/context scratch state (short-lived, expiry-capable)
 * - Episodic: completed tasks, trajectories and outcomes
 * - Semantic: facts, knowledge, relations and preferences
 * - Procedural: reusable skills, workflows and strategies
 *
 * Every record carries provenance (origin, source, confidence) and is
 * versioned so updates are auditable and rollback is possible. All queries
 * are scoped to a project to prevent cross-project memory leakage.
 */
export type MemoryLayer = 'working' | 'episodic' | 'semantic' | 'procedural'

export const MEMORY_LAYERS: readonly MemoryLayer[] = ['working', 'episodic', 'semantic', 'procedural']

/** `global` is reserved for cross-project preferences explicitly marked as such. */
export const GLOBAL_MEMORY_SCOPE = 'global'

export type MemoryProvenanceKind = 'task' | 'conversation' | 'user' | 'skill' | 'reflection' | 'import'

export interface MemoryProvenance {
  readonly origin: MemoryProvenanceKind
  /** Id of the task/conversation/skill that produced this memory. */
  readonly sourceId?: string
  /** 0..1 confidence in the recorded content. */
  readonly confidence: number
  /** When the evidence was observed (may differ from storage time). */
  readonly recordedAt: string
}

export interface MemoryRecord {
  readonly id: string
  readonly layer: MemoryLayer
  readonly scope: string
  readonly content: string
  readonly tags: readonly string[]
  readonly provenance: MemoryProvenance
  /** 1-based revision of this record (each update increments it). */
  readonly revision: number
  readonly createdAt: string
  readonly updatedAt: string
  /** Optional expiry (mostly for working memory); expired records are hidden unless requested. */
  readonly expiresAt?: string
  /** 0..1 importance used for consolidation/retrieval ranking. */
  readonly importance?: number
}

export interface MemoryRevision {
  readonly revision: number
  readonly content: string
  readonly tags: readonly string[]
  readonly provenance: MemoryProvenance
  readonly expiresAt?: string
  readonly importance?: number
  readonly at: string
}

export interface MemoryWriteInput {
  readonly id?: string
  readonly layer: MemoryLayer
  readonly scope: string
  readonly content: string
  readonly tags?: readonly string[]
  readonly provenance: Omit<MemoryProvenance, 'recordedAt' | 'confidence'> & {
    readonly recordedAt?: string
    readonly confidence?: number
  }
  readonly expiresAt?: string
  readonly importance?: number
}

export interface MemoryQuery {
  readonly layer?: MemoryLayer
  /** Required unless `includeGlobal` is set; queries never cross project scopes by default. */
  readonly scope?: string
  readonly includeGlobal?: boolean
  readonly text?: string
  readonly tags?: readonly string[]
  readonly minConfidence?: number
  readonly includeExpired?: boolean
  readonly limit?: number
}

export interface MemoryStats {
  readonly scope: string
  readonly total: number
  readonly byLayer: Readonly<Record<MemoryLayer, number>>
}

export type MemoryErrorCode = 'blocked' | 'invalid' | 'quota' | 'not_found' | 'scope_required'

export class MemoryError extends Error {
  readonly code: MemoryErrorCode

  constructor(code: MemoryErrorCode, message: string) {
    super(message)
    this.name = 'MemoryError'
    this.code = code
  }
}

export const MEMORY_MAX_CONTENT_CHARS = 2000
export const MEMORY_MAX_TAGS = 16
export const MEMORY_MAX_RECORDS_PER_SCOPE = 256

/**
 * Sensitive-content filter shared by all layers. Deliberately broad: false
 * positives are acceptable, leaking credentials is not. Mirrors the
 * task-workbench workspace memory guard so both paths agree.
 */
const BLOCKED_PATTERNS: readonly RegExp[] = [
  /(?:password|passwd|secret|api[-_ ]?key|token|密码|密钥|口令)\s*[:=：]/i,
  /bearer\s+\S+/i,
  /-----BEGIN .*PRIVATE KEY-----/,
  /(?:sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{8,}/,
  /https?:\/\/[^/\s]+:[^/\s]+@/,
  /[\w.+-]+@[\w.-]+\.\w+/,
  /\b1[3-9]\d{9}\b/
]

export function containsSensitiveMemoryContent(text: string): boolean {
  return BLOCKED_PATTERNS.some((pattern) => pattern.test(text))
}

/** Normalizes content for duplicate detection and keyword matching. */
export function normalizeMemoryContent(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
}

function tokenize(text: string): string[] {
  return normalizeMemoryContent(text)
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter((token) => token.length > 0)
}

/**
 * Deterministic keyword search: every query token that matches the content or
 * a tag contributes; exact phrase matches rank highest, then token coverage,
 * then importance/recency. No embeddings are required for the first slice.
 */
export function scoreMemoryMatch(record: MemoryRecord, query: string): number {
  const normalizedQuery = normalizeMemoryContent(query)
  if (!normalizedQuery) return 0
  const haystack = normalizeMemoryContent(record.content)
  const tags = record.tags.map((tag) => normalizeMemoryContent(tag))
  let score = 0
  if (haystack.includes(normalizedQuery)) score += 10
  const queryTokens = tokenize(normalizedQuery)
  if (queryTokens.length === 0) return score
  let hits = 0
  for (const token of queryTokens) {
    if (haystack.includes(token) || tags.some((tag) => tag.includes(token))) hits += 1
  }
  score += (hits / queryTokens.length) * 5
  return score
}

function matchesTags(record: MemoryRecord, tags: readonly string[] | undefined): boolean {
  if (!tags || tags.length === 0) return true
  const normalized = tags.map((tag) => normalizeMemoryContent(tag))
  return normalized.every((tag) => record.tags.some((candidate) => normalizeMemoryContent(candidate) === tag))
}

function isExpired(record: MemoryRecord, nowMs: number): boolean {
  if (!record.expiresAt) return false
  const expires = Date.parse(record.expiresAt)
  return Number.isFinite(expires) && expires <= nowMs
}

export interface MemoryStoreOptions {
  readonly now?: () => string
  readonly generateId?: (layer: MemoryLayer) => string
  readonly maxRecordsPerScope?: number
}

interface StoredEntry {
  current: MemoryRecord
  history: MemoryRevision[]
}

/**
 * In-memory four-layer memory store with revision history and rollback.
 * Persistent adapters wrap this type and mirror the same semantics.
 */
export class InMemoryMemoryStore {
  private readonly entries = new Map<string, StoredEntry>()
  private readonly now: () => string
  private readonly generateId: (layer: MemoryLayer) => string
  private readonly maxRecordsPerScope: number

  constructor(options: MemoryStoreOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString())
    this.generateId = options.generateId ?? ((layer) => `${layer}-${Math.random().toString(36).slice(2, 10)}`)
    this.maxRecordsPerScope = options.maxRecordsPerScope ?? MEMORY_MAX_RECORDS_PER_SCOPE
  }

  private requireScope(scope: string | undefined): string {
    const trimmed = scope?.trim()
    if (!trimmed) throw new MemoryError('scope_required', 'Memory operations require a scope (project id or "global")')
    return trimmed
  }

  private validateInput(input: MemoryWriteInput): void {
    if (!MEMORY_LAYERS.includes(input.layer)) throw new MemoryError('invalid', `Unknown memory layer: ${input.layer}`)
    this.requireScope(input.scope)
    const content = input.content?.trim()
    if (!content) throw new MemoryError('invalid', 'Memory content is required')
    if (content.length > MEMORY_MAX_CONTENT_CHARS) {
      throw new MemoryError('quota', `Memory content exceeds ${MEMORY_MAX_CONTENT_CHARS} characters`)
    }
    if (containsSensitiveMemoryContent(content)) {
      throw new MemoryError('blocked', 'Memory content looks like a credential or private identifier')
    }
    if ((input.tags?.length ?? 0) > MEMORY_MAX_TAGS) {
      throw new MemoryError('quota', `Memory has more than ${MEMORY_MAX_TAGS} tags`)
    }
    const confidence = input.provenance?.confidence
    if (confidence !== undefined && (!Number.isFinite(confidence) || confidence < 0 || confidence > 1)) {
      throw new MemoryError('invalid', 'Memory provenance confidence must be between 0 and 1')
    }
  }

  put(input: MemoryWriteInput): MemoryRecord {
    this.validateInput(input)
    const at = this.now()
    const existing = input.id ? this.entries.get(input.id) : undefined
    const id = existing ? existing.current.id : (input.id ?? this.generateId(input.layer))
    if (!existing) {
      const scopeCount = [...this.entries.values()].filter((entry) => entry.current.scope === input.scope.trim()).length
      if (scopeCount >= this.maxRecordsPerScope) {
        throw new MemoryError(
          'quota',
          `Memory scope "${input.scope}" reached its ${this.maxRecordsPerScope}-record limit`
        )
      }
    }
    const provenance: MemoryProvenance = {
      origin: input.provenance.origin,
      ...(input.provenance.sourceId ? { sourceId: input.provenance.sourceId } : {}),
      confidence: input.provenance.confidence ?? 0.7,
      recordedAt: input.provenance.recordedAt ?? at
    }
    const content = input.content.trim()
    const tags = (input.tags ?? []).map((tag) => tag.trim()).filter(Boolean)
    const record: MemoryRecord = {
      id,
      layer: input.layer,
      scope: input.scope.trim(),
      content,
      tags,
      provenance,
      revision: existing ? existing.current.revision + 1 : 1,
      createdAt: existing?.current.createdAt ?? at,
      updatedAt: at,
      ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
      ...(input.importance !== undefined ? { importance: input.importance } : {})
    }
    const revision: MemoryRevision = {
      revision: record.revision,
      content,
      tags,
      provenance,
      ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
      ...(record.importance !== undefined ? { importance: record.importance } : {}),
      at
    }
    if (existing) existing.history.push({ ...revision })
    this.entries.set(id, { current: record, history: existing ? existing.history : [revision] })
    return record
  }

  get(id: string): MemoryRecord | undefined {
    return this.entries.get(id)?.current
  }

  getHistory(id: string): MemoryRevision[] {
    const entry = this.entries.get(id)
    return entry ? entry.history.map((revision) => ({ ...revision })) : []
  }

  list(query: MemoryQuery = {}): MemoryRecord[] {
    return this.collect(query)
  }

  search(query: MemoryQuery): MemoryRecord[] {
    const results = this.collect(query)
      .map((record) => ({ record, score: query.text ? scoreMemoryMatch(record, query.text) : 1 }))
      .filter((entry) => !query.text || entry.score > 0)
      .sort(
        (left, right) =>
          right.score - left.score ||
          (right.record.importance ?? 0) - (left.record.importance ?? 0) ||
          right.record.updatedAt.localeCompare(left.record.updatedAt)
      )
    return results.slice(0, query.limit ?? 50).map((entry) => entry.record)
  }

  private collect(query: MemoryQuery): MemoryRecord[] {
    const nowMs = Date.parse(this.now())
    const scope = query.scope?.trim()
    if (!scope && !query.includeGlobal) {
      throw new MemoryError('scope_required', 'Memory queries require a scope (or includeGlobal: true)')
    }
    const records: MemoryRecord[] = []
    for (const entry of this.entries.values()) {
      const record = entry.current
      if (query.layer && record.layer !== query.layer) continue
      if (scope) {
        if (record.scope !== scope && !(query.includeGlobal && record.scope === GLOBAL_MEMORY_SCOPE)) continue
      } else if (!query.includeGlobal || record.scope !== GLOBAL_MEMORY_SCOPE) {
        continue
      }
      if (query.minConfidence !== undefined && record.provenance.confidence < query.minConfidence) continue
      if (!query.includeExpired && isExpired(record, nowMs)) continue
      if (!matchesTags(record, query.tags)) continue
      records.push(record)
    }
    return records
  }

  delete(id: string): boolean {
    return this.entries.delete(id)
  }

  /** Restores a previous revision's content and appends a new revision (history is never rewritten). */
  rollback(id: string, revision: number): MemoryRecord {
    const entry = this.entries.get(id)
    if (!entry) throw new MemoryError('not_found', `Memory not found: ${id}`)
    const target = entry.history.find((candidate) => candidate.revision === revision)
    if (!target) throw new MemoryError('not_found', `Memory revision not found: ${id}@${revision}`)
    const at = this.now()
    const nextRevision = entry.current.revision + 1
    const base: MemoryRecord = entry.current
    const record: MemoryRecord = {
      id: base.id,
      layer: base.layer,
      scope: base.scope,
      content: target.content,
      tags: [...target.tags],
      provenance: { ...target.provenance },
      revision: nextRevision,
      createdAt: base.createdAt,
      updatedAt: at,
      ...(target.expiresAt ? { expiresAt: target.expiresAt } : {}),
      ...(target.importance !== undefined ? { importance: target.importance } : {})
    }
    const nextEntry: StoredEntry = { current: record, history: [...entry.history] }
    nextEntry.history.push({
      revision: nextRevision,
      content: record.content,
      tags: [...record.tags],
      provenance: { ...record.provenance },
      ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
      ...(record.importance !== undefined ? { importance: record.importance } : {}),
      at
    })
    this.entries.set(id, nextEntry)
    return record
  }

  /**
   * Merges duplicate memories within a scope/layer (normalized content equal).
   * Keeps the oldest record's id and provenance, raises confidence to the
   * maximum observed, unions tags and drops the duplicates. Deterministic.
   */
  consolidate(scope: string, layer?: MemoryLayer): { readonly kept: number; readonly merged: number } {
    const targetScope = this.requireScope(scope)
    const groups = new Map<string, MemoryRecord[]>()
    for (const entry of this.entries.values()) {
      const record = entry.current
      if (record.scope !== targetScope) continue
      if (layer && record.layer !== layer) continue
      const key = `${record.layer}:${normalizeMemoryContent(record.content)}`
      const group = groups.get(key) ?? []
      group.push(record)
      groups.set(key, group)
    }
    let merged = 0
    for (const group of groups.values()) {
      if (group.length < 2) continue
      group.sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
      const [primary, ...duplicates] = group
      const tags = [...new Set(group.flatMap((record) => record.tags))].sort()
      const confidence = Math.max(...group.map((record) => record.provenance.confidence))
      const tagsSorted = tags
      const updated: MemoryRecord = {
        ...primary,
        tags: tagsSorted,
        provenance: { ...primary.provenance, confidence },
        revision: primary.revision + 1,
        updatedAt: this.now()
      }
      const entry = this.entries.get(primary.id)
      if (!entry) continue
      entry.current = updated
      entry.history.push({
        revision: updated.revision,
        content: updated.content,
        tags: [...updated.tags],
        provenance: { ...updated.provenance },
        ...(updated.expiresAt ? { expiresAt: updated.expiresAt } : {}),
        ...(updated.importance !== undefined ? { importance: updated.importance } : {}),
        at: updated.updatedAt
      })
      for (const duplicate of duplicates) {
        this.entries.delete(duplicate.id)
        merged += 1
      }
    }
    return { kept: groups.size, merged }
  }

  /** Removes expired working memories; returns how many were purged. */
  purgeExpired(scope?: string): number {
    const nowMs = Date.parse(this.now())
    let purged = 0
    for (const [id, entry] of this.entries) {
      if (scope && entry.current.scope !== scope) continue
      if (isExpired(entry.current, nowMs)) {
        this.entries.delete(id)
        purged += 1
      }
    }
    return purged
  }

  stats(scope: string): MemoryStats {
    const targetScope = this.requireScope(scope)
    const byLayer: Record<MemoryLayer, number> = { working: 0, episodic: 0, semantic: 0, procedural: 0 }
    let total = 0
    for (const entry of this.entries.values()) {
      if (entry.current.scope !== targetScope) continue
      byLayer[entry.current.layer] += 1
      total += 1
    }
    return { scope: targetScope, total, byLayer }
  }

  /** Removes every record of one project scope (privacy deletion). */
  deleteScope(scope: string): number {
    const targetScope = this.requireScope(scope)
    let removed = 0
    for (const [id, entry] of this.entries) {
      if (entry.current.scope === targetScope) {
        this.entries.delete(id)
        removed += 1
      }
    }
    return removed
  }

  /** Snapshot of all records for persistence adapters. */
  exportRecords(): MemoryRecord[] {
    return [...this.entries.values()].map((entry) => entry.current)
  }

  /** Snapshot with revision history retained (for full persistence). */
  exportState(): {
    readonly version: 1
    readonly entries: readonly { readonly current: MemoryRecord; readonly history: readonly MemoryRevision[] }[]
  } {
    return {
      version: 1,
      entries: [...this.entries.values()].map((entry) => ({
        current: entry.current,
        history: entry.history.map((revision) => ({ ...revision }))
      }))
    }
  }

  loadState(state: {
    readonly version: number
    readonly entries: readonly { readonly current: MemoryRecord; readonly history: readonly MemoryRevision[] }[]
  }): void {
    if (state.version !== 1 || !Array.isArray(state.entries)) {
      throw new MemoryError('invalid', 'Unsupported memory store state')
    }
    this.entries.clear()
    for (const entry of state.entries) {
      if (!entry?.current?.id) continue
      this.entries.set(entry.current.id, {
        current: entry.current,
        history: Array.isArray(entry.history) ? entry.history.map((revision) => ({ ...revision })) : []
      })
    }
  }
}
