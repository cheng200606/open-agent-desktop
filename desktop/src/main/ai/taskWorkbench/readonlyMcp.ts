/**
 * T09 — Read-only MCP test service and connection adapter.
 *
 * Provides a fixed-marker tool so the host can prove the MCP round trip without any
 * write capability. Every call is project-scoped; switching project or model must drop
 * cached session context so nothing leaks across tasks. Logs are always redacted.
 */

export const READONLY_MCP_MARKER = 'OAD-M2-READONLY-MARKER-7F3A'

export type McpErrorCode = 'mcp_disconnected' | 'mcp_unauthorized' | 'mcp_tool_not_found' | 'mcp_invalid_arguments'

export class ReadonlyMcpError extends Error {
  readonly code: McpErrorCode
  readonly retryable: boolean
  readonly recovery: string

  constructor(code: McpErrorCode, message: string, recovery: string) {
    super(message)
    this.name = 'ReadonlyMcpError'
    this.code = code
    this.retryable = code === 'mcp_disconnected'
    this.recovery = recovery
  }
}

export interface ReadonlyMcpToolDescriptor {
  readonly name: string
  readonly description: string
  readonly readOnly: true
}

export interface ReadonlyMcpTool {
  readonly descriptor: ReadonlyMcpToolDescriptor
  call(args: Record<string, unknown>): unknown
}

function requireEmptyArgs(args: Record<string, unknown>) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) {
    throw new ReadonlyMcpError('mcp_invalid_arguments', 'This tool takes no arguments', 'Retry with an empty object')
  }
}

export function createWorkbenchPingTool(): ReadonlyMcpTool {
  return {
    descriptor: {
      name: 'workbench_ping',
      description: 'Returns the fixed read-only test marker. Never modifies any resource.',
      readOnly: true
    },
    call: (args) => {
      requireEmptyArgs(args)
      return { marker: READONLY_MCP_MARKER, readOnly: true }
    }
  }
}

export function createWorkbenchListTool(projects: () => readonly string[]): ReadonlyMcpTool {
  return {
    descriptor: {
      name: 'workbench_list_projects',
      description: 'Lists project ids visible to this test server (read-only).',
      readOnly: true
    },
    call: (args) => {
      requireEmptyArgs(args)
      return { projects: [...projects()] }
    }
  }
}

export interface McpCallLogEntry {
  readonly timestamp: string
  readonly projectId: string
  readonly tool: string
  readonly ok: boolean
  readonly code?: McpErrorCode
}

export interface McpSessionContext {
  readonly key: string
  readonly projectId: string
  readonly runtime: string
  readonly model: string
  readonly createdAt: string
  callCount: number
}

const SECRET_FIELD_PATTERN = /(authorization|api[-_]?key|token|secret|password|cookie|credential)/i

/** Deeply redacts credential-looking fields and truncates long strings. */
export function redactMcpLog(value: unknown, maxStringLength = 120): unknown {
  if (typeof value === 'string') {
    const safe = redactMcpText(value)
    return safe.length > maxStringLength ? `${safe.slice(0, maxStringLength)}…` : safe
  }
  if (Array.isArray(value)) return value.map((entry) => redactMcpLog(entry, maxStringLength))
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SECRET_FIELD_PATTERN.test(key) ? '[REDACTED]' : redactMcpLog(entry, maxStringLength)
    }
    return output
  }
  return value
}

