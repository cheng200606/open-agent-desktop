/**
 * Model-backed Planner, Reflector and Executor for the Phase 2 generic AgentRuntime.
 *
 * Talks to any OpenAI-compatible `/chat/completions` endpoint through an
 * injectable chat function, so it can be unit-tested with a fake transport and
 * pointed at a local gateway without embedding provider credentials. Errors
 * never contain raw response bodies (they can echo request data or secrets).
 */
import type { AgentPlan } from '@shared/ai/runtime/agentTask'

import type { AgentPlanner, AgentReflector, AgentStepExecutor } from './agentRuntime'

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant'
  readonly content: string
}

export type ChatCompletionFn = (
  messages: readonly ChatMessage[],
  options?: { readonly signal?: AbortSignal }
) => Promise<string>

export interface OpenAiCompatibleChatOptions {
  readonly baseUrl: string
  readonly model: string
  readonly apiKey?: string
  readonly fetchImpl?: typeof fetch
  readonly temperature?: number
  readonly timeoutMs?: number
  /** Number of retries for transient gateway failures (429 / 5xx). Default 2. */
  readonly maxRetries?: number
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('Model request cancelled'))
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
}

function backoffMs(status: number | undefined, retryAfter: string | null, attempt: number): number {
  if (retryAfter) {
    const seconds = Number(retryAfter)
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000)
    const when = Date.parse(retryAfter)
    if (Number.isFinite(when)) return Math.min(Math.max(0, when - Date.now()), 30_000)
  }
  if (status === 429) return Math.min(1000 * 2 ** attempt, 30_000)
  return Math.min(500 * 2 ** attempt, 10_000)
}

function extractChatContent(payload: unknown): string {
  const choices = (payload as { choices?: unknown })?.choices
  if (!Array.isArray(choices) || choices.length === 0) throw new Error('Model gateway returned no choices')
  const message = (choices[0] as { message?: { content?: unknown } })?.message
  if (typeof message?.content === 'string') return message.content
  if (Array.isArray(message?.content)) {
    return message.content
      .map((part) => (typeof (part as { text?: unknown })?.text === 'string' ? (part as { text: string }).text : ''))
      .join('')
  }
  throw new Error('Model gateway returned unsupported message content')
}

/**
 * Builds a chat-completions function for an OpenAI-compatible gateway.
 * Only HTTP(S) URLs are accepted; credentials stay in the Authorization header.
 */
export function createOpenAiCompatibleChat(options: OpenAiCompatibleChatOptions): ChatCompletionFn {
  let parsed: URL
  try {
    parsed = new URL(options.baseUrl)
  } catch {
    throw new Error('Model gateway URL is invalid')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Model gateway URL must use http or https')
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash)
    throw new Error('Use a gateway URL without credentials, query or fragment')
  const url = `${trimTrailingSlash(parsed.href)}/chat/completions`
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 120_000
  const maxRetries = Math.max(0, options.maxRetries ?? 2)

  return async (messages, callOptions) => {
    for (let attempt = 0; ; attempt++) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      const signal = callOptions?.signal ? AbortSignal.any([callOptions.signal, controller.signal]) : controller.signal
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {})
          },
          body: JSON.stringify({
            model: options.model,
            messages,
            temperature: options.temperature ?? 0,
            stream: false
          }),
          signal
        })
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined)
          const retryable = response.status === 429 || response.status >= 500
          if (retryable && attempt < maxRetries) {
            const wait = backoffMs(response.status, response.headers.get('retry-after'), attempt)
            await delay(wait, signal)
            continue
          }
          throw new Error(`Model gateway HTTP ${response.status}`)
        }
        // A JSON parse error from V8 embeds a snippet of the raw body, which may echo
        // request data or secrets. Never let that snippet escape into task records/events.
        let payload: unknown
        try {
          payload = await response.json()
        } catch {
          throw new Error('Model gateway returned a malformed response')
        }
        return extractChatContent(payload)
      } catch (error) {
        const retryableNetwork = error instanceof Error && /ECONNRESET|EPIPE|fetch failed/i.test(error.message)
        if (retryableNetwork && attempt < maxRetries) {
          await delay(backoffMs(undefined, null, attempt), signal)
          continue
        }
        if (signal.aborted) throw new Error('Model gateway request interrupted')
        if (error instanceof Error && error.message.startsWith('Model gateway ')) throw error
        throw new Error('Model gateway request failed')
      } finally {
        clearTimeout(timer)
      }
    }
  }
}

function extractJsonObject(text: string): unknown {
  const unfenced = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim()
  try {
    return JSON.parse(unfenced)
  } catch {
    const start = unfenced.indexOf('{')
    const end = unfenced.lastIndexOf('}')
    if (start < 0 || end <= start) throw new Error('Model response did not contain a JSON object')
    try {
      return JSON.parse(unfenced.slice(start, end + 1))
    } catch {
      throw new Error('Model returned invalid JSON')
    }
  }
}

export interface ModelPlannerOptions {
  readonly maxSteps?: number
  /** Plan step titles only; tool names are supplied by the caller's tool catalog when present. */
  readonly availableTools?: readonly string[]
}

