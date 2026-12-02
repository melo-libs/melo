import { useTranslation } from 'react-i18next'
import { savedAgentApiService } from '@shared/agentApi'
import { useAgentApiModelSelect } from './useAgentApiModelSelect'
import type { ReactNode } from 'react'
import { AgentPicker, type AgentPickerHarness } from './AgentPicker'
import type { AgentModelControl, AgentSetup } from '@shared/types/agent'
import type { AgentModelLoadState } from '../../store/agent'
import { agentErrorText } from './agentError'

interface PickerFrame {
  icon: ReactNode
  harness: AgentPickerHarness
  disabled: boolean
}

function ApiChatModelMenu({
  configuration,
  frame,
  onChange,
}: {
  configuration: AgentSetup['configuration']
  frame: PickerFrame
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
    <AgentPicker
      {...frame}
      model={{
        ...selectProps,
        label: t('agent.model'),
        disabled: !hasApiKey,
        description: t('agent.apiModelHelp'),
        descriptionLabel: t('agent.modelHelpLabel'),
        onChange,
      }}
    />
  )
}

export function AgentModelMenu({
  setup,
  disabled,
  icon,
  harness,
  modelLoad,
  onLoad,
  onChange,
}: {
  setup: AgentSetup | null
  disabled: boolean
  icon: ReactNode
  harness: AgentPickerHarness
  modelLoad: AgentModelLoadState
  onLoad(): void
  onChange(category: AgentModelControl['category'], value: string): void
}) {
  const { t } = useTranslation()
  const configuration = setup?.configuration
  const frame = { icon, harness, disabled }
  if (configuration?.access === 'api')
    return (
      <ApiChatModelMenu
        configuration={configuration}
        frame={frame}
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
  const retry = failed
    ? { label: t('agent.retryModels'), onSelect: onLoad, closeOnSelect: false }
    : undefined
  const emptyText = failed ? agentErrorText(modelLoad.message) : t('agent.loadingModelOptions')
  return (
    <AgentPicker
      {...frame}
      model={{
        label: t('agent.model'),
        value: model,
        displayValue: unknown ? undefined : modelLabel,
        options: failed ? [] : (modelControl?.options ?? []),
        loading,
        placeholder: t('agent.model'),
        emptyText,
        onOpenChange: loadOnOpen,
        onChange: (value) => {
          if (modelControl) onChange('model', value)
        },
        disabled: !setup,
        description: unknown ? undefined : t('agent.nativeModelHelp'),
        descriptionLabel: t('agent.modelHelpLabel'),
        action: retry,
      }}
      effort={
        effort || effortValue !== undefined || unknown
          ? {
              label: t('agent.reasoningEffort'),
              value: effortValue ?? '',
              displayValue: effortLabel,
              options: failed ? [] : (effort?.options ?? []),
              loading,
              disabled: !setup || (effortValue === undefined && !effort),
              onChange: (value) => onChange('thought_level', value),
            }
          : undefined
      }
    />
  )
}
