/**
 * Bridges existing OpenAgent modules into the OpenAgent Core contracts.
 *
 * - Maps persisted TaskEvent records into core domain events.
 * - Registers plugin tools and metadata capabilities in the unified registry/dispatcher.
 * - Publishes plugin lifecycle events.
 *
 * Existing IPC and task contracts stay unchanged.
 */
import type { OpenAgentPluginRuntime } from '@main/ai/plugins/pluginRuntime'
import type { OpenAgentEventName, OpenAgentEventPayloads } from '@shared/ai/core'
import type { OpenAgentPluginView } from '@shared/ai/openAgentPlugins'
import type { TaskEvent, TaskRecord } from '@shared/ai/taskWorkbench'

import {
  dispatchCoreTool,
  emitCoreEvent,
  getCoreCapabilities,
  getCoreToolDispatcher,
  registerCoreCapability,
  registerCoreTool,
  resetCoreForTest as resetCoreSingletons,
  unregisterCoreCapability
} from './singletons'

type CoreEmitter = <TName extends OpenAgentEventName>(
  name: TName,
  payload: OpenAgentEventPayloads[TName],
  options?: { readonly traceId?: string; readonly source?: string }
) => void

/**
 * Returns a `TaskWorkbenchOptions.onTaskEvent` observer that mirrors persisted
 * task events into the core event bus. Unknown/irrelevant events are ignored.
 */
export function createTaskCoreEventObserver(emit: CoreEmitter = emitCoreEvent): (event: TaskEvent) => void {
  return (event) => {
    const traceId = event.taskId
    const source = 'taskWorkbench'
    switch (event.type) {
      case 'task.created':
        emit(
          'task.created',
          {
            taskId: event.taskId,
            workspaceId: event.payload.workspaceId,
            state: 'queued',
            taskType: 'file-report'
          },
          { traceId, source }
        )
        return
      case 'state.changed': {
        const to = event.payload.to
        if (to === 'running') emit('task.started', { taskId: event.taskId }, { traceId, source })
        if (to === 'succeeded') emit('task.completed', { taskId: event.taskId, state: to }, { traceId, source })
        if (to === 'failed' || to === 'rejected' || to === 'cancelled' || to === 'interrupted') {
          emit('task.failed', { taskId: event.taskId, code: to, message: event.payload.reason }, { traceId, source })
        }
        return
      }
      case 'tool.event': {
        const toolName = event.payload.name
        if (event.payload.status === 'started')
          emit('tool.called', { toolName, taskId: event.taskId }, { traceId, source })
        if (event.payload.status === 'completed') {
          emit('tool.completed', { toolName, taskId: event.taskId }, { traceId, source })
        }
        if (event.payload.status === 'denied') {
          emit('tool.failed', { toolName, taskId: event.taskId, error: 'denied' }, { traceId, source })
        }
        return
      }
      case 'task.failed':
        emit(
          'task.failed',
          { taskId: event.taskId, code: event.payload.code, message: event.payload.message },
          { traceId, source }
        )
        return
      default:
        return
    }
  }
}

/** Mirrors plugin enable/disable/install/uninstall lifecycle into the core event bus. */
export function emitPluginLifecycle(event: 'plugin.loaded' | 'plugin.unloaded', pluginId: string, kind?: string): void {
  if (event === 'plugin.loaded') {
    emitCoreEvent('plugin.loaded', { pluginId, ...(kind ? { kind } : {}) }, { source: 'plugins' })
  } else {
    emitCoreEvent('plugin.unloaded', { pluginId, ...(kind ? { kind } : {}) }, { source: 'plugins' })
  }
}

const registeredPluginTools = new Map<string, string>()

function pluginToolName(pluginId: string, toolName: string): string {
  return `openagent_${pluginId.replaceAll('-', '_')}_${toolName.replaceAll('-', '_')}`.toLowerCase()
}

/**
 * Synchronises enabled plugin state into the core capability registry and tool dispatcher.
 * Registers only enabled plugin tools; removes entries for disabled/uninstalled plugins.
 * Plugin execution still goes through `runtime.invokeTool` (existing worker/CLI path).
 */
