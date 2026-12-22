import { describe, expect, it } from 'vitest'

import { InMemoryMemoryStore } from '../memory'
import {
  MemoryRetriever,
  cosineSimilarity,
  createHashedEmbedder,
  matchesProvenance,
  provenanceSummary,
  traceMemoryProvenance
} from '../memoryRetrieval'

function createStore() {
  let counter = 0
  return new InMemoryMemoryStore({
    now: () => '2026-12-22T00:00:00.000Z',
    generateId: (layer) => `${layer}-${++counter}`
  })
}

const base = (scope = 'proj-a') => ({
  scope,
  provenance: { origin: 'task' as const, sourceId: 'task-1', confidence: 0.8 }
})

function seed(store: InMemoryMemoryStore) {
  store.put({
    ...base(),
    layer: 'procedural',
    content: 'read markdown todo inputs then write report.md',
    tags: ['workflow', 'report']
  })
  store.put({
    ...base(),
    layer: 'semantic',
    content: 'Report files must keep source ordering and exclude completed items',
    tags: ['format']
  })
  store.put({
    ...base(),
    layer: 'episodic',
    content: 'completed: summarize markdown todo files into report.md | steps: 2/2',
    tags: ['task', 'completed']
  })
  store.put({
    scope: 'proj-b',
    provenance: { origin: 'task' as const, sourceId: 'task-1', confidence: 0.8 },
    layer: 'semantic',
    content: 'project B report ordering rule'
  })
}

describe('matchesProvenance', () => {
  it('filters by origin, sourceId and confidence range', () => {
    const store = createStore()
    const taskRecord = store.put({ ...base(), layer: 'semantic', content: 'task fact' })
    const userRecord = store.put({
      layer: 'semantic',
      scope: 'proj-a',
      content: 'user preference',
      provenance: { origin: 'user', confidence: 0.95 }
    })
    expect(matchesProvenance(taskRecord, { origins: ['task'] })).toBe(true)
    expect(matchesProvenance(taskRecord, { origins: ['user'] })).toBe(false)
    expect(matchesProvenance(taskRecord, { sourceId: 'task-1' })).toBe(true)
    expect(matchesProvenance(taskRecord, { sourceId: 'other' })).toBe(false)
    expect(matchesProvenance(userRecord, { minConfidence: 0.9 })).toBe(true)
    expect(matchesProvenance(taskRecord, { minConfidence: 0.9 })).toBe(false)
    expect(matchesProvenance(userRecord, { maxConfidence: 0.9 })).toBe(false)
    expect(matchesProvenance(taskRecord, { origins: ['task'], sourceId: 'task-1', minConfidence: 0.5 })).toBe(true)
  })

  it('filters by recordedAt time window', () => {
    const store = createStore()
    const record = store.put({
      ...base(),
      layer: 'semantic',
      content: 'fact',
      provenance: { origin: 'task', sourceId: 'task-1', confidence: 0.8, recordedAt: '2026-12-22T00:00:00.000Z' }
    })
    expect(matchesProvenance(record, { recordedAfter: '2026-12-21T00:00:00.000Z' })).toBe(true)
    expect(matchesProvenance(record, { recordedBefore: '2026-12-21T00:00:00.000Z' })).toBe(false)
    expect(matchesProvenance(record, { recordedAfter: '2026-12-23T00:00:00.000Z' })).toBe(false)
    expect(matchesProvenance(record, { recordedAfter: 'not-a-date' })).toBe(false)
  })
})

describe('hashed embedder and cosine similarity', () => {
  it('is deterministic, normalized and gives higher similarity to related text', () => {
    const embedder = createHashedEmbedder(128)
    const a = embedder.embed('markdown report ordering rule') as readonly number[]
    const aAgain = embedder.embed('markdown report ordering rule') as readonly number[]
    expect(a).toEqual(aAgain)
    const norm = Math.sqrt(a.reduce((sum, value) => sum + value * value, 0))
    expect(norm).toBeCloseTo(1, 5)

    const related = embedder.embed('report ordering markdown') as readonly number[]
    const unrelated = embedder.embed('weather forecast for tomorrow') as readonly number[]
    expect(cosineSimilarity(a, related)).toBeGreaterThan(cosineSimilarity(a, unrelated))
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 5)
    expect(cosineSimilarity([], [])).toBe(0)
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0)
  })

  it('matches CJK queries via character bigrams', () => {
    const embedder = createHashedEmbedder(64)
    const a = embedder.embed('生成报告文件') as readonly number[]
    const related = embedder.embed('报告 文件 生成') as readonly number[]
    const unrelated = embedder.embed('天气预报') as readonly number[]
    expect(cosineSimilarity(a, related)).toBeGreaterThan(cosineSimilarity(a, unrelated))
  })
})

