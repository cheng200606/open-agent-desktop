import { createHash, randomUUID } from 'node:crypto'

import { application } from '@application'
import { modelService } from '@data/services/ModelService'
import { providerService } from '@data/services/ProviderService'
import { isUniqueModelId, parseUniqueModelId } from '@shared/data/types/model'
import { isNonChatModel } from '@shared/utils/model'
import { isAgentOnlyProvider } from '@shared/utils/provider'

import type { ChatCompletionFn } from './modelPlanner'

function lookup(providerId: string, id: string) {
  const unavailable = new Error('Model gateway unavailable. Check the enabled provider and text model.')
  if (!isUniqueModelId(id)) throw unavailable
  const parsed = parseUniqueModelId(id)
  if (!providerId || parsed.providerId !== providerId || !parsed.modelId) throw unavailable
  try {
    const provider = providerService.getByProviderId(providerId)
    const model = modelService.getByKey(providerId, parsed.modelId)
    if (
      !provider.isEnabled ||
      provider.id !== providerId ||
      !model.isEnabled ||
      model.id !== id ||
      model.providerId !== providerId ||
      isNonChatModel(model) ||
      isAgentOnlyProvider(provider) ||
      [model.inputModalities, model.outputModalities].some((values) => values?.length && !values.includes('text'))
    )
      throw unavailable
    const endpoints = Object.entries(provider.endpointConfigs ?? {})
      .map(([type, config]) => [type, config?.baseUrl])
      .sort()
    const endpointHash = createHash('sha256')
      .update(
        JSON.stringify([
          provider.id,
          provider.defaultChatEndpoint,
          endpoints,
          model.id,
          model.apiModelId,
          model.endpointTypes
        ])
      )
      .digest('hex')
    return { provider, model, endpointHash }
  } catch {
    throw unavailable
  }
}

/** Resolve the current route before each text-only request. Credentials stay with AiService. */
export function configuredTaskModel(providerId: string, model: string) {
  const { endpointHash } = lookup(providerId, model)
  const conversation = { id: 'agent-task:' + randomUUID() }
  const chat: ChatCompletionFn = async (messages, options) => {
    const current = lookup(providerId, model)
    if (current.endpointHash !== endpointHash) throw new Error('Model gateway configuration changed. Start a new task.')
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n')
    const prompt = messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content)
      .join('\n')
    const timeout = AbortSignal.timeout(120000)
    const signal = options?.signal ? AbortSignal.any([timeout, options.signal]) : timeout
    signal.throwIfAborted()
    try {
      const result = await application.get('AiService').generateText({
        uniqueModelId: current.model.id,
        resolvedModel: { provider: current.provider, model: current.model },
        utilityTask: true,
        conversation,
        system,
        prompt,
        disableTools: true,
        requestOptions: { signal, maxRetries: 0 }
      })
      return result.text
    } catch {
      throw new Error(
        signal.aborted ? 'Model gateway request interrupted' : 'Model gateway request failed. Check provider settings.'
      )
    }
  }
  return { chat, endpointHash, model }
}
