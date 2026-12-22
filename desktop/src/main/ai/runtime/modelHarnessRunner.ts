/**
 * Real-model Harness evaluation runner (OA-015 follow-up).
 *
 * Uses the real `AgentRuntime` + `createModelPlanner`/`createModelStepExecutor`
 * against an OpenAI-compatible gateway (default: the WorkBuddy gateway that the
 * user authorized for synthetic tests) and scores baseline vs Harness candidate
 * with the shared `AgentEvaluator`.
 *
 * The Harness candidate changes the actual system prompt that the model sees
 * (tasks get a "retry on transient failure" instruction) and the runtime retry
 * budget. Only synthetic prompts are sent; the caller must gate this behind an
 * explicit environment flag and supply the gateway URL/model.
 */
import { AgentEvaluator, type AgentEvaluationReport, type EvaluationTaskCase } from '@shared/ai/runtime/agentEvaluator'
import type { EvaluationRunInput, EvaluationRunner, HarnessCandidate } from '@shared/ai/runtime/selfImprovement'

import type { AgentStepExecutor } from './agentRuntime'
import { AgentRuntime } from './agentRuntime'
import {
  createModelPlanner,
  createModelReflector,
  createModelStepExecutor,
  createOpenAiCompatibleChat,
  type ChatCompletionFn,
  type ChatMessage
} from './modelPlanner'

export interface ModelHarnessRunnerOptions {
  readonly gatewayUrl: string
  readonly model: string
  readonly apiKey?: string
  readonly suite: readonly EvaluationTaskCase[]
  readonly now?: () => string
  /** Timeout budget per evaluation case; default 120s. */
  readonly caseTimeoutMs?: number
  /** Optional custom chat factory (tests inject a fake transport). */
  readonly createChat?: (options: { baseUrl: string; model: string; apiKey?: string }) => ChatCompletionFn
}

function systemPromptFor(candidate: HarnessCandidate): string {
  const retry = /bounded|retry|backoff/i.test(candidate.state.retryPolicy)
  return [
    candidate.state.systemPrompt,
    retry
      ? 'If a step fails due to a transient error, retry it with a simpler approach before giving up.'
      : 'Do not retry failed steps; stop and report the failure.'
  ]
    .filter(Boolean)
    .join('\n')
}

function maxAttemptsFor(candidate: HarnessCandidate): number {
  return /bounded|retry|backoff/i.test(candidate.state.retryPolicy) ? 2 : 1
}

function withSystemPrompt(chat: ChatCompletionFn, systemPrompt: string): ChatCompletionFn {
  return (messages: readonly ChatMessage[], options) => {
    // Prepend the harness system prompt to any existing system instruction rather
    // than replacing planner/executor instructions.
    return chat([{ role: 'system', content: systemPrompt }, ...messages], options)
  }
}

/**
 * Creates a runner that executes the evaluation suite with real model calls.
 * Each case produces a fresh AgentRuntime plan + step execution through the
 * gateway; retry-policy candidates get a larger retry budget and retry-prompt.
 */
export function createModelHarnessRunner(options: ModelHarnessRunnerOptions): EvaluationRunner<HarnessCandidate> {
  const createChat =
    options.createChat ??
    ((input) => createOpenAiCompatibleChat({ baseUrl: input.baseUrl, model: input.model, apiKey: input.apiKey }))

  return {
    async run(input: EvaluationRunInput<HarnessCandidate>): Promise<AgentEvaluationReport> {
      const candidate = input.variant
      const systemPrompt = systemPromptFor(candidate)
      const chat = withSystemPrompt(
        createChat({ baseUrl: options.gatewayUrl, model: options.model, apiKey: options.apiKey }),
        systemPrompt
      )
      const evaluator = new AgentEvaluator({
        suite: options.suite,
        label: input.label,
        ...(options.now ? { now: options.now } : {}),
        runCase: async (testCase) => {
          const startedAt = Date.now()
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), options.caseTimeoutMs ?? 120_000)
          try {
            const executor: AgentStepExecutor = createModelStepExecutor(chat)
            const runtime = new AgentRuntime({
              planner: createModelPlanner(chat, { maxSteps: Math.max(1, testCase.expectedSteps) }),
              executor,
              reflector: createModelReflector(chat),
              maxAttempts: maxAttemptsFor(candidate),
              signal: controller.signal
            })
            const result = await runtime.run(testCase.goal)
            const completedSteps = result.task.plan?.steps.filter((step) => step.status === 'completed').length ?? 0
            return {
              id: testCase.id,
              success: result.succeeded,
              attempts: result.attempts,
              completedSteps,
              latencyMs: Date.now() - startedAt,
              ...(result.task.lastError ? { error: result.task.lastError } : {})
            }
          } finally {
            clearTimeout(timer)
          }
        }
      })
      return evaluator.evaluate()
    }
  }
}

/** A tiny, synthetic, low-call suite for real-model Harness acceptance. */
export const MODEL_HARNESS_SMALL_SUITE: readonly EvaluationTaskCase[] = [
  {
    id: 'model-single-step',
    goal: 'Reply with exactly the word READY.',
    expectedSteps: 1,
    simulate: 'success'
  },
  {
    id: 'model-two-step',
    goal: 'Give one short sentence describing a Markdown todo list, then confirm it.',
    expectedSteps: 2,
    simulate: 'success'
  }
]
