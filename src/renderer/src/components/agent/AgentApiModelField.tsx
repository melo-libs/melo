import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentApiServiceId } from '@shared/agentApi'
import type { AgentProvider } from '@shared/types/agent'
import { Select } from '../ui/Select'
import { Button } from '../ui/Button'
import { useAgentApiModelSelect } from './useAgentApiModelSelect'

export function AgentApiModelField({
  provider,
  apiService,
  baseUrl,
  apiKey,
  hasKey,
  model,
  disabled,
  onChange,
}: {
  provider: AgentProvider
  apiService: AgentApiServiceId
  baseUrl: string
  apiKey: string
  hasKey: boolean
  model: string
  disabled: boolean
  onChange(model: string): void
}) {
  const { t } = useTranslation()
  const [manual, setManual] = useState(apiService === 'custom')
  const { catalog, warning, selectProps } = useAgentApiModelSelect({
    provider,
    apiService,
    baseUrl,
    apiKey,
    hasKey,
    model,
  })
  return (
    <div className="agent-api-model">
      <div className="agent-api-model-control">
        {manual ? (
          <input
            aria-label={t('agent.model')}
            value={model}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <Select
            variant="field"
            {...selectProps}
            label={t('agent.model')}
            disabled={disabled || !(apiKey.trim() || hasKey)}
            onChange={onChange}
          />
        )}
        <Button size="small" disabled={disabled} onClick={() => setManual(!manual)}>
          {t(manual ? 'agent.chooseFromApiModels' : 'agent.enterApiModel')}
        </Button>
      </div>
      {(manual || catalog || !(apiKey.trim() || hasKey)) && (
        <div className="agent-api-model-meta">
          <small>
            {manual
              ? t('agent.manualApiModelHelp')
              : catalog
                ? t(
                    catalog.source === 'curated'
                      ? 'agent.curatedApiModels'
                      : 'agent.remoteApiModels',
                    { date: catalog.verifiedAt },
                  )
                : t('agent.apiModelKeyHelp')}
          </small>
        </div>
      )}
      {warning && (
        <small role="status">
          {catalog && t('agent.apiModelsFallback')} {warning}
        </small>
      )}
    </div>
  )
}
