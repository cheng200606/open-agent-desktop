/**
 * OpenAgent Core shared contracts (Phase 1).
 *
 * Unified event names and capability descriptors shared by main, preload and
 * renderer. These types are additive and do not change the frozen M2 task
 * workbench contract in `taskWorkbench.ts`.
 */

export type OpenAgentEventName =
  | 'conversation.created'
  | 'message.received'
  | 'agent.started'
  | 'task.created'
  | 'task.planned'
  | 'task.started'
  | 'task.paused'
  | 'task.completed'
  | 'task.failed'
  | 'tool.called'
  | 'tool.completed'
  | 'tool.failed'
  | 'tool.approval.requested'
  | 'tool.approval.resolved'
  | 'agent.reflected'
  | 'memory.updated'
  | 'plugin.loaded'
  | 'plugin.unloaded'

export interface OpenAgentEventBase<TName extends OpenAgentEventName = OpenAgentEventName> {
  readonly id: string
  readonly name: TName
  readonly timestamp: string
  readonly traceId?: string
  readonly source?: string
}

export interface OpenAgentEventPayloads {
  'conversation.created': { conversationId?: string; sessionId?: string; workspaceId?: string }
  'message.received': { conversationId?: string; sessionId?: string; messageId?: string; role?: string }
  'agent.started': { agentId?: string; taskId?: string; runtime?: string }
  'task.created': { taskId: string; taskType?: string; state?: string; workspaceId?: string }
  'task.planned': { taskId: string; stepCount?: number }
  'task.started': { taskId: string }
  'task.paused': { taskId: string; reason?: string }
  'task.completed': { taskId: string; state?: string; artifact?: unknown }
  'task.failed': { taskId: string; code?: string; message?: string }
  'tool.called': { toolName: string; taskId?: string; callId?: string }
  'tool.completed': { toolName: string; taskId?: string; callId?: string }
  'tool.failed': { toolName: string; taskId?: string; callId?: string; error?: string }
  'tool.approval.requested': { toolName: string; approvalId: string; sessionId?: string; callId?: string }
  'tool.approval.resolved': {
    toolName: string
    approvalId: string
    sessionId?: string
    approved: boolean
    reason?: string
  }
  'agent.reflected': { taskId?: string; summary?: string; attempt?: number }
  'memory.updated': { memoryId?: string; scope?: string; action?: string }
  'plugin.loaded': { pluginId: string; kind?: string }
  'plugin.unloaded': { pluginId: string; kind?: string; reason?: string }
}

export type OpenAgentEvent<TName extends OpenAgentEventName = OpenAgentEventName> = OpenAgentEventBase<TName> & {
  readonly name: TName
  readonly payload: OpenAgentEventPayloads[TName]
}

export type OpenAgentCapabilityKind =
  | 'model'
  | 'tool'
  | 'mcp'
  | 'skill'
  | 'plugin'
  | 'subagent'
  | 'workflow'
  | 'memory'
  | 'computer-use'

export interface OpenAgentCapabilityDescriptor {
  readonly id: string
  readonly kind: OpenAgentCapabilityKind
  readonly name: string
  readonly description?: string
  readonly version?: string
  readonly source?: string
  readonly readOnly?: boolean
  readonly enabled?: boolean
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface OpenAgentCapabilityQuery {
  readonly kind?: OpenAgentCapabilityKind
  readonly enabledOnly?: boolean
  readonly text?: string
}

export type OpenAgentToolRisk = 'low' | 'medium' | 'high'

export interface OpenAgentToolDescriptor {
  readonly name: string
  readonly description: string
  readonly inputSchema?: Readonly<Record<string, unknown>>
  readonly risk?: OpenAgentToolRisk
  readonly permission?: string
  /** Explicit risk category consumed by `assessToolRisk` (e.g. `file-delete`, `git-push`). */
  readonly riskCategory?: string
  /** When true, the permission gate requires approval even for declared read-only tools. */
  readonly requiresApproval?: boolean
  readonly timeoutMs?: number
  readonly source?: string
  readonly readOnly?: boolean
}

export interface OpenAgentToolResult {
  readonly ok: boolean
  readonly result?: unknown
  readonly error?: string
  readonly durationMs?: number
  /** True when the call was stopped by the permission gate before reaching the handler. */
  readonly denied?: boolean
}