export async function syncPluginCapabilities(runtime: OpenAgentPluginRuntime): Promise<void> {
  const info = await runtime.getInfo()
  const activeIds = new Set<string>()
  const enabledToolPlugins = new Set<string>()

  for (const plugin of info.plugins) {
    activeIds.add(plugin.id)
    const enabled = plugin.enabled && info.developerMode
    registerCoreCapability({
      id: `plugin:${plugin.id}`,
      kind: 'plugin',
      name: plugin.name,
      description: plugin.description,
      version: plugin.version,
      source: 'openagent-plugins',
      enabled,
      metadata: { status: plugin.status, kind: plugin.kind }
    })
    if (!enabled || plugin.kind !== 'tool') continue
    enabledToolPlugins.add(plugin.id)
    for (const tool of plugin.tools) {
      const publicName = pluginToolName(plugin.id, tool.name)
      const existing = registeredPluginTools.get(publicName)
      if (existing && existing !== plugin.id) continue
      registeredPluginTools.set(publicName, plugin.id)
      try {
        registerCoreTool(
          {
            name: publicName,
            description: tool.description,
            inputSchema: tool.inputSchema,
            source: `plugin:${plugin.id}`,
            readOnly: tool.readOnly === true,
            risk: tool.readOnly === true ? 'low' : 'medium'
          },
          async (input) => {
            const result = await runtime.invokeTool(plugin.id, tool.name, input)
            if (!result.ok) throw new Error(result.error ?? `Plugin tool failed: ${tool.name}`)
            return result.result
          }
        )
        registerCoreCapability({
          id: `tool:${publicName}`,
          kind: 'tool',
          name: tool.name,
          description: tool.description,
          source: `plugin:${plugin.id}`,
          readOnly: tool.readOnly === true,
          enabled: true,
          metadata: { pluginId: plugin.id }
        })
      } catch {
        // Duplicate registrations during resync keep the existing entry; removal happens below.
      }
    }
  }

  for (const descriptor of getCoreCapabilities().byKind('plugin')) {
    const pluginId = descriptor.id.slice('plugin:'.length)
    if (!activeIds.has(pluginId)) unregisterCoreCapability(descriptor.id)
  }
  for (const descriptor of getCoreCapabilities().byKind('tool')) {
    const source = descriptor.source ?? ''
    if (!source.startsWith('plugin:')) continue
    const pluginId = source.slice('plugin:'.length)
    if (!enabledToolPlugins.has(pluginId)) unregisterCoreCapability(descriptor.id)
  }
  for (const [publicName, pluginId] of [...registeredPluginTools.entries()]) {
    const toolSource = getCoreToolDispatcher().get(publicName)?.source ?? ''
    if (!enabledToolPlugins.has(pluginId) || toolSource !== `plugin:${pluginId}`) {
      getCoreToolDispatcher().unregister(publicName)
      registeredPluginTools.delete(publicName)
    }
  }
}

export function listPluginViewsForCore(views: readonly OpenAgentPluginView[]): OpenAgentPluginView[] {
  return [...views]
}

/** Resets core state and bridge bookkeeping for isolated unit runs. */
export function resetCoreBridgeForTest(): void {
  registeredPluginTools.clear()
  resetCoreSingletons()
}

export async function dispatchRegisteredTool(name: string, input: unknown): Promise<unknown> {
  const result = await dispatchCoreTool(name, input)
  if (!result.ok) throw new Error(result.error ?? 'Tool dispatch failed')
  return result.result
}

export type { TaskRecord }

/** Maps a tool approval request into the unified event bus. */
export function emitToolApprovalRequested(input: {
  approvalId: string
  toolName: string
  sessionId?: string
  callId?: string
}): void {
  emitCoreEvent(
    'tool.approval.requested',
    {
      approvalId: input.approvalId,
      toolName: input.toolName,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.callId ? { callId: input.callId } : {})
    },
    { source: 'toolApproval', ...(input.sessionId ? { traceId: input.sessionId } : {}) }
  )
}

/** Maps a resolved/aborted tool approval into the unified event bus. */
export function emitToolApprovalResolved(input: {
  approvalId: string
  toolName: string
  approved: boolean
  sessionId?: string
  reason?: string
}): void {
  emitCoreEvent(
    'tool.approval.resolved',
    {
      approvalId: input.approvalId,
      toolName: input.toolName,
      approved: input.approved,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.reason ? { reason: input.reason } : {})
    },
    { source: 'toolApproval', ...(input.sessionId ? { traceId: input.sessionId } : {}) }
  )
}

/** Maps a conversation/session row into the unified event bus. */
export function emitConversationCreated(input: {
  sessionId: string
  agentId?: string | null
  workspaceId?: string
}): void {
  emitCoreEvent(
    'conversation.created',
    {
      sessionId: input.sessionId,
      ...(input.agentId ? { conversationId: input.agentId } : {}),
      ...(input.workspaceId ? { workspaceId: input.workspaceId } : {})
    },
    { source: 'agentSession', traceId: input.sessionId }
  )
}

/** Maps a persisted session message into the unified event bus. */
export function emitMessageReceived(input: {
  sessionId: string
  messageId: string
  role: string
  agentId?: string | null
}): void {
  emitCoreEvent(
    'message.received',
    {
      sessionId: input.sessionId,
      messageId: input.messageId,
      role: input.role,
      ...(input.agentId ? { conversationId: input.agentId } : {})
    },
    { source: 'agentSession', traceId: input.sessionId }
  )
}

/** Maps an MCP tool invocation into core tool events. */
export function emitToolCalled(input: { toolName: string; source?: string }): void {
  emitCoreEvent('tool.called', { toolName: input.toolName }, { source: input.source ?? 'tool' })
}

export function emitToolCompleted(input: { toolName: string; source?: string }): void {
  emitCoreEvent('tool.completed', { toolName: input.toolName }, { source: input.source ?? 'tool' })
}

export function emitToolFailed(input: { toolName: string; source?: string; error: string }): void {
  emitCoreEvent('tool.failed', { toolName: input.toolName, error: input.error }, { source: input.source ?? 'tool' })
}
