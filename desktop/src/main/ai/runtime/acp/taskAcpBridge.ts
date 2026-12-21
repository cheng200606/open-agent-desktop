/**
 * T02 — Task Workbench ACP runtime bridge.
 *
 * Wraps the existing ACP driver behind a small, testable transport contract:
 * model/gateway preflight, process lease reuse (destroyed on any context switch),
 * session turns with tool events, bounded cancellation and forced reclaim.
 * It never switches the model/provider silently.
 */
import type { TaskFailureCode, TaskRuntimeId } from '@shared/ai/taskWorkbench'

export const HERMES_MIN_CONTEXT_WINDOW = 64_000
export const WORKBUDDY_GATEWAY = { host: '127.0.0.1', port: 8787 } as const

export class RuntimeBridgeError extends Error {
  readonly code: TaskFailureCode
  readonly retryable: boolean

  constructor(code: TaskFailureCode, message: string, retryable = false) {
    super(message)
    this.name = 'RuntimeBridgeError'
    this.code = code
    this.retryable = retryable
  }
}

export interface RuntimeTurnEvent {
  readonly kind: 'session' | 'message' | 'thinking' | 'status' | 'tool'
  readonly summary: string
  readonly tool?: { readonly name: string; readonly status: 'started' | 'completed' | 'denied' }
}

export interface TaskAcpSession {
  readonly sessionId: string
  sendTurn(prompt: string, onEvent: (event: RuntimeTurnEvent) => void): Promise<{ draft?: string }>
  cancel(): Promise<void>
  close(): Promise<void>
}

export interface StartSessionInput {
  readonly signal?: AbortSignal
  readonly runtime: TaskRuntimeId
  readonly model: string
  readonly cwd: string
  readonly projectId: string
  readonly configVersion?: string
  /** Relative Markdown output file the executor writes inside its staged cwd. */
  readonly outputName?: string
}

export interface TaskAcpTransport {
  startSession(input: StartSessionInput): Promise<TaskAcpSession>
}

export interface GatewayProbe {
  probe(host: string, port: number): Promise<boolean>
}

export interface TaskRuntimeLease {
  readonly key: string
  readonly runtime: TaskRuntimeId
  readonly model: string
  readonly workspaceId: string
  readonly projectId: string
  readonly session: TaskAcpSession
  alive: boolean
}

export interface RuntimeTurnResult {
  readonly ok: boolean
  readonly sessionId: string
  readonly draft?: string
  readonly events: readonly RuntimeTurnEvent[]
  readonly code?: TaskFailureCode
  readonly message?: string
  readonly retryable?: boolean
}

export interface TaskAcpBridgeOptions {
  readonly transport: TaskAcpTransport
  readonly probeGateway?: GatewayProbe
  /** Per-runtime minimum context window; Hermes requires 64000. */
  readonly minContextWindowByRuntime?: Partial<Record<TaskRuntimeId, number>>
  readonly startTimeoutMs?: number
  readonly turnTimeoutMs?: number
  /** How long to wait for a cooperative cancel before force-closing the session. */
  readonly cancelGraceMs?: number
  readonly gateway?: { host: string; port: number }
}

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(onTimeout())
    }, ms)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

export function classifyRuntimeFailure(error: unknown): { code: TaskFailureCode; message: string; retryable: boolean } {
  const message = error instanceof Error ? error.message : String(error)
  if (/\b11128\b/.test(message) || /HTTP\s*400/i.test(message) || /upstream|provider.*reject/i.test(message)) {
    return { code: 'upstream_rejected', message, retryable: false }
  }
  if (/connection closed|process exited|EPIPE|ECONNRESET|closed unexpectedly/i.test(message)) {
    return { code: 'process_exited', message, retryable: true }
  }
  if (/context window|too many tokens|maximum context/i.test(message)) {
    return { code: 'context_window_insufficient', message, retryable: false }
  }
  if (/ENOTFOUND|EHOSTUNREACH|ECONNREFUSED|fetch failed/i.test(message)) {
    return { code: 'gateway_offline', message, retryable: true }
  }
  if (/timed? out|timeout/i.test(message)) {
    return { code: 'timeout', message, retryable: true }
  }
  return { code: 'runtime_unavailable', message, retryable: true }
}

