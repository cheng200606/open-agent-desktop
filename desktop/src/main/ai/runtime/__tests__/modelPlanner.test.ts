/**
 * Phase 2 Step 2: model-backed Planner/Reflector/Executor via an OpenAI-compatible
 * chat-completions endpoint (local gateway or any provider). The chat function is
 * injectable so tests never touch the network.
 */
import { describe, expect, it } from 'vitest'

import type { AgentTaskRecord } from '@shared/ai/runtime/agentTask'

import { AgentRuntime } from '../agentRuntime'
import {
  createModelPlanner,
  createModelReflector,
  createModelStepExecutor,
  createOpenAiCompatibleChat,
  type ChatCompletionFn,
  type ChatMessage
} from '../modelPlanner'

function scriptedChat(responses: readonly string[]): { chat: ChatCompletionFn; calls: ChatMessage[][] } {
  const calls: ChatMessage[][] = []
  let index = 0
  const chat: ChatCompletionFn = async (messages) => {
    calls.push([...messages])
    const response = responses[Math.min(index, responses.length - 1)]
    index += 1
    if (response === undefined) throw new Error('scripted chat exhausted')
    return response
  }
  return { chat, calls }
}

function runningTask(): AgentTaskRecord {
  const now = '2026-12-21T00:00:00.000Z'
  return {
    id: 'task-model',
    goal: 'Summarize three markdown files',
    state: 'RUNNING',
    attempt: 1,
    maxAttempts: 3,
    createdAt: now,
    updatedAt: now
  }
}

describe('model-backed planner', () => {
  it('builds a plan from fenced JSON and runs all steps through the model executor', async () => {
    const { chat, calls } = scriptedChat([
      '```json\n{"steps":[{"title":"read inputs","description":"read a.md and b.md"},{"title":"write summary","toolName":"write_file"}]}\n```',
      'read a.md: 3 items',
      'summary written'
    ])
    const runtime = new AgentRuntime({
      planner: createModelPlanner(chat),
      executor: createModelStepExecutor(chat)
    })
    const result = await runtime.run('Summarize three markdown files')
    expect(result.succeeded).toBe(true)
    expect(
      result.task.plan?.steps.map((step) => ({ title: step.title, status: step.status, toolName: step.toolName }))
    ).toEqual([
      { title: 'read inputs', status: 'completed', toolName: undefined },
      { title: 'write summary', status: 'completed', toolName: 'write_file' }
    ])
    expect(calls).toHaveLength(3)
    expect(calls[1]?.[1]?.content).toContain('Step: read inputs')
    expect(calls[1]?.[1]?.content).toContain('Details: read a.md and b.md')
  })

  it('keeps the raw JSON answer and accepts a bare array response capped at maxSteps', async () => {
    const { chat } = scriptedChat(['["one", "two", "three"]'])
    const plan = await createModelPlanner(chat, { maxSteps: 2 })({ goal: 'g', attempt: 0 })
    expect(plan.steps.map((step) => step.title)).toEqual(['one', 'two'])
  })

  it('fails the plan when the model returns no JSON or no steps, allowing the runtime to retry', async () => {
    const bad = createModelPlanner(async () => 'not json at all')
    await expect(bad({ goal: 'g', attempt: 0 })).rejects.toThrow(/JSON object/i)
    const empty = createModelPlanner(async () => '{"steps":[]}')
    await expect(empty({ goal: 'g', attempt: 0 })).rejects.toThrow(/no steps/i)
    const blank = createModelPlanner(async () => '{"steps":[{"title":"  "}]}')
    await expect(blank({ goal: 'g', attempt: 0 })).rejects.toThrow(/no title/i)
  })
})

