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

export function createWorkbenchPingTool(): ReadonlyMcpTool {
  return {
    descriptor: {
      name: 'workbench_ping',
      description: 'Returns the fixed read-only test marker. Never modifies any resource.',
      readOnly: true
    },
    call: () => ({ marker: READONLY_MCP_MARKER, readOnly: true })
  }
}

export function createWorkbenchListTool(projects: () => readonly string[]): ReadonlyMcpTool {
  return {
    descriptor: {
      name: 'workbench_list_projects',
      description: 'Lists project ids visible to this test server (read-only).',
      readOnly: true
    },
    call: () => ({ projects: [...projects()] })
  }
}

export interface McpCallLogEntry {
  readonly timestamp: string
  readonly projectId: string
  readonly tool: string
  readonly ok: boolean
  readonly code?: McpErrorCode
  readonly argsDigest?: string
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
    return value.length > maxStringLength ? `${value.slice(0, maxStringLength)}…` : value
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

/**
 * In-process MCP connection used by the Task Workbench. It models the transport
 * lifecycle (connect/disconnect/reconnect), authorization and context caching that the
 * real ACP MCP binding must respect.
 */
export class ReadonlyMcpAdapter {
  private connected = false
  private activeProjectId: string | undefined
  private readonly allowed: Set<string>
  private readonly tools: Map<string, ReadonlyMcpTool>
  private readonly contexts = new Map<string, McpSessionContext>()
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
          `Tool ${tool.descriptor.name} is not read-only`,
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
    if (!this.allowed.has(projectId)) {
      throw new ReadonlyMcpError(
        'mcp_unauthorized',
        `Project ${projectId} is not allowed to use the read-only MCP test server`,
        'Select an authorized test project or leave the tool disconnected'
      )
    }
    if (this.activeProjectId && this.activeProjectId !== projectId) {
      this.contexts.clear()
    }
    this.connected = true
    this.activeProjectId = projectId
  }

  disconnect(): void {
    this.connected = false
  }

  /** Simulates transport recovery; project authorization is re-checked on the next call. */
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
          `Project ${projectId} is not authorized for tool ${name}`,
          'Only the connected project may call this tool'
        )
      }
      if (!tool || !tool.descriptor.readOnly) {
        throw new ReadonlyMcpError(
          'mcp_unauthorized',
          `Tool ${name} is not available (read-only allowlist)`,
          'Use workbench_ping'
        )
      }
      const result = tool.call(args)
      this.logs.push({
        timestamp: this.now(),
        projectId,
        tool: name,
        ok: true,
        argsDigest: JSON.stringify(redactMcpLog(args))
      })
      return result
    } catch (error) {
      const mcpError =
        error instanceof ReadonlyMcpError
          ? error
          : new ReadonlyMcpError('mcp_tool_not_found', 'Unexpected MCP failure', 'Inspect server state')
      this.logs.push({
        timestamp: this.now(),
        projectId,
        tool: name,
        ok: false,
        code: mcpError.code
      })
      throw mcpError
    }
  }

  /**
   * Returns a cached session context when the key (project + runtime + model) matches.
   * A different key invalidates every cached context so nothing crosses projects/models.
   */
  resolveContext(input: { projectId: string; runtime: string; model: string }): McpSessionContext {
    if (!this.allowed.has(input.projectId)) {
      throw new ReadonlyMcpError(
        'mcp_unauthorized',
        `Project ${input.projectId} is not authorized`,
        'Use an authorized project'
      )
    }
    const key = `${input.projectId}::${input.runtime}::${input.model}`
    const existing = this.contexts.get(key)
    if (existing) {
      existing.callCount += 1
      return existing
    }
    if (this.contexts.size > 0) {
      // A project, runtime or model switch must never reuse another context.
      this.contexts.clear()
    }
    const context: McpSessionContext = {
      key,
      projectId: input.projectId,
      runtime: input.runtime,
      model: input.model,
      createdAt: this.now(),
      callCount: 1
    }
    this.contexts.set(key, context)
    return context
  }

  getContextCount(): number {
    return this.contexts.size
  }

  getRedactedLogs(): McpCallLogEntry[] {
    return this.logs.map((entry) => ({
      ...entry,
      ...(entry.argsDigest ? { argsDigest: String(redactMcpText(entry.argsDigest)) } : {})
    }))
  }
}
