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
  type OpenAgentToolAuthorizer,
  type OpenAgentToolDescriptor,
  type OpenAgentToolHandler,
  type OpenAgentToolResult
} from '@shared/ai/core'

import {
  createCorePermissionGate,
  type CorePermissionApprovalHandler,
  type CorePermissionGateEvent
} from './permissionGuard'

const coreEventBus = new OpenAgentEventBus({ maxHistory: 2000 })
const coreCapabilities = new InMemoryCapabilityRegistry()
const coreTools = new OpenAgentToolDispatcher()

/** Optional approval callback consulted by the Core tool permission gate. */
let coreToolApprovalHandler: CorePermissionApprovalHandler | undefined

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

/**
 * Registers (or clears) the approval callback used when a Core tool call
 * requires user approval. Without a handler such calls are denied.
 */
export function setCoreToolApprovalHandler(handler: CorePermissionApprovalHandler | undefined): void {
  coreToolApprovalHandler = handler
}

function emitGateEvent(event: CorePermissionGateEvent): void {
  try {
    if (event.type === 'requested') {
      emitCoreEvent(
        'tool.approval.requested',
        { toolName: event.toolName, approvalId: event.approvalId },
        { source: 'permissionGate' }
      )
    } else {
      emitCoreEvent(
        'tool.approval.resolved',
        {
          toolName: event.toolName,
          approvalId: event.approvalId,
          approved: event.approved,
          ...(event.reason ? { reason: event.reason } : {})
        },
        { source: 'permissionGate' }
      )
    }
  } catch {
    // Event observers must never change a permission decision.
  }
}

const corePermissionAuthorizer: OpenAgentToolAuthorizer = (descriptor, input) => {
  const handler = coreToolApprovalHandler
  const gate = createCorePermissionGate({
    ...(handler ? { onApproval: (request) => handler(request) } : {}),
    onEvent: emitGateEvent
  })
  return gate.authorize(descriptor, input)
}

export function dispatchCoreTool(
  name: string,
  input: unknown,
  options?: { readonly signal?: AbortSignal; readonly authorize?: OpenAgentToolAuthorizer }
): Promise<OpenAgentToolResult> {
  return coreTools.dispatch(name, input, {
    ...(options?.signal ? { signal: options.signal } : {}),
    authorize: async (descriptor, args) => {
      const mandatory = await corePermissionAuthorizer(descriptor, args)
      if (!mandatory.allow || !options?.authorize) return mandatory
      return options.authorize(descriptor, args)
    }
  })
}

/** Test-only resets for isolated unit runs. */
export function resetCoreForTest(): void {
  coreToolApprovalHandler = undefined
  coreEventBus.resetListeners()
  coreEventBus.clear()
  coreCapabilities.clear()
  for (const tool of coreTools.list()) coreTools.unregister(tool.name)
}