describe('model-backed executor and reflector', () => {
  it('treats an ERROR: response as a failed step and retries using the reflector verdict', async () => {
    const { chat } = scriptedChat([
      '{"steps":[{"title":"do work"}]}',
      'ERROR: tool timeout',
      '{"shouldRetry":true,"note":"transient"}',
      '{"steps":[{"title":"do work"}]}',
      'done on retry'
    ])
    const runtime = new AgentRuntime({
      planner: createModelPlanner(chat),
      executor: createModelStepExecutor(chat),
      reflector: createModelReflector(chat),
      maxAttempts: 2
    })
    const result = await runtime.run('retry please')
    expect(result.succeeded).toBe(true)
    expect(result.task.attempt).toBe(1)
  })

  it('stops retrying when the reflector answers invalid JSON and fails cleanly', async () => {
    const { chat } = scriptedChat([
      '{"steps":[{"title":"do work"}]}',
      'ERROR: unrecoverable',
      'I think you should retry'
    ])
    const runtime = new AgentRuntime({
      planner: createModelPlanner(chat),
      executor: createModelStepExecutor(chat),
      reflector: createModelReflector(chat),
      maxAttempts: 3
    })
    const result = await runtime.run('stop early')
    expect(result.succeeded).toBe(false)
    expect(result.task.state).toBe('FAILED')
    expect(result.task.attempt).toBe(1)
  })

  it('maps an empty model response to a failed step', async () => {
    const executor = createModelStepExecutor(async () => '   ')
    const outcome = await executor({
      task: runningTask(),
      plan: { id: 'p1', goal: 'g', createdAt: '2026-12-21T00:00:00.000Z', steps: [] },
      step: { id: 's1', title: 'do it', status: 'running' },
      attempt: 0
    })
    expect(outcome).toEqual({ ok: false, summary: 'model returned an empty response' })
  })
})

describe('createOpenAiCompatibleChat', () => {
  it('posts chat completions with bearer auth, no streaming and parses content parts', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const fakeFetch: typeof fetch = async (input, init) => {
      seenUrl = String(input)
      seenInit = init
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [
                  { type: 'text', text: 'hello ' },
                  { type: 'text', text: 'world' }
                ]
              }
            }
          ]
        }),
        { status: 200 }
      )
    }
    const chat = createOpenAiCompatibleChat({
      baseUrl: 'http://127.0.0.1:8787/v1/',
      model: 'test-model',
      apiKey: 'test-key',
      fetchImpl: fakeFetch
    })
    const content = await chat([{ role: 'user', content: 'hi' }])
    expect(content).toBe('hello world')
    expect(seenUrl).toBe('http://127.0.0.1:8787/v1/chat/completions')
    const headers = new Headers(seenInit?.headers)
    expect(headers.get('Authorization')).toBe('Bearer test-key')
    expect(JSON.parse(String(seenInit?.body))).toMatchObject({ model: 'test-model', stream: false, temperature: 0 })
  })

  it('rejects invalid URLs, non-http schemes and reports only status codes for failures', async () => {
    expect(() => createOpenAiCompatibleChat({ baseUrl: 'not a url', model: 'm' })).toThrow(/invalid/i)
    expect(() => createOpenAiCompatibleChat({ baseUrl: 'file:///etc/passwd', model: 'm' })).toThrow(/http/i)
    const failingFetch: typeof fetch = async () => new Response('secret body from upstream', { status: 500 })
    const chat = createOpenAiCompatibleChat({
      baseUrl: 'http://127.0.0.1:8787/v1',
      model: 'm',
      fetchImpl: failingFetch,
      maxRetries: 0
    })
    await expect(chat([{ role: 'user', content: 'x' }])).rejects.toThrow('Model gateway HTTP 500')
  })

  it('never leaks a raw response body when the gateway returns malformed JSON', async () => {
    const badFetch: typeof fetch = async () => new Response('secret-echo-body-12345', { status: 200 })
    const chat = createOpenAiCompatibleChat({
      baseUrl: 'http://127.0.0.1:8787/v1',
      model: 'm',
      fetchImpl: badFetch,
      maxRetries: 0
    })
    await expect(chat([{ role: 'user', content: 'x' }])).rejects.toThrow('malformed response')
    await expect(chat([{ role: 'user', content: 'x' }])).rejects.not.toThrow(/secret-echo-body/)
  })

  it('retries a transient 429 using retry-after and succeeds', async () => {
    let attempts = 0
    const flakyFetch: typeof fetch = async () => {
      attempts += 1
      if (attempts === 1) {
        return new Response('rate limited', { status: 429, headers: { 'Retry-After': '0' } })
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
    }
    const chat = createOpenAiCompatibleChat({
      baseUrl: 'http://127.0.0.1:8787/v1',
      model: 'm',
      fetchImpl: flakyFetch,
      maxRetries: 2
    })
    await expect(chat([{ role: 'user', content: 'x' }])).resolves.toBe('ok')
    expect(attempts).toBe(2)
  })
})
