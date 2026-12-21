import type { OpenAgentCapabilityDescriptor, OpenAgentCapabilityKind, OpenAgentCapabilityQuery } from './contracts'

export interface OpenAgentCapabilityRegistry {
  register(descriptor: OpenAgentCapabilityDescriptor): void
  upsert(descriptor: OpenAgentCapabilityDescriptor): void
  unregister(id: string): boolean
  get(id: string): OpenAgentCapabilityDescriptor | undefined
  list(query?: OpenAgentCapabilityQuery): OpenAgentCapabilityDescriptor[]
  byKind(kind: OpenAgentCapabilityKind): OpenAgentCapabilityDescriptor[]
  clear(): void
}

export class InMemoryCapabilityRegistry implements OpenAgentCapabilityRegistry {
  private readonly entries = new Map<string, OpenAgentCapabilityDescriptor>()

  register(descriptor: OpenAgentCapabilityDescriptor): void {
    if (!descriptor.id || !descriptor.name) {
      throw new Error('Capability requires both id and name')
    }
    if (this.entries.has(descriptor.id)) {
      throw new Error(`Capability already registered: ${descriptor.id}`)
    }
    this.entries.set(descriptor.id, descriptor)
  }

  upsert(descriptor: OpenAgentCapabilityDescriptor): void {
    if (!descriptor.id || !descriptor.name) {
      throw new Error('Capability requires both id and name')
    }
    this.entries.set(descriptor.id, descriptor)
  }

  unregister(id: string): boolean {
    return this.entries.delete(id)
  }

  get(id: string): OpenAgentCapabilityDescriptor | undefined {
    return this.entries.get(id)
  }

  list(query: OpenAgentCapabilityQuery = {}): OpenAgentCapabilityDescriptor[] {
    const text = query.text?.trim().toLowerCase()
    const result: OpenAgentCapabilityDescriptor[] = []
    for (const descriptor of this.entries.values()) {
      if (query.kind && descriptor.kind !== query.kind) continue
      if (query.enabledOnly && descriptor.enabled !== true) continue
      if (text) {
        const haystack = `${descriptor.name} ${descriptor.description ?? ''} ${descriptor.id}`.toLowerCase()
        if (!haystack.includes(text)) continue
      }
      result.push(descriptor)
    }
    return result
  }

  byKind(kind: OpenAgentCapabilityKind): OpenAgentCapabilityDescriptor[] {
    return this.list({ kind })
  }

  clear(): void {
    this.entries.clear()
  }
}
