/**
 * Main-process OpenAgent Core singletons.
 *
 * One event bus, capability registry and tool dispatcher per main process.
 * Existing modules adapt into these; they do not replace Cherry services.
 */
import {
  InMemoryCapabilityRegistry,
  OpenAgentEventBus,
  OpenAgentToolDispatcher,
  createCoreEvent,
  type OpenAgentCapabilityDescriptor,
  type OpenAgentEvent,
  type OpenAgentEventEmitOptions,
  type OpenAgentEventName,
  type OpenAgentEventPayloads,
  type OpenAgentToolDescriptor,
  type OpenAgentToolHandler,
  type OpenAgentToolResult
} from '@shared/ai/core'

const coreEventBus = new OpenAgentEventBus({ maxHistory: 2000 })
const coreCapabilities = new InMemoryCapabilityRegistry()
const coreTools = new OpenAgentToolDispatcher()

export function getCoreEventBus(): OpenAgentEventBus {
  return coreEventBus
}

export function getCoreCapabilities(): InMemoryCapabilityRegistry {
  return coreCapabilities
}

export function getCoreToolDispatcher(): OpenAgentToolDispatcher {
  return coreTools
}

export function emitCoreEvent<TName extends OpenAgentEventName>(
  name: TName,
  payload: OpenAgentEventPayloads[TName],
  options: {
    readonly traceId?: string
    readonly source?: string
    readonly onError?: OpenAgentEventEmitOptions['onError']
  } = {}
): OpenAgentEvent<TName> {
  const event = createCoreEvent(name, payload, {
    traceId: options.traceId,
    source: options.source ?? 'main'
  })
  coreEventBus.emit(event, { onError: options.onError })
  return event
}

export function registerCoreCapability(descriptor: OpenAgentCapabilityDescriptor): void {
  coreCapabilities.upsert(descriptor)
}

export function unregisterCoreCapability(id: string): boolean {
  return coreCapabilities.unregister(id)
}

export function registerCoreTool(descriptor: OpenAgentToolDescriptor, handler: OpenAgentToolHandler): void {
  coreTools.register(descriptor, handler)
}

export function dispatchCoreTool(
  name: string,
  input: unknown,
  options?: { readonly signal?: AbortSignal }
): Promise<OpenAgentToolResult> {
  return coreTools.dispatch(name, input, options)
}

/** Test-only resets for isolated unit runs. */
export function resetCoreForTest(): void {
  coreEventBus.resetListeners()
  coreEventBus.clear()
  coreCapabilities.clear()
  for (const tool of coreTools.list()) coreTools.unregister(tool.name)
}
