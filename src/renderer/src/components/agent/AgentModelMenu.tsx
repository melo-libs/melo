import { useTranslation } from 'react-i18next'
import { savedAgentApiService } from '@shared/agentApi'
import { useAgentApiModelSelect } from './useAgentApiModelSelect'
import { Select } from '../ui/Select'
import type { AgentModelControl, AgentSetup } from '@shared/types/agent'
import type { AgentModelLoadState } from '../../store/agent'
import { agentErrorText } from './agentError'

function ApiChatModelMenu({
  configuration,
  disabled,
  onChange,
}: {
  configuration: AgentSetup['configuration']
  disabled: boolean
  onChange(value: string): void
}) {
  const { t } = useTranslation()
  const { provider, baseUrl, apiService, model, hasApiKey } = configuration
  const { selectProps } = useAgentApiModelSelect({
    provider,
    baseUrl,
    apiService: savedAgentApiService(provider, baseUrl, apiService),
    model,
    hasKey: hasApiKey,
  })
  return (
    <Select
      {...selectProps}
      className="agent-picker agent-model"
      contentClassName="agent-picker-menu"
      side="top"
      align="start"
      label={t('agent.model')}
      disabled={disabled || !hasApiKey}
      description={t('agent.apiModelHelp')}
      descriptionLabel={t('agent.modelHelpLabel')}
      onChange={onChange}
    />
  )
}

export function AgentModelMenu({
  setup,
  disabled,
  modelLoad,
  onLoad,
  onChange,
}: {
  setup: AgentSetup | null
  disabled: boolean
  modelLoad: AgentModelLoadState
  onLoad(): void
  onChange(category: AgentModelControl['category'], value: string): void
}) {
  const { t } = useTranslation()
  const configuration = setup?.configuration
  if (configuration?.access === 'api')
    return (
      <ApiChatModelMenu
        configuration={configuration}
        disabled={disabled}
        onChange={(value) => onChange('model', value)}
      />
    )
  const preferences = configuration?.native
  const unknown = !setup || (!preferences && setup.nativeControls === undefined)
  const failed = modelLoad.status === 'error'
  const loading = !setup || modelLoad.status === 'loading' || (unknown && !failed)
  const modelControl = setup?.nativeControls?.find((option) => option.category === 'model')
  const effort = setup?.nativeControls?.find((option) => option.category === 'thought_level')
  const model = preferences?.model ?? modelControl?.value ?? t('agent.automaticModel')
  const modelLabel =
    preferences?.modelLabel ??
    modelControl?.options.find((option) => option.value === model)?.label ??
    model
  const effortValue = preferences?.effort ?? effort?.value
  const effortLabel =
    preferences?.effortLabel ??
    effort?.options.find((option) => option.value === effortValue)?.label ??
    effortValue
  const loadOnOpen = (open: boolean) => {
    if (open && setup && modelLoad.status === 'idle') onLoad()
  }
  return (
    <>
      <Select
        className="agent-picker agent-model"
        contentClassName="agent-picker-menu"
        side="top"
        align="start"
        label={t('agent.model')}
        value={model}
        displayValue={unknown ? undefined : modelLabel}
        options={failed ? [] : (modelControl?.options ?? [])}
        loading={loading}
        placeholder={t('agent.model')}
        emptyText={failed ? agentErrorText(modelLoad.message) : t('agent.loadingModelOptions')}
        onOpenChange={loadOnOpen}
        onChange={(value) => {
          if (modelControl) onChange('model', value)
        }}
        disabled={!setup || disabled}
        description={unknown ? undefined : t('agent.nativeModelHelp')}
        descriptionLabel={t('agent.modelHelpLabel')}
        action={
          failed
            ? { label: t('agent.retryModels'), onSelect: onLoad, closeOnSelect: false }
            : undefined
        }
      />
      {(effort || effortValue !== undefined || unknown) && (
        <Select
          className="agent-picker agent-effort"
          contentClassName="agent-picker-menu"
          side="top"
          align="start"
          label={t('agent.reasoningEffort')}
          value={effortValue ?? ''}
          displayValue={effortLabel}
          options={failed ? [] : (effort?.options ?? [])}
          placeholder={t('agent.reasoningEffort')}
          loading={loading}
          emptyText={failed ? agentErrorText(modelLoad.message) : t('agent.loadingModelOptions')}
          onOpenChange={loadOnOpen}
          action={
            failed
              ? { label: t('agent.retryModels'), onSelect: onLoad, closeOnSelect: false }
              : undefined
          }
          disabled={disabled || !setup || (effortValue === undefined && !effort)}
          onChange={(value) => onChange('thought_level', value)}
        />
      )}
    </>
  )
}
