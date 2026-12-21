export {
  dispatchCoreTool,
  emitCoreEvent,
  getCoreCapabilities,
  getCoreEventBus,
  getCoreToolDispatcher,
  registerCoreCapability,
  registerCoreTool,
  resetCoreForTest,
  unregisterCoreCapability
} from './singletons'
export {
  createTaskCoreEventObserver,
  emitConversationCreated,
  emitMessageReceived,
  dispatchRegisteredTool,
  emitPluginLifecycle,
  emitToolCalled,
  emitToolCompleted,
  emitToolFailed,
  emitToolApprovalRequested,
  emitToolApprovalResolved,
  listPluginViewsForCore,
  resetCoreBridgeForTest,
  syncPluginCapabilities
} from './bridgeImpl'
export type { TaskRecord } from './bridgeImpl'
export { syncCherryCapabilities } from './capabilitySources'
export type { SyncCapabilitySummary } from './capabilitySources'
export { OpenAgentCoreService } from './CoreCapabilityService'
export { createCoreAgentEventObserver } from './agentRuntimeBridge'
