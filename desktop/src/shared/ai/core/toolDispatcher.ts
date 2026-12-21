import type { OpenAgentToolDescriptor, OpenAgentToolResult } from './contracts'

export type OpenAgentToolHandler = (
  input: unknown,
  context: { readonly signal: AbortSignal }
) => unknown | Promise<unknown>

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
    options: { readonly signal?: AbortSignal } = {}
  ): Promise<OpenAgentToolResult> {
    const registered = this.tools.get(name)
    if (!registered) return { ok: false, error: `Tool not registered: ${name}` }

    const startedAt = Date.now()
    const timeoutMs = registered.descriptor.timeoutMs
    const controller = new AbortController()
    const signals: AbortSignal[] = []
    if (options.signal) signals.push(options.signal)
    if (options.signal?.aborted) controller.abort(options.signal.reason)
    if (options.signal) {
      const onAbort = () => controller.abort(options.signal?.reason)
      options.signal.addEventListener('abort', onAbort, { once: true })
      signals.push(options.signal)
    }
    void signals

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
      const result = await Promise.race([invocation, timeoutResult])
      return result
    } finally {
      if (timer) clearTimeout(timer)
      controller.abort()
    }
  }
}