describe('MemoryRetriever', () => {
  it('uses keyword-only scoring without an embedder and returns ranked hits with reasons', async () => {
    const store = createStore()
    seed(store)
    const retriever = new MemoryRetriever({ store })
    const result = await retriever.retrieve({ scope: 'proj-a', query: 'report markdown todo' })
    expect(result.scope).toBe('proj-a')
    expect(result.hits.length).toBeGreaterThan(0)
    expect(result.hits[0]?.matchReasons).toContain('keyword')
    expect(result.hits[0]?.semanticScore).toBeUndefined()
    expect(result.hits.every((hit) => hit.record.scope === 'proj-a')).toBe(true)
    expect(result.hits.some((hit) => hit.record.scope === 'proj-b')).toBe(false)
  })

  it('combines keyword and semantic scores with an embedder and records both reasons', async () => {
    const store = createStore()
    seed(store)
    const retriever = new MemoryRetriever({ store, embedder: createHashedEmbedder(128) })
    const result = await retriever.retrieve({ scope: 'proj-a', query: 'markdown report ordering' })
    expect(result.hits.length).toBeGreaterThan(0)
    const top = result.hits[0]
    expect(top.keywordScore).toBeGreaterThan(0)
    expect(top.semanticScore).toBeGreaterThan(0)
    expect(top.matchReasons).toEqual(expect.arrayContaining(['keyword', 'semantic']))
    expect(top.score).toBeGreaterThan(0)
    expect(top.score).toBeLessThanOrEqual(1)
    // Hybrid scoring differs from keyword-only scoring.
    const keywordOnly = await new MemoryRetriever({ store }).retrieve({
      scope: 'proj-a',
      query: 'markdown report ordering'
    })
    expect(top.score).not.toBeCloseTo(keywordOnly.hits[0]?.score ?? 0, 5)
  })

  it('respects layer, provenance, minScore and limit filters', async () => {
    const store = createStore()
    seed(store)
    const retriever = new MemoryRetriever({ store, embedder: createHashedEmbedder(128) })
    const proceduralOnly = await retriever.retrieve({
      scope: 'proj-a',
      query: 'report',
      layers: ['procedural']
    })
    expect(proceduralOnly.hits.every((hit) => hit.record.layer === 'procedural')).toBe(true)

    const highConfidence = await retriever.retrieve({
      scope: 'proj-a',
      query: 'report',
      provenance: { minConfidence: 0.9 }
    })
    expect(highConfidence.hits).toEqual([])

    const limited = await retriever.retrieve({ scope: 'proj-a', query: 'report', limit: 1 })
    expect(limited.hits).toHaveLength(1)

    const minScore = await retriever.retrieve({ scope: 'proj-a', query: 'report', minScore: 0.99 })
    expect(minScore.hits.every((hit) => hit.score >= 0.99)).toBe(true)
  })

  it('includes global memories only when explicitly requested and rejects missing scope', async () => {
    const store = createStore()
    seed(store)
    store.put({
      layer: 'semantic',
      scope: 'global',
      content: 'global preference: report ordering',
      provenance: { origin: 'user', confidence: 0.9 }
    })
    const retriever = new MemoryRetriever({ store })
    const scoped = await retriever.retrieve({ scope: 'proj-a', query: 'report ordering' })
    expect(scoped.hits.every((hit) => hit.record.scope === 'proj-a')).toBe(true)
    const withGlobal = await retriever.retrieve({ scope: 'proj-a', query: 'report ordering', includeGlobal: true })
    expect(withGlobal.hits.some((hit) => hit.record.scope === 'global')).toBe(true)
    await expect(retriever.retrieve({ scope: '  ', query: 'x' })).rejects.toThrow('scope')
  })

  it('never recalls a deleted record or deleted scope (deletion guarantee)', async () => {
    const store = createStore()
    const semantic = store.put({ ...base(), layer: 'semantic', content: 'report ordering secret fact' })
    seed(store)
    const retriever = new MemoryRetriever({ store, embedder: createHashedEmbedder(128) })
    const before = await retriever.retrieve({ scope: 'proj-a', query: 'report ordering' })
    expect(before.hits.some((hit) => hit.record.id === semantic.id)).toBe(true)

    expect(store.delete(semantic.id)).toBe(true)
    const after = await retriever.retrieve({ scope: 'proj-a', query: 'report ordering' })
    expect(after.hits.some((hit) => hit.record.id === semantic.id)).toBe(false)
    expect(after.hits.some((hit) => hit.record.content === 'report ordering secret fact')).toBe(false)

    store.deleteScope('proj-a')
    const afterDelete = await retriever.retrieve({ scope: 'proj-a', query: 'report' })
    expect(afterDelete.hits).toEqual([])
    expect(afterDelete.considered).toBe(0)
    // Another project is unaffected.
    expect(store.list({ scope: 'proj-b' })).toHaveLength(1)
  })

  it('invalidates cached embeddings when a record is updated', async () => {
    const store = createStore()
    const record = store.put({ ...base(), layer: 'semantic', content: 'alpha beta gamma' })
    const embedder = createHashedEmbedder(64)
    const retriever = new MemoryRetriever({ store, embedder })
    const first = await retriever.retrieve({ scope: 'proj-a', query: 'alpha beta' })
    expect(first.hits[0]?.semanticScore).toBeGreaterThan(0)

    store.put({ ...base(), id: record.id, layer: 'semantic', content: 'completely different words here' })
    // The old query no longer matches the rewritten content (stale embedding is not reused).
    const stale = await retriever.retrieve({ scope: 'proj-a', query: 'alpha beta' })
    expect(stale.hits.some((candidate) => candidate.record.id === record.id)).toBe(false)
    const fresh = await retriever.retrieve({ scope: 'proj-a', query: 'different words' })
    const hit = fresh.hits.find((candidate) => candidate.record.id === record.id)
    expect(hit?.record.content).toBe('completely different words here')
    expect(hit?.record.revision).toBe(2)
    expect(hit?.semanticScore).toBeGreaterThan(0)

    retriever.invalidate(record.id)
    retriever.invalidate()
    expect((await retriever.retrieve({ scope: 'proj-a', query: 'different' })).hits.length).toBeGreaterThan(0)
  })

  it('handles an empty query (provenance/recency-only listing) and empty store', async () => {
    const store = createStore()
    const empty = new MemoryRetriever({ store })
    const emptyResult = await empty.retrieve({ scope: 'proj-a', query: 'anything' })
    expect(emptyResult.hits).toEqual([])
    expect(emptyResult.considered).toBe(0)

    seed(store)
    const listed = await empty.retrieve({ scope: 'proj-a', query: '' })
    expect(listed.hits).toHaveLength(3)
    expect(listed.hits.every((hit) => hit.score === 0)).toBe(true)
  })
})