export class TaskAcpBridge {
  private readonly transport: TaskAcpTransport
  private readonly probeGateway?: GatewayProbe
  private readonly minContextByRuntime: Partial<Record<TaskRuntimeId, number>>
  private readonly startTimeoutMs: number
  private readonly turnTimeoutMs: number
  private readonly cancelGraceMs: number
  private readonly gateway: { host: string; port: number }
  private readonly leases = new Map<string, TaskRuntimeLease>()
  private startCount = 0

  constructor(options: TaskAcpBridgeOptions) {
    this.transport = options.transport
    this.probeGateway = options.probeGateway
    this.minContextByRuntime = options.minContextWindowByRuntime ?? { hermes: HERMES_MIN_CONTEXT_WINDOW }
    this.startTimeoutMs = options.startTimeoutMs ?? 60_000
    this.turnTimeoutMs = options.turnTimeoutMs ?? 300_000
    this.cancelGraceMs = options.cancelGraceMs ?? 2_000
    this.gateway = options.gateway ?? WORKBUDDY_GATEWAY
  }

  get startedSessionCount(): number {
    return this.startCount
  }

  get activeLeaseKeys(): string[] {
    return [...this.leases.values()].filter((lease) => lease.alive).map((lease) => lease.key)
  }

  /**
   * Checks gateway reachability and the declared context window before any process starts.
   * Never substitutes another model or provider.
   */
  async preflight(input: {
    runtime: TaskRuntimeId
    model: string
    contextWindow?: number
  }): Promise<{ ok: true } | { ok: false; code: TaskFailureCode; message: string }> {
    const min = this.minContextByRuntime[input.runtime]
    if (min != null && input.contextWindow != null && input.contextWindow < min) {
      return {
        ok: false,
        code: 'context_window_insufficient',
        message: `${input.runtime} requires a context window of at least ${min}, but ${input.model} declares ${input.contextWindow}`
      }
    }
    if (this.probeGateway) {
      let reachable = false
      try {
        reachable = await this.probeGateway.probe(this.gateway.host, this.gateway.port)
      } catch {
        reachable = false
      }
      if (!reachable) {
        return {
          ok: false,
          code: 'gateway_offline',
          message: `Model gateway ${this.gateway.host}:${this.gateway.port} is unreachable for ${input.runtime}/${input.model}`
        }
      }
    }
    return { ok: true }
  }

  private leaseKey(input: StartSessionInput & { workspaceId?: string }): string {
    return JSON.stringify([input.runtime, input.model, input.workspaceId, input.projectId, input.configVersion, input.cwd, input.outputName])
  }

  /**
   * Reuses a live session only when project, runtime, model, workspace and config version all match.
   * On any mismatch the old session is closed first so contexts never leak across tasks.
   */
  async acquireSession(input: StartSessionInput & { workspaceId: string }): Promise<TaskRuntimeLease> {
    const key = this.leaseKey(input)
    const existing = this.leases.get(key)
    if (existing?.alive && existing.session.sessionId) {
      return existing
    }
    if (existing) this.leases.delete(key)

    for (const [otherKey, other] of [...this.leases.entries()]) {
      if (otherKey !== key) {
        await this.closeLease(other)
        this.leases.delete(otherKey)
      }
    }

    this.startCount += 1
    let session: TaskAcpSession
    const startup = new AbortController()
    const signal = input.signal ? AbortSignal.any([input.signal, startup.signal]) : startup.signal
    try {
      signal.throwIfAborted()
      const pending = this.transport.startSession({ ...input, signal })
      session = await withTimeout(
        pending.then(async (opened) => {
          if (signal.aborted) {
            await opened.close()
            signal.throwIfAborted()
          }
          return opened
        }),
        this.startTimeoutMs,
        () =>
          new RuntimeBridgeError(
            'start_timeout',
            `Starting ${input.runtime}/${input.model} timed out after ${this.startTimeoutMs}ms`,
            true
          )
      )
    } catch (error) {
      startup.abort()
      if (error instanceof RuntimeBridgeError) throw error
      const failure = classifyRuntimeFailure(error)
      if (failure.code === 'timeout') {
        throw new RuntimeBridgeError('start_timeout', failure.message, true)
      }
      throw new RuntimeBridgeError(failure.code, failure.message, failure.retryable)
    }

    const lease: TaskRuntimeLease = {
      key,
      runtime: input.runtime,
      model: input.model,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      session,
      alive: true
    }
    this.leases.set(key, lease)
    return lease
  }

