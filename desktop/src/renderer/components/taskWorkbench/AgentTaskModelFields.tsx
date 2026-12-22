import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { useModels } from '@renderer/hooks/useModel'
import { useProviders } from '@renderer/hooks/useProvider'
import { getProviderDisplayName } from '@renderer/utils/naming'
import { isNonChatModel } from '@shared/utils/model'
import { isAgentOnlyProvider } from '@shared/utils/provider'

export const emptyModel = { providerId: '', gatewayUrl: '', model: '', apiKey: '' }
export const manualModel = { ...emptyModel, gatewayUrl: 'http://127.0.0.1:8787/v1' }
type Settings = typeof emptyModel

export function modelInput({ providerId, gatewayUrl, model, apiKey }: Settings) {
  if (providerId) return { providerId, model }
  return { gatewayUrl: gatewayUrl.trim(), model: model.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }
}

export function useTaskModels(enabled: boolean) {
  const providers = useProviders({ enabled: true }, { enabled })
  const models = useModels({ enabled: true }, { fetchEnabled: enabled })
  const { i18n } = useTranslation()
  const failed = Boolean(providers.error || models.error)
  const options = useMemo(() => {
    const available = new Map<string, { providerId: string; label: string }>()
    if (!enabled || failed) return available
    const names = new Map(
      providers.providers
        .filter((provider) => provider.isEnabled && !isAgentOnlyProvider(provider))
        .map((provider) => [provider.id, getProviderDisplayName(provider, i18n.language)])
    )
    for (const model of models.models) {
      const name = names.get(model.providerId)
      if (!name || !model.isEnabled || isNonChatModel(model)) continue
      if (model.inputModalities?.length && !model.inputModalities.includes('text')) continue
      if (model.outputModalities?.length && !model.outputModalities.includes('text')) continue
      available.set(model.id, { providerId: model.providerId, label: name + ' · ' + model.name })
    }
    return new Map([...available].sort(([, a], [, b]) => a.label.localeCompare(b.label, i18n.language)))
  }, [enabled, failed, models.models, providers.providers, i18n.language])

  return {
    options,
    failed,
    loading: providers.isLoading || models.isLoading,
    retry: () => {
      void Promise.allSettled([providers.refetch(), models.refetch()])
    },
    valid: (value: Settings) =>
      value.providerId
        ? options.get(value.model)?.providerId === value.providerId
        : Boolean(value.gatewayUrl.trim() && value.model.trim())
  }
}

export function ModelFields({
  value,
  onChange,
  disabled,
  catalog,
  locked = false
}: {
  value: Settings
  onChange: (settings: Settings) => void
  disabled: boolean
  catalog: ReturnType<typeof useTaskModels>
  locked?: boolean
}) {
  const { t } = useTranslation()
  const unavailable = !!value.providerId && !catalog.valid(value)
  return (
    <div data-testid="agent-task-model-fields" className="flex min-w-0 flex-col gap-2 text-xs">
      {(!locked || value.providerId) && (
        <>
          <label className="flex min-w-0 flex-col gap-1 text-muted-foreground">
            {t('button.select_model')}
            <select
              className="w-full min-w-0 truncate rounded-md border border-border bg-background px-2 py-1 text-foreground"
              data-testid="agent-task-configured-model"
              value={value.providerId ? value.model : ''}
              disabled={locked || disabled}
              onChange={(event) => {
                const model = event.target.value
                const selected = catalog.options.get(model)
                onChange(selected ? { ...emptyModel, providerId: selected.providerId, model } : manualModel)
              }}>
              {!locked && <option value="">{t('agent_task.manual')}</option>}
              {unavailable && (
                <option disabled value={value.model}>
                  {value.model}
                </option>
              )}
              {Array.from(catalog.options, ([id, option]) => (
                <option key={id} value={id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {catalog.failed ? (
            <p role="alert" className="text-error">
              {t('apiGateway.connections.models_failed')}{' '}
              <button type="button" onClick={catalog.retry} className="underline">
                {t('common.retry')}
              </button>
            </p>
          ) : catalog.loading ? (
            <span role="status">{t('common.loading')}</span>
          ) : (
            unavailable && (
              <p role="alert" className="break-all text-error">
                {value.model} · {t('agent_task.unavailable')}
              </p>
            )
          )}
        </>
      )}
      {!value.providerId && (
        <>
          {locked && <p>{t('agent_task.reenter')}</p>}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(['gatewayUrl', 'model', 'apiKey'] as const).map((field) => (
              <label key={field} className="flex flex-col gap-1 text-xs text-muted-foreground">
                {field === 'gatewayUrl'
                  ? t('settings.models.base_url')
                  : field === 'model'
                    ? t('common.model')
                    : t('apiGateway.fields.apiKey.label')}
                <input
                  type={field === 'apiKey' ? 'password' : 'text'}
                  autoComplete="off"
                  className="min-w-0 rounded-md border border-border bg-background px-2 py-1 text-foreground"
                  data-testid={'agent-task-' + (field === 'gatewayUrl' ? 'gateway' : field.toLowerCase())}
                  value={value[field]}
                  disabled={disabled || (locked && field === 'model')}
                  onChange={(e) =>
                    onChange({ ...value, [field]: e.target.value, ...(field === 'gatewayUrl' ? { apiKey: '' } : {}) })
                  }
                />
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
