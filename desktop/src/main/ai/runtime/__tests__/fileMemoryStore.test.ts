import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { FileMemoryStore, isValidMemoryScope, loadFileMemoryStore, saveFileMemoryStore } from '../fileMemoryStore'

const dirs: string[] = []

function tempFile(name = 'memory.json'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-memory-'))
  dirs.push(dir)
  return path.join(dir, name)
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('file-backed memory store', () => {
  it('persists records and revision history across reloads', () => {
    const file = tempFile()
    const store = new FileMemoryStore({ filePath: file, now: () => '2026-12-22T00:00:00.000Z' })
    const created = store.put({
      layer: 'semantic',
      scope: 'proj-a',
      content: 'project uses markdown reports',
      tags: ['format'],
      provenance: { origin: 'task', sourceId: 't-1' }
    })
    store.put({
      id: created.id,
      layer: 'semantic',
      scope: 'proj-a',
      content: 'project uses markdown reports v2',
      provenance: { origin: 'task' }
    })
    store.put({
      layer: 'procedural',
      scope: 'proj-a',
      content: 'read inputs then write report.md',
      provenance: { origin: 'skill' }
    })

    const reloaded = loadFileMemoryStore({ filePath: file })
    expect(reloaded.stats('proj-a').total).toBe(2)
    expect(reloaded.get(created.id)?.content).toBe('project uses markdown reports v2')
    expect(reloaded.getHistory(created.id)).toHaveLength(2)
    expect(reloaded.list({ scope: 'proj-a', layer: 'procedural' })).toHaveLength(1)
  })

  it('keeps project scopes isolated on disk and deletes a scope without touching others', () => {
    const file = tempFile()
    const store = new FileMemoryStore({ filePath: file })
    store.put({ layer: 'semantic', scope: 'proj-a', content: 'fact A', provenance: { origin: 'task' } })
    store.put({ layer: 'semantic', scope: 'proj-b', content: 'fact B', provenance: { origin: 'task' } })

    expect(store.deleteScope('proj-a')).toBe(1)
    const reloaded = loadFileMemoryStore({ filePath: file })
    expect(reloaded.list({ scope: 'proj-a' })).toEqual([])
    expect(reloaded.list({ scope: 'proj-b' }).map((record) => record.content)).toEqual(['fact B'])
  })

  it('supports rollback, consolidation and expiry purge through the file store', () => {
    let now = '2026-12-22T00:00:00.000Z'
    const file = tempFile()
    const store = new FileMemoryStore({ filePath: file, now: () => now })
    const created = store.put({
      layer: 'semantic',
      scope: 'proj-a',
      content: 'first',
      provenance: { origin: 'task' }
    })
    store.put({ id: created.id, layer: 'semantic', scope: 'proj-a', content: 'second', provenance: { origin: 'task' } })
    expect(store.rollback(created.id, 1).content).toBe('first')
    expect(store.get(created.id)?.revision).toBe(3)

    store.put({ layer: 'semantic', scope: 'proj-a', content: '  first ', provenance: { origin: 'task' } })
    expect(store.consolidate('proj-a').merged).toBe(1)

    store.put({
      layer: 'working',
      scope: 'proj-a',
      content: 'scratch',
      expiresAt: '2026-12-22T01:00:00.000Z',
      provenance: { origin: 'task' }
    })
    expect(store.purgeExpired('proj-a')).toBe(0)
    now = '2026-12-22T02:00:00.000Z'
    expect(store.purgeExpired('proj-a')).toBe(1)
  })

  it('quarantines a corrupt state file and starts empty instead of throwing', () => {
    const file = tempFile()
    fs.writeFileSync(file, '{not valid json', 'utf8')
    const store = loadFileMemoryStore({ filePath: file })
    expect(store.stats('proj-a').total).toBe(0)
    const quarantined = fs.readdirSync(path.dirname(file)).filter((name) => name.includes('memory.json.corrupt-'))
    expect(quarantined).toHaveLength(1)
  })

  it('treats unsupported versions as corrupt and rejects invalid state on load', () => {
    const file = tempFile()
    fs.writeFileSync(file, JSON.stringify({ version: 99, entries: [] }), 'utf8')
    const store = loadFileMemoryStore({ filePath: file })
    expect(store.stats('proj-a').total).toBe(0)
  })

  it('does not leave temp files behind and writes atomically', () => {
    const file = tempFile()
    const store = loadFileMemoryStore({ filePath: file })
    store.put({ layer: 'semantic', scope: 'proj-a', content: 'atomic', provenance: { origin: 'task' } })
    saveFileMemoryStore(store, file)
    const leftovers = fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'))
    expect(leftovers).toEqual([])
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBe(1)
  })

  it('validates memory scope names', () => {
    expect(isValidMemoryScope('proj-a')).toBe(true)
    expect(isValidMemoryScope('global')).toBe(true)
    expect(isValidMemoryScope('../escape')).toBe(false)
    expect(isValidMemoryScope('')).toBe(false)
    expect(isValidMemoryScope('a/b')).toBe(false)
  })

  it('rejects blocked content before writing to disk', () => {
    const file = tempFile()
    const store = new FileMemoryStore({ filePath: file })
    expect(() =>
      store.put({ layer: 'semantic', scope: 'proj-a', content: 'password: x', provenance: { origin: 'task' } })
    ).toThrow()
    expect(fs.existsSync(file)).toBe(false)
  })
})
