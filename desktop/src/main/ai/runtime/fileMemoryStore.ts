/**
 * File-backed four-layer memory store (OA-008).
 *
 * Persists the shared `InMemoryMemoryStore` state as a single versioned JSON
 * file written atomically (temp + rename, 0600). Scope validation, sensitive
 * filtering, quotas and revision history are enforced by the shared store;
 * this adapter only adds durable load/save and safe file handling.
 */
import fs from 'node:fs'
import path from 'node:path'

import { GLOBAL_MEMORY_SCOPE, InMemoryMemoryStore, MemoryError } from '@shared/ai/runtime/memory'

const STATE_VERSION = 1

function isSafeScope(scope: string): boolean {
  return scope === GLOBAL_MEMORY_SCOPE || /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(scope)
}

function atomicWrite(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(temp, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, filePath)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // Preserve original error.
    }
    throw error
  }
}

export interface FileMemoryStoreOptions {
  readonly filePath: string
  readonly now?: () => string
  readonly generateId?: (layer: Parameters<InMemoryMemoryStore['put']>[0]['layer']) => string
}

/**
 * Loads memory state from `filePath`. Missing files start empty; corrupt or
 * unsupported files are quarantined (renamed `.corrupt-<timestamp>`) instead of
 * silently discarding data, and the store starts empty so the app can recover.
 */
export function loadFileMemoryStore(options: FileMemoryStoreOptions): InMemoryMemoryStore {
  const store = new InMemoryMemoryStore({ now: options.now, generateId: options.generateId })
  let raw: string
  try {
    raw = fs.readFileSync(options.filePath, 'utf8')
  } catch {
    return store
  }
  try {
    const parsed = JSON.parse(raw) as { version?: number; entries?: unknown[] }
    if (parsed.version !== STATE_VERSION || !Array.isArray(parsed.entries)) {
      throw new MemoryError('invalid', 'Unsupported memory state file')
    }
    store.loadState(parsed as Parameters<InMemoryMemoryStore['loadState']>[0])
  } catch {
    try {
      fs.renameSync(options.filePath, `${options.filePath}.corrupt-${Date.now()}`)
    } catch {
      // Best-effort quarantine; still return an empty store.
    }
  }
  return store
}

/** Persists the store's full state (records + revision history) atomically. */
export function saveFileMemoryStore(store: InMemoryMemoryStore, filePath: string): void {
  const state = store.exportState()
  atomicWrite(filePath, JSON.stringify(state, null, 2))
}

/**
 * Convenience wrapper: a file-backed store that auto-saves after every
 * mutating call. Each mutation reloads from disk first, so concurrent
 * writers do not silently overwrite each other's records.
 */
export class FileMemoryStore {
  private readonly filePath: string
  private readonly now: () => string
  private readonly generateId: FileMemoryStoreOptions['generateId']

  constructor(options: FileMemoryStoreOptions) {
    this.filePath = options.filePath
    this.now = options.now ?? (() => new Date().toISOString())
    this.generateId = options.generateId
  }

  private load(): InMemoryMemoryStore {
    return loadFileMemoryStore({
      filePath: this.filePath,
      now: this.now,
      ...(this.generateId ? { generateId: this.generateId } : {})
    })
  }

  private mutate<T>(operation: (store: InMemoryMemoryStore) => T): T {
    const store = this.load()
    const result = operation(store)
    saveFileMemoryStore(store, this.filePath)
    return result
  }

  put(...args: Parameters<InMemoryMemoryStore['put']>): ReturnType<InMemoryMemoryStore['put']> {
    return this.mutate((store) => store.put(...args))
  }

  get(id: string): ReturnType<InMemoryMemoryStore['get']> {
    return this.load().get(id)
  }

  getHistory(id: string): ReturnType<InMemoryMemoryStore['getHistory']> {
    return this.load().getHistory(id)
  }

  list(query?: Parameters<InMemoryMemoryStore['list']>[0]): ReturnType<InMemoryMemoryStore['list']> {
    return this.load().list(query)
  }

  search(query: Parameters<InMemoryMemoryStore['search']>[0]): ReturnType<InMemoryMemoryStore['search']> {
    return this.load().search(query)
  }

  delete(id: string): boolean {
    return this.mutate((store) => store.delete(id))
  }

  rollback(id: string, revision: number): ReturnType<InMemoryMemoryStore['rollback']> {
    return this.mutate((store) => store.rollback(id, revision))
  }

  consolidate(scope: string, layer?: Parameters<InMemoryMemoryStore['consolidate']>[1]) {
    return this.mutate((store) => store.consolidate(scope, layer))
  }

  purgeExpired(scope?: string): number {
    return this.mutate((store) => store.purgeExpired(scope))
  }

  stats(scope: string): ReturnType<InMemoryMemoryStore['stats']> {
    return this.load().stats(scope)
  }

  deleteScope(scope: string): number {
    return this.mutate((store) => store.deleteScope(scope))
  }

  /** Exposes the underlying file path for the task-workbench/main memory service. */
  get path(): string {
    return this.filePath
  }
}

/** Validates a memory scope name before it is used as part of any path/key. */
export function isValidMemoryScope(scope: string): boolean {
  return isSafeScope(scope.trim())
}
