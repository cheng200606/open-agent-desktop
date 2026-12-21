/**
 * OpenAgent 本地插件（开发者模式）的跨进程共享契约。
 * 第三方插件没有安全沙箱：默认不加载，打开开发者模式后才允许安装与启动。
 */
export type OpenAgentPluginKind = 'tool' | 'ui' | 'theme'
export type OpenAgentPluginRuntimeKind = 'js' | 'cli'
export type OpenAgentPluginStatus = 'stopped' | 'starting' | 'running' | 'crashed' | 'error'

export interface OpenAgentPluginToolDescriptor {
  readonly name: string
  readonly description: string
  /** Optional JSON Schema for the tool input; shown in the plugin page. */
  readonly inputSchema?: Record<string, unknown>
  /**
   * Explicitly expose this tool to a Hermes task. Both flags are required:
   * `readOnly` is a developer contract (not a security sandbox), while
   * `taskCallable` is the separate opt-in for model-initiated invocation.
   */
  readonly taskCallable?: boolean
  readonly readOnly?: boolean
}

/** A namespaced, read-only tool that may cross the per-task plugin bridge. */
export interface OpenAgentTaskToolDescriptor {
  readonly name: string
  readonly pluginId: string
  readonly toolName: string
  readonly description: string
  readonly inputSchema: Record<string, unknown>
}

export interface OpenAgentPluginManifest {
  readonly schemaVersion: 1
  readonly id: string
  readonly name: string
  readonly version: string
  readonly description?: string
  readonly kind: OpenAgentPluginKind
  /** Required for kind='tool'. */
  readonly runtime?: OpenAgentPluginRuntimeKind
  /** Tool: JS module or CLI script path relative to the plugin folder. */
  readonly entry?: string
  /** CLI: optional executable override; when omitted, the script runs under Electron's Node. */
  readonly command?: string
  readonly args?: readonly string[]
  readonly tools?: readonly OpenAgentPluginToolDescriptor[]
  /** Workflow events this plugin wants to receive, e.g. "task.completed". */
  readonly triggers?: readonly string[]
  /** UI/theme: HTML entry rendered inside a sandboxed iframe without same-origin access. */
  readonly ui?: { readonly title: string; readonly file: string }
  readonly theme?: { readonly title: string; readonly file: string }
}

export interface OpenAgentPluginView {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly description: string
  readonly kind: OpenAgentPluginKind
  readonly runtime?: OpenAgentPluginRuntimeKind
  readonly tools: readonly OpenAgentPluginToolDescriptor[]
  readonly triggers: readonly string[]
  readonly uiTitle?: string
  readonly enabled: boolean
  readonly status: OpenAgentPluginStatus
  readonly lastError?: string
  readonly installedAt: string
}

export interface OpenAgentPluginsInfo {
  readonly developerMode: boolean
  readonly plugins: readonly OpenAgentPluginView[]
  /** Fixed risk notice shown verbatim in the plugin page. */
  readonly riskNotice: string
}

export interface OpenAgentPluginToolResult {
  readonly ok: boolean
  readonly result?: unknown
  readonly error?: string
}

export interface OpenAgentPluginLogs {
  readonly pluginId: string
  readonly lines: readonly string[]
}

export interface OpenAgentPluginUiBundle {
  readonly pluginId: string
  readonly title: string
  readonly html: string
}

export const OPENAGENT_PLUGIN_RISK_NOTICE =
  '本地开发者插件可以运行任意代码，没有安全沙箱，风险由你自行承担。请只安装你信任的插件；默认不加载，打开开发者模式后才会安装和运行。'

export const OPENAGENT_PLUGIN_SUPPORTED_TRIGGERS = ['task.completed'] as const
