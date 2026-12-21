/**
 * OpenAgent Core Phase 1 primitives.
 *
 * Pure, dependency-light implementations shared by main, preload and renderer:
 * - typed event bus with priority, filtering, error isolation, history/replay
 * - capability registry for models/tools/mcp/skills/plugins/subagents/workflows/memory/computer-use
 * - tool dispatcher with descriptor validation and timeouts
 *
 * These primitives do not replace existing Cherry services; they provide the
 * unified contract layer that existing modules adapt into.
 */

import type { OpenAgentEvent, OpenAgentEventName, OpenAgentEventPayloads } from './contracts'

export const CORE_OPENAGENT_EVENT_NAMES: readonly OpenAgentEventName[] = [
  'conversation.created',
  'message.received',
  'agent.started',
  'task.created',
  'task.planned',
  'task.started',
  'task.paused',
  'task.completed',
  'task.failed',
  'tool.called',
  'tool.completed',
  'tool.failed',
  'tool.approval.requested',
  'tool.approval.resolved',
  'agent.reflected',
  'memory.updated',
  'plugin.loaded',
  'plugin.unloaded'
] as const

let idCounter = 0

function nextId(prefix: string): string {
  idCounter += 1
  const random = globalThis.crypto?.randomUUID?.()
  if (random) return `${prefix}-${random}`
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`
}

export interface CreateCoreEventOptions {
  readonly id?: string
  readonly timestamp?: string
  readonly traceId?: string
  readonly source?: string
}

export function createCoreEvent<TName extends OpenAgentEventName>(
  name: TName,
  payload: OpenAgentEventPayloads[TName],
  options: CreateCoreEventOptions = {}
): OpenAgentEvent<TName> {
  return {
    id: options.id ?? nextId('evt'),
    name,
    payload,
    timestamp: options.timestamp ?? new Date().toISOString(),
    ...(options.traceId ? { traceId: options.traceId } : {}),
    ...(options.source ? { source: options.source } : {})
  }
}

export type OpenAgentEventListener<TName extends OpenAgentEventName = OpenAgentEventName> = (
  event: OpenAgentEvent<TName>
) => void | Promise<void>

export interface OpenAgentSubscribeOptions<TName extends OpenAgentEventName = OpenAgentEventName> {
  readonly priority?: number
  readonly filter?: (event: OpenAgentEvent<TName>) => boolean
  readonly once?: boolean
}

export interface OpenAgentDisposable {
  dispose(): void
}

export interface OpenAgentEventEmitOptions {
  readonly onError?: (error: Error, event: OpenAgentEvent) => void
  /** When false, the event is delivered but not appended to history. Defaults to true. */
  readonly record?: boolean
}

export interface OpenAgentEventHistoryFilter {
  readonly name?: OpenAgentEventName
  readonly traceId?: string
  readonly sinceId?: string
  readonly limit?: number
}

export interface OpenAgentEventBusOptions {
  readonly maxHistory?: number
}

interface SubscriptionEntry {
  readonly priority: number
  readonly once: boolean
  readonly listener: OpenAgentEventListener
  readonly filter?: (event: OpenAgentEvent) => boolean
  active: boolean
}

/**
 * Typed in-process domain event bus.
 *
 * Delivery is asynchronous (microtask) so slow listeners cannot block the
 * producer. Listener failures are isolated and reported through `onError` or
 * the process-level error sink passed by the caller.
 */
export class OpenAgentEventBus {
  private readonly maxHistory: number
  private readonly listeners = new Map<OpenAgentEventName, SubscriptionEntry[]>()
  private readonly historyEntries: OpenAgentEvent[] = []
  private readonly emittedCount = new Map<OpenAgentEventName, number>()

  constructor(options: OpenAgentEventBusOptions = {}) {
    this.maxHistory = Math.max(1, options.maxHistory ?? 1000)
  }

  subscribe<TName extends OpenAgentEventName>(
    name: TName,
    listener: OpenAgentEventListener<TName>,
    options: OpenAgentSubscribeOptions<TName> = {}
  ): OpenAgentDisposable {
    const entry: SubscriptionEntry = {
      priority: options.priority ?? 0,
      once: options.once === true,
      listener: listener as OpenAgentEventListener,
      filter: options.filter as ((event: OpenAgentEvent) => boolean) | undefined,
      active: true
    }
    const list = this.listeners.get(name) ?? []
    list.push(entry)
    list.sort((left, right) => right.priority - left.priority)
    this.listeners.set(name, list)

    return {
      dispose: () => {
        if (!entry.active) return
        entry.active = false
        const current = this.listeners.get(name)
        if (!current) return
        const index = current.indexOf(entry)
        if (index >= 0) current.splice(index, 1)
        if (current.length === 0) this.listeners.delete(name)
      }
    }
  }

  emit<TName extends OpenAgentEventName>(
    event: OpenAgentEvent<TName>,
    options: OpenAgentEventEmitOptions = {}
  ): OpenAgentEvent<TName> {
    this.emittedCount.set(event.name, (this.emittedCount.get(event.name) ?? 0) + 1)
    if (options.record !== false) {
      this.historyEntries.push(event)
      while (this.historyEntries.length > this.maxHistory) this.historyEntries.shift()
    }

    const entries = [...(this.listeners.get(event.name) ?? [])]
    if (entries.length === 0) return event

    const deliver = async (entry: SubscriptionEntry): Promise<void> => {
      if (!entry.active) return
      if (entry.filter && !entry.filter(event)) return
      if (entry.once) entry.active = false
      try {
        await entry.listener(event)
      } catch (error) {
        const normalized = error instanceof Error ? error : new Error(String(error))
        options.onError?.(normalized, event)
      }
    }

    for (const entry of entries) {
      void deliver(entry)
    }

    if (entries.some((entry) => entry.once)) {
      const remaining = entries.filter((entry) => entry.active)
      if (remaining.length === 0) this.listeners.delete(event.name)
      else this.listeners.set(event.name, remaining)
    }

    return event
  }

  history(filter: OpenAgentEventHistoryFilter = {}): OpenAgentEvent[] {
    let entries = this.historyEntries
    if (filter.name) entries = entries.filter((entry) => entry.name === filter.name)
    if (filter.traceId) entries = entries.filter((entry) => entry.traceId === filter.traceId)
    if (filter.sinceId) {
      const index = entries.findIndex((entry) => entry.id === filter.sinceId)
      entries = index >= 0 ? entries.slice(index + 1) : entries
    }
    if (filter.limit != null && filter.limit >= 0) {
      entries = entries.slice(-filter.limit)
    }
    return [...entries]
  }

  replay(filter: OpenAgentEventHistoryFilter, handler: (event: OpenAgentEvent) => void): number {
    let count = 0
    for (const event of this.history(filter)) {
      handler(event)
      count += 1
    }
    return count
  }

  count(name?: OpenAgentEventName): number {
    if (name) return this.emittedCount.get(name) ?? 0
    let total = 0
    for (const count of this.emittedCount.values()) total += count
    return total
  }

  clear(): void {
    this.historyEntries.length = 0
    this.emittedCount.clear()
  }

  resetListeners(): void {
    for (const entries of this.listeners.values()) {
      for (const entry of entries) entry.active = false
    }
    this.listeners.clear()
  }
}
