import type { OpenAgentToolDescriptor, OpenAgentToolResult } from './contracts'

export type OpenAgentToolHandler = (
  input: unknown,
  context: { readonly signal: AbortSignal }
) => unknown | Promise<unknown>

export interface OpenAgentToolAuthorizationDecision {
  readonly allow: boolean
  readonly error?: string
  readonly reason?: string
}

/**
 * Optional policy hook invoked before a tool handler runs. Returning
 * `{ allow: false }` prevents the handler from being called at all.
 */
export type OpenAgentToolAuthorizer = (
  descriptor: OpenAgentToolDescriptor,
  input: unknown
) => OpenAgentToolAuthorizationDecision | Promise<OpenAgentToolAuthorizationDecision>

interface RegisteredTool {
  readonly descriptor: OpenAgentToolDescriptor
  readonly handler: OpenAgentToolHandler
}

export class OpenAgentToolDispatcher {
  private readonly tools = new Map<string, RegisteredTool>()

  register(descriptor: OpenAgentToolDescriptor, handler: OpenAgentToolHandler): void {
    if (!descriptor.name) throw new Error('Tool requires a name')
    const normalized = descriptor.name.trim()
    if (!normalized) throw new Error('Tool requires a name')
    if (this.tools.has(normalized)) throw new Error(`Tool already registered: ${normalized}`)
    this.tools.set(normalized, { descriptor: { ...descriptor, name: normalized }, handler })
  }

  unregister(name: string): boolean {
    return this.tools.delete(name)
  }

  get(name: string): OpenAgentToolDescriptor | undefined {
    return this.tools.get(name)?.descriptor
  }

  list(): OpenAgentToolDescriptor[] {
    return [...this.tools.values()].map((entry) => entry.descriptor)
  }

  async dispatch(
    name: string,
    input: unknown,
    options: { readonly signal?: AbortSignal; readonly authorize?: OpenAgentToolAuthorizer } = {}
  ): Promise<OpenAgentToolResult> {
    const registered = this.tools.get(name)
    if (!registered) return { ok: false, error: `Tool not registered: ${name}` }

    if (options.signal?.aborted) return { ok: false, denied: true, error: 'Tool call cancelled' }
    const startedAt = Date.now()
    if (options.authorize) {
      let decision: OpenAgentToolAuthorizationDecision
      try {
        decision = await options.authorize(registered.descriptor, input)
      } catch (error: unknown) {
        decision = { allow: false, error: error instanceof Error ? error.message : String(error) }
      }
      if (!decision.allow) {
        return {
          ok: false,
          error: decision.error ?? `Tool call denied: ${name}`,
          denied: true,
          durationMs: Date.now() - startedAt
        }
      }
    }

    if (options.signal?.aborted || this.tools.get(name) !== registered) {
      return { ok: false, denied: true, error: 'Tool call cancelled or registration changed' }
    }
    const timeoutMs = registered.descriptor.timeoutMs
    const controller = new AbortController()
    const external = options.signal
    const onAbort = (): void => controller.abort(external?.reason)
    if (external) {
      if (external.aborted) controller.abort(external.reason)
      else external.addEventListener('abort', onAbort, { once: true })
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeoutResult = new Promise<OpenAgentToolResult>((resolve) => {
      if (!timeoutMs || timeoutMs <= 0) return
      timer = setTimeout(() => {
        controller.abort(new Error(`Tool ${name} timed out after ${timeoutMs}ms`))
        resolve({ ok: false, error: `Tool ${name} timed out after ${timeoutMs}ms`, durationMs: Date.now() - startedAt })
      }, timeoutMs)
    })

    try {
      const invocation = (async () => registered.handler(input, { signal: controller.signal }))().then(
        (value): OpenAgentToolResult => ({ ok: true, result: value, durationMs: Date.now() - startedAt }),
        (error: unknown): OpenAgentToolResult => ({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - startedAt
        })
      )
      return await Promise.race([invocation, timeoutResult])
    } finally {
      if (timer) clearTimeout(timer)
      if (external) external.removeEventListener('abort', onAbort)
      controller.abort()
    }
  }
}
