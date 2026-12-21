/**
 * Unified plugin descriptor shared by Cherry and OpenAgent plugin systems.
 *
 * This does not replace either backend. It gives one read/control surface for
 * the capability registry and diagnostics while existing `plugin.*` and
 * `openagent_plugins.*` IPC contracts continue to work unchanged.
 */
export type UnifiedPluginFamily = 'cherry' | 'openagent'

export type UnifiedPluginState =
  | 'enabled'
  | 'disabled'
  | 'loading'
  | 'faulted'
  | 'stopped'
  | 'uninstalled'

export interface UnifiedPluginDescriptor {
  readonly id: string
  readonly family: UnifiedPluginFamily
  readonly name: string
  readonly version: string
  readonly description?: string
  readonly kind: string
  readonly state: UnifiedPluginState
  readonly builtin?: boolean
  readonly source?: string
  readonly tools: readonly string[]
  readonly triggers: readonly string[]
  readonly lastError?: string
}

export interface UnifiedPluginsSnapshot {
  readonly plugins: readonly UnifiedPluginDescriptor[]
  /** Cherry developer mode / OpenAgent developer mode are independent switches. */
  readonly cherryDeveloperMode: boolean
  readonly openAgentDeveloperMode: boolean
  readonly counts: {
    readonly total: number
    readonly cherry: number
    readonly openagent: number
    readonly enabled: number
  }
}
