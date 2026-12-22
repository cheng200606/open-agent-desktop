import { describe, expect, it } from 'vitest'

import {
  GLOBAL_MEMORY_SCOPE,
  InMemoryMemoryStore,
  MEMORY_MAX_CONTENT_CHARS,
  MEMORY_MAX_RECORDS_PER_SCOPE,
  MemoryError,
  containsSensitiveMemoryContent,
  normalizeMemoryContent,
  scoreMemoryMatch
} from '../memory'
import type { MemoryWriteInput } from '../memory'

function store(now = () => '2026-12-22T00:00:00.000Z') {
  let counter = 0
  return new InMemoryMemoryStore({
    now,
    generateId: (layer) => `${layer}-${++counter}`
  })
}

const VALID_BASE: Omit<MemoryWriteInput, 'layer' | 'content'> = {
  scope: 'proj-a',
  provenance: { origin: 'task', sourceId: 't-1' }
}

describe('four-layer memory store', () => {
  it('stores records across all four layers with provenance and revision 1', () => {
    const memory = store()
    const working = memory.put({ ...VALID_BASE, layer: 'working', content: 'current step: summarize files' })
    const episodic = memory.put({ ...VALID_BASE, layer: 'episodic', content: 'task t-1 completed report.md' })
    const semantic = memory.put({ ...VALID_BASE, layer: 'semantic', content: 'project uses Markdown reports' })
    const procedural = memory.put({ ...VALID_BASE, layer: 'procedural', content: 'read inputs, write report.md' })

    expect(working.revision).toBe(1)
    expect(working.provenance).toMatchObject({ origin: 'task', sourceId: 't-1', confidence: 0.7 })
    expect(episodic.layer).toBe('episodic')
    expect(semantic.layer).toBe('semantic')
    expect(procedural.layer).toBe('procedural')
    expect(memory.stats('proj-a')).toEqual({
      scope: 'proj-a',
      total: 4,
      byLayer: { working: 1, episodic: 1, semantic: 1, procedural: 1 }
    })
  })

  it('updates increment revisions, keep history, and roll back to a prior revision', () => {
    const memory = store()
    const created = memory.put({ ...VALID_BASE, layer: 'semantic', content: 'first version', tags: ['a'] })
    const updated = memory.put({
      ...VALID_BASE,
      id: created.id,
      layer: 'semantic',
      content: 'second version',
      tags: ['a', 'b']
    })
    expect(updated.revision).toBe(2)
    expect(updated.createdAt).toBe(created.createdAt)
    expect(memory.getHistory(created.id)).toHaveLength(2)
    expect(memory.getHistory(created.id).map((entry) => entry.revision)).toEqual([1, 2])

    const rolled = memory.rollback(created.id, 1)
    expect(rolled.revision).toBe(3)
    expect(rolled.content).toBe('first version')
    expect(rolled.tags).toEqual(['a'])
    // History is append-only: rollback appends revision 3 rather than rewriting.
    expect(memory.getHistory(created.id).map((entry) => entry.revision)).toEqual([1, 2, 3])
    expect(() => memory.rollback(created.id, 99)).toThrow(MemoryError)
    expect(() => memory.rollback('missing', 1)).toThrow('Memory not found')
  })

  it('isolates projects and never leaks across scopes unless global is explicitly included', () => {
    const memory = store()
    memory.put({ ...VALID_BASE, layer: 'semantic', scope: 'proj-a', content: 'token-X project A secret rule' })
    memory.put({ ...VALID_BASE, layer: 'semantic', scope: 'proj-b', content: 'project B fact' })
    memory.put({ ...VALID_BASE, layer: 'semantic', scope: GLOBAL_MEMORY_SCOPE, content: 'global preference' })

    const a = memory.list({ scope: 'proj-a' })
    expect(a.map((record) => record.content)).toEqual(['token-X project A secret rule'])
    expect(memory.list({ scope: 'proj-b' }).map((record) => record.content)).toEqual(['project B fact'])
    expect(memory.list({ scope: 'proj-a', includeGlobal: true }).map((record) => record.content)).toEqual([
      'token-X project A secret rule',
      'global preference'
    ])
    expect(memory.list({ scope: 'proj-c' })).toEqual([])
    // Deleting one project's memories never touches another's.
    expect(memory.deleteScope('proj-a')).toBe(1)
    expect(memory.list({ scope: 'proj-a' })).toEqual([])
    expect(memory.stats('proj-b').total).toBe(1)
  })

  it('requires a scope for list/search and refuses unscoped writes', () => {
    const memory = store()
    expect(() => memory.list({})).toThrow(MemoryError)
    expect(() => memory.list({ scope: '   ' })).toThrow(MemoryError)
    expect(() => memory.search({ layer: 'semantic' })).toThrow(MemoryError)
    expect(() => memory.put({ ...VALID_BASE, scope: '', layer: 'semantic', content: 'x' })).toThrow('scope')
    expect(memory.list({ includeGlobal: true })).toEqual([])
  })

  it('blocks credential-like content and validates content, tags, confidence and layers', () => {
    const memory = store()
    const blocked = [
      'password: hunter2',
      'Authorization: Bearer abc123',
      'API_KEY = sk-1234567890abcdef',
      'token: ghp_abcdefgh12345678',
      '联系 zhangsan@example.com',
      '手机号 13800138000'
    ]
    for (const content of blocked) {
      expect(() => memory.put({ ...VALID_BASE, layer: 'semantic', content })).toThrow(MemoryError)
    }
    expect(containsSensitiveMemoryContent('password: x')).toBe(true)
    expect(containsSensitiveMemoryContent('normal project fact')).toBe(false)

    expect(() => memory.put({ ...VALID_BASE, layer: 'semantic', content: '   ' })).toThrow('content is required')
    expect(() =>
      memory.put({ ...VALID_BASE, layer: 'semantic', content: 'x'.repeat(MEMORY_MAX_CONTENT_CHARS + 1) })
    ).toThrow(MemoryError)
    expect(() =>
      memory.put({
        ...VALID_BASE,
        layer: 'semantic',
        content: 'ok',
        tags: Array.from({ length: 17 }, (_, i) => `t${i}`)
      })
    ).toThrow(MemoryError)
    expect(() =>
      memory.put({
        ...VALID_BASE,
        layer: 'semantic',
        content: 'ok',
        provenance: { ...VALID_BASE.provenance, confidence: 1.5 }
      })
    ).toThrow('confidence')
    expect(() => memory.put({ ...VALID_BASE, layer: 'bogus' as never, content: 'ok' })).toThrow('Unknown memory layer')
  })

  it('enforces a per-scope record quota', () => {
    const memory = store()
    for (let index = 0; index < MEMORY_MAX_RECORDS_PER_SCOPE; index += 1) {
      memory.put({ ...VALID_BASE, layer: 'semantic', content: `fact ${index}` })
    }
    expect(() => memory.put({ ...VALID_BASE, layer: 'semantic', content: 'one too many' })).toThrow(MemoryError)
    // Updating an existing record does not count against the quota.
    const existing = memory.list({ scope: 'proj-a' })[0]
    expect(memory.put({ ...VALID_BASE, id: existing.id, layer: 'semantic', content: 'updated fact' }).revision).toBe(2)
  })

  it('searches by keyword and tags, ranking exact phrase and respecting confidence and layer', () => {
    const memory = store()
    memory.put({
      ...VALID_BASE,
      layer: 'semantic',
      content: 'report generation uses Markdown tables',
      tags: ['report']
    })
    memory.put({
      ...VALID_BASE,
      layer: 'semantic',
      content: 'markdown report ordering rules',
      tags: ['report'],
      provenance: { ...VALID_BASE.provenance, confidence: 0.95 }
    })
    memory.put({ ...VALID_BASE, layer: 'procedural', content: 'read inputs then write report.md', tags: ['workflow'] })
    memory.put({ ...VALID_BASE, layer: 'semantic', content: 'unrelated fact about colors' })

    const results = memory.search({ scope: 'proj-a', text: 'report markdown' })
    expect(results.length).toBeGreaterThan(0)
    expect(results.every((record) => /report|markdown/i.test(record.content))).toBe(true)
    expect(
      memory.search({ scope: 'proj-a', text: 'report', layer: 'procedural' }).map((record) => record.content)
    ).toEqual(['read inputs then write report.md'])
    expect(
      memory
        .search({ scope: 'proj-a', text: 'report', minConfidence: 0.9 })
        .every((record) => record.provenance.confidence >= 0.9)
    ).toBe(true)
    expect(memory.search({ scope: 'proj-a', text: 'report', tags: ['report'] })).toHaveLength(2)
    expect(memory.search({ scope: 'proj-a', text: 'nonexistent-token' })).toEqual([])
    expect(scoreMemoryMatch(memory.get('semantic-1')!, 'markdown report')).toBeGreaterThan(0)
    expect(normalizeMemoryContent('  Hello   World ')).toBe('hello world')
  })

  it('hides expired working memories by default and purges them on demand', () => {
    let now = '2026-12-22T00:00:00.000Z'
    const memory = new InMemoryMemoryStore({ now: () => now, generateId: () => 'working-1' })
    memory.put({
      ...VALID_BASE,
      layer: 'working',
      content: 'temporary context',
      expiresAt: '2026-12-22T01:00:00.000Z'
    })
    expect(memory.list({ scope: 'proj-a' })).toHaveLength(1)
    now = '2026-12-22T02:00:00.000Z'
    expect(memory.list({ scope: 'proj-a' })).toEqual([])
    expect(memory.list({ scope: 'proj-a', includeExpired: true })).toHaveLength(1)
    expect(memory.purgeExpired('proj-a')).toBe(1)
    expect(memory.get('working-1')).toBeUndefined()
  })

  it('consolidates duplicate memories, unions tags and keeps confidence', () => {
    const memory = store()
    const first = memory.put({
      ...VALID_BASE,
      layer: 'semantic',
      content: 'Project uses Markdown reports',
      tags: ['format'],
      provenance: { origin: 'task', confidence: 0.5 }
    })
    memory.put({
      ...VALID_BASE,
      layer: 'semantic',
      content: '  project   uses markdown reports ',
      tags: ['format', 'reports'],
      provenance: { origin: 'task', confidence: 0.9 }
    })
    expect(memory.stats('proj-a').total).toBe(2)
    const result = memory.consolidate('proj-a')
    expect(result.merged).toBe(1)
    const remaining = memory.list({ scope: 'proj-a' })
    expect(remaining).toHaveLength(1)
    expect(remaining[0]?.id).toBe(first.id)
    expect(remaining[0]?.tags).toEqual(['format', 'reports'])
    expect(remaining[0]?.provenance.confidence).toBe(0.9)
    expect(memory.getHistory(first.id)).toHaveLength(2)
  })

  it('exports and loads full state (including history) and rejects malformed state', () => {
    const memory = store()
    const created = memory.put({ ...VALID_BASE, layer: 'episodic', content: 'episode one' })
    memory.put({ ...VALID_BASE, id: created.id, layer: 'episodic', content: 'episode one revised' })
    const state = memory.exportState()
    const restored = new InMemoryMemoryStore()
    restored.loadState(state)
    expect(restored.list({ scope: 'proj-a' })).toHaveLength(1)
    expect(restored.getHistory(created.id)).toHaveLength(2)
    expect(restored.get(created.id)?.content).toBe('episode one revised')
    expect(() => restored.loadState({ version: 2, entries: [] })).toThrow('Unsupported')
  })

  it('deletes records and reports missing records', () => {
    const memory = store()
    const record = memory.put({ ...VALID_BASE, layer: 'semantic', content: 'delete me' })
    expect(memory.delete(record.id)).toBe(true)
    expect(memory.delete(record.id)).toBe(false)
    expect(memory.get(record.id)).toBeUndefined()
    expect(memory.getHistory(record.id)).toEqual([])
  })
})