/** Sanitizes arbitrary text (for example an upstream error message) before it reaches a log. */
export function redactMcpText(text: string): string {
  return text
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 [REDACTED]')
    .replace(/\b(sk|ak|key|token)-[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]')
    .replace(/((?:api[-_]?key|token|authorization|password)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
}

export interface ReadonlyMcpAdapterOptions {
  readonly allowedProjects: readonly string[]
  readonly tools?: readonly ReadonlyMcpTool[]
  readonly now?: () => string
}

/** Read-only tool policy shared with the standalone stdio server. */
export class ReadonlyMcpAdapter {
  private connected = false
  private activeProjectId: string | undefined
  private readonly allowed: Set<string>
  private readonly tools: Map<string, ReadonlyMcpTool>
  private context?: McpSessionContext
  private readonly logs: McpCallLogEntry[] = []
  private readonly now: () => string

  constructor(options: ReadonlyMcpAdapterOptions) {
    this.allowed = new Set(options.allowedProjects)
    this.now = options.now ?? (() => new Date().toISOString())
    this.tools = new Map()
    for (const tool of options.tools ?? [createWorkbenchPingTool()]) {
      if (!tool.descriptor.readOnly) {
        throw new ReadonlyMcpError(
          'mcp_unauthorized',
          'Tool is not read-only',
          'Remove the write tool from the test server'
        )
      }
      this.tools.set(tool.descriptor.name, tool)
    }
  }

  get isConnected(): boolean {
    return this.connected
  }

  connect(projectId: string): void {
    if (!projectId || !this.allowed.has(projectId)) {
      this.disconnect()
      this.activeProjectId = undefined
      throw new ReadonlyMcpError(
        'mcp_unauthorized',
        'Project is not allowed to use the read-only MCP test server',
        'Select an authorized test project or leave the tool disconnected'
      )
    }
    if (this.activeProjectId && this.activeProjectId !== projectId) {
      this.context = undefined
    }
    this.connected = true
    this.activeProjectId = projectId
  }

  disconnect(): void {
    this.connected = false
    this.context = undefined
  }

  reconnect(): void {
    if (!this.activeProjectId || !this.allowed.has(this.activeProjectId)) {
      throw new ReadonlyMcpError(
        'mcp_unauthorized',
        'No authorized project to reconnect to',
        'Reconnect from an authorized project'
      )
    }
    this.connected = true
  }

  listTools(): ReadonlyMcpToolDescriptor[] {
    return [...this.tools.values()].map((tool) => tool.descriptor)
  }

  private record(projectId: string, name: string, code?: McpErrorCode) {
    // Neither model-supplied fields nor arguments are safe to store in diagnostics.
    if (this.logs.length >= 100) this.logs.shift()
    this.logs.push({
      timestamp: this.now(),
      projectId: projectId === this.activeProjectId ? '[active]' : '[other]',
      tool: this.tools.has(name) ? name : '[unknown]',
      ok: !code,
      ...(code && { code })
    })
  }

  callTool(projectId: string, name: string, args: Record<string, unknown> = {}): unknown {
    const tool = this.tools.get(name)
    try {
      if (!this.connected) {
        throw new ReadonlyMcpError(
          'mcp_disconnected',
          'MCP test server is disconnected',
          'Reconnect the MCP server and retry'
        )
      }
      if (!this.allowed.has(projectId) || (this.activeProjectId && this.activeProjectId !== projectId)) {
        throw new ReadonlyMcpError(
          'mcp_unauthorized',
          'Project is not authorized for this tool',
          'Only the connected project may call this tool'
        )
      }
      if (!tool || !tool.descriptor.readOnly) {
        throw new ReadonlyMcpError(
          'mcp_unauthorized',
          'Tool is not available (read-only allowlist)',
          'Use workbench_ping'
        )
      }
      const result = tool.call(args)
      this.record(projectId, name)
      return result
    } catch (error) {
      const mcpError =
        error instanceof ReadonlyMcpError
          ? error
          : new ReadonlyMcpError('mcp_tool_not_found', 'Unexpected MCP failure', 'Inspect server state')
      this.record(projectId, name, mcpError.code)
      throw mcpError
    }
  }

  /**
   * Returns a cached session context when the key (project + runtime + model) matches.
   * A different key invalidates every cached context so nothing crosses projects/models.
   */
  resolveContext(input: { projectId: string; runtime: string; model: string }): McpSessionContext {
    if (!input.projectId || !this.allowed.has(input.projectId)) {
      throw new ReadonlyMcpError('mcp_unauthorized', 'Project is not authorized', 'Use an authorized project')
    }
    if (!this.connected) {
      throw new ReadonlyMcpError(
        'mcp_disconnected',
        'MCP test server is disconnected',
        'Reconnect before using context'
      )
    }
    const key = JSON.stringify([input.projectId, input.runtime, input.model])
    if (this.context?.key === key) {
      this.context.callCount += 1
      return this.context
    }
    this.context = {
      key,
      projectId: input.projectId,
      runtime: input.runtime,
      model: input.model,
      createdAt: this.now(),
      callCount: 1
    }
    return this.context
  }

  getContextCount(): number {
    return this.context ? 1 : 0
  }

  getRedactedLogs(): McpCallLogEntry[] {
    return this.logs.map((entry) => ({ ...entry }))
  }
}