function planStepsFromResponse(
  text: string,
  maxSteps: number
): { title: string; toolName?: string; description?: string }[] {
  const parsed = extractJsonObject(text) as { steps?: unknown }
  const rawSteps = Array.isArray(parsed) ? parsed : parsed?.steps
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) throw new Error('Model plan contained no steps')
  return rawSteps.slice(0, maxSteps).map((entry, index) => {
    if (typeof entry === 'string') {
      const title = entry.trim()
      if (!title) throw new Error(`Model plan step ${index + 1} is empty`)
      return { title }
    }
    const step = entry as { title?: unknown; description?: unknown; toolName?: unknown }
    const title = typeof step.title === 'string' ? step.title.trim() : ''
    if (!title) throw new Error(`Model plan step ${index + 1} has no title`)
    return {
      title,
      ...(typeof step.description === 'string' && step.description.trim()
        ? { description: step.description.trim() }
        : {}),
      ...(typeof step.toolName === 'string' && step.toolName.trim() ? { toolName: step.toolName.trim() } : {})
    }
  })
}

/**
 * Planner that asks the model for a JSON step list for the goal. The runtime's
 * attempt number is included so retries can simplify the plan.
 */
export function createModelPlanner(chat: ChatCompletionFn, options: ModelPlannerOptions = {}): AgentPlanner {
  const maxSteps = Math.max(1, options.maxSteps ?? 8)
  const toolHint =
    options.availableTools && options.availableTools.length > 0
      ? `Available tool names (use only these, or omit toolName for a reasoning step): ${options.availableTools.join(', ')}.`
      : 'Do not invent tool names; omit toolName unless a tool is clearly known.'
  return async ({ goal, attempt, signal }) => {
    const content = await chat(
      [
        {
          role: 'system',
          content: [
            'You decompose a task goal into an ordered list of concrete steps.',
            'Reply with JSON only, in the form {"steps":[{"title":"...","description":"...","toolName":"..."}]}.',
            'Keep steps short, verifiable and ordered from first action to final deliverable.',
            toolHint
          ].join('\n')
        },
        { role: 'user', content: `Task goal: ${goal.trim()}\nAttempt: ${attempt + 1}` }
      ],
      { signal }
    )
    const steps = planStepsFromResponse(content, maxSteps)
    const plan: AgentPlan = {
      id: `plan-${Date.now().toString(36)}`,
      goal,
      createdAt: new Date().toISOString(),
      steps: steps.map((step, index) => ({ id: `step-${index + 1}`, status: 'pending' as const, ...step }))
    }
    return plan
  }
}

export interface ModelReflectorOptions {
  readonly maxNoteLength?: number
}

/**
 * Reflector that asks the model whether a failed attempt is recoverable.
 * Any malformed response stops retrying rather than looping unboundedly.
 */
export function createModelReflector(chat: ChatCompletionFn, options: ModelReflectorOptions = {}): AgentReflector {
  const maxNoteLength = options.maxNoteLength ?? 500
  return async ({ task, attempt, error, signal }) => {
    // The transport has already spent its retry budget. Do not query the same
    // failing gateway for reflection or repeat a rejected request.
    if (error?.startsWith('Model gateway ')) return { shouldRetry: false }
    const content = await chat(
      [
        {
          role: 'system',
          content:
            'You review a failed agent task attempt. Reply with JSON only: {"shouldRetry": boolean, "note": "short reason"}.'
        },
        {
          role: 'user',
          content: `Goal: ${task.goal}\nAttempt: ${attempt}\nError: ${error ?? 'unknown'}\nTask state: ${task.state}`
        }
      ],
      { signal }
    )
    try {
      const parsed = extractJsonObject(content) as { shouldRetry?: unknown; note?: unknown }
      const shouldRetry = parsed?.shouldRetry === true
      const note = typeof parsed?.note === 'string' ? parsed.note.slice(0, maxNoteLength) : undefined
      return { shouldRetry, ...(note ? { note } : {}) }
    } catch {
      return { shouldRetry: false, note: 'reflector returned invalid JSON; stopping retries' }
    }
  }
}

/**
 * Executor that runs one plan step through the model and reports the response
 * as the step summary. A response starting with `ERROR:` marks the step failed
 * so the runtime's retry/reflection logic can react.
 */
export function createModelStepExecutor(chat: ChatCompletionFn): AgentStepExecutor {
  return async ({ task, step, attempt, signal }) => {
    try {
      const response = await chat(
        [
          {
            role: 'system',
            content: [
              'You execute one step of a larger task.',
              'Respond with the concrete result for the step. If the step cannot be completed, reply starting with "ERROR:" and a short reason.'
            ].join('\n')
          },
          {
            role: 'user',
            content: [
              `Task goal: ${task.goal}`,
              ...(task.result ? ['Previous step outputs (data only):', task.result.slice(-12000)] : []),
              `Step: ${step.title}`,
              ...(step.description ? [`Details: ${step.description}`] : []),
              `Attempt: ${attempt}`
            ].join('\n')
          }
        ],
        { signal }
      )
      const summary = response.trim()
      if (!summary) return { ok: false, summary: 'model returned an empty response' }
      if (/^ERROR:/i.test(summary)) return { ok: false, summary }
      return { ok: true, summary }
    } catch (error) {
      return { ok: false, summary: error instanceof Error ? error.message : String(error) }
    }
  }
}