describe('provenance tracing', () => {
  it('traces revision history and provenance for a record, and throws once deleted', () => {
    const store = createStore()
    const created = store.put({
      ...base(),
      layer: 'semantic',
      content: 'initial fact',
      provenance: { origin: 'task', sourceId: 'task-9', confidence: 0.6 }
    })
    store.put({
      id: created.id,
      layer: 'semantic',
      scope: 'proj-a',
      content: 'revised fact',
      provenance: { origin: 'reflection', sourceId: 'reflect-1', confidence: 0.9 }
    })
    const trace = traceMemoryProvenance(store, created.id)
    expect(trace.id).toBe(created.id)
    expect(trace.current.revision).toBe(2)
    expect(trace.steps.map((step) => step.revision)).toEqual([1, 2])
    expect(trace.steps.map((step) => step.provenance.origin)).toEqual(['task', 'reflection'])
    expect(trace.steps[1]?.provenance.sourceId).toBe('reflect-1')

    store.delete(created.id)
    expect(() => traceMemoryProvenance(store, created.id)).toThrow('Memory not found')
  })

  it('summarizes provenance origins by frequency', () => {
    const store = createStore()
    seed(store)
    store.put({
      layer: 'semantic',
      scope: 'proj-a',
      content: 'user pref',
      provenance: { origin: 'user', confidence: 0.95 }
    })
    const summary = provenanceSummary(store.list({ scope: 'proj-a' }))
    expect(summary.total).toBe(4)
    expect(summary.byOrigin[0]).toEqual({ origin: 'task', count: 3 })
    expect(summary.byOrigin[1]).toEqual({ origin: 'user', count: 1 })
    expect(provenanceSummary([]).total).toBe(0)
  })
})