  async runTurn(
    lease: TaskRuntimeLease,
    prompt: string,
    onEvent?: (event: RuntimeTurnEvent) => void
  ): Promise<RuntimeTurnResult> {
    if (!lease.alive) {
      return {
        ok: false,
        sessionId: lease.session.sessionId,
        events: [],
        code: 'process_exited',
        message: 'Runtime lease already closed',
        retryable: true
      }
    }
    const events: RuntimeTurnEvent[] = []
    const emit = (event: RuntimeTurnEvent) => {
      events.push(event)
      onEvent?.(event)
    }
    try {
      const result = await withTimeout(
        lease.session.sendTurn(prompt, emit),
        this.turnTimeoutMs,
        () => new RuntimeBridgeError('timeout', `Turn timed out after ${this.turnTimeoutMs}ms`, true)
      )
      emit({ kind: 'message', summary: 'Turn completed' })
      return { ok: true, sessionId: lease.session.sessionId, draft: result.draft, events }
    } catch (error) {
      if (error instanceof RuntimeBridgeError && error.code === 'timeout') {
        await this.cancelLease(lease)
        return {
          ok: false,
          sessionId: lease.session.sessionId,
          events,
          code: 'timeout',
          message: error.message,
          retryable: true
        }
      }
      const failure = classifyRuntimeFailure(error)
      if (failure.code === 'process_exited') await this.closeLease(lease)
      return {
        ok: false,
        sessionId: lease.session.sessionId,
        events,
        code: failure.code,
        message: failure.message,
        retryable: failure.retryable
      }
    }
  }

  /**
   * Cooperative cancel with a bounded grace period. If the CLI does not acknowledge in
   * time, the session is force-closed and marked reclaimed. Safe to call repeatedly.
   */
  async cancelLease(lease: TaskRuntimeLease): Promise<{ cancelled: boolean; reclaimed: boolean }> {
    if (!lease.alive) return { cancelled: true, reclaimed: false }
    let reclaimed = false
    try {
      await withTimeout(
        lease.session.cancel(),
        this.cancelGraceMs,
        () => new RuntimeBridgeError('timeout', 'Cancel acknowledgement timed out')
      )
    } catch {
      reclaimed = true
    }
    // Cooperative acknowledgement does not guarantee that the child exited.
    await this.closeLease(lease)
    return { cancelled: true, reclaimed }
  }

  async closeLease(lease: TaskRuntimeLease): Promise<void> {
    if (!lease.alive) return
    lease.alive = false
    this.leases.delete(lease.key)
    try {
      await withTimeout(
        lease.session.close(),
        this.cancelGraceMs,
        () => new RuntimeBridgeError('timeout', 'Session close timed out')
      )
    } catch {
      // Force-close is best effort; the lease is already marked dead.
    }
  }

  /** Releases every live session. Used when a task ends or the app shuts down. */
  async reclaimAll(): Promise<void> {
    for (const [key, lease] of [...this.leases.entries()]) {
      await this.closeLease(lease)
      this.leases.delete(key)
    }
  }
}
