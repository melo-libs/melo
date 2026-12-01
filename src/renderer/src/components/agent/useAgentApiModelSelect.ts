import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentApiCatalog, AgentApiServiceId } from '@shared/agentApi'
import type { AgentProvider } from '@shared/types/agent'
import { agentCommand } from '../../store/agent'
import { agentErrorText } from './agentError'

export function useAgentApiModelSelect({
  provider,
  apiService,
  baseUrl,
  apiKey = '',
  hasKey,
  model,
}: {
  provider: AgentProvider
  apiService: AgentApiServiceId
  baseUrl: string
  apiKey?: string
  hasKey: boolean
  model: string
}) {
  const { t } = useTranslation()
  const [catalog, setCatalog] = useState<AgentApiCatalog>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const requests = useRef({ generation: 0, pending: false })
  useEffect(() => {
    const state = requests.current
    state.generation++
    state.pending = false
    setCatalog(undefined)
    setError('')
    setLoading(false)
    return () => {
      state.generation++
    }
  }, [provider, apiService, baseUrl, apiKey, hasKey])
  const load = async (refresh = false) => {
    const state = requests.current
    if (state.pending || (!refresh && catalog)) return
    const request = ++state.generation
    state.pending = true
    setLoading(true)
    setError('')
    try {
      const result = await agentCommand({
        action: 'api-models',
        provider,
        apiService,
        baseUrl,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        refresh,
      })
      if (request !== state.generation) return
      setCatalog(result.apiCatalog)
    } catch (error) {
      if (request === state.generation)
        setError(agentErrorText(error instanceof Error ? error.message : ''))
    } finally {
      if (request === state.generation) {
        state.pending = false
        setLoading(false)
      }
    }
  }
  const warning = error || (catalog?.warning ? agentErrorText(catalog.warning) : '')
  const listed = catalog?.models.some((item) => item.id === model)
  const missingFromCatalog = model && catalog && !listed ? t('agent.modelNotListed', { model }) : ''
  return {
    catalog,
    warning,
    selectProps: {
      value: model,
      displayValue: model || t('agent.chooseApiModel'),
      options: (catalog?.models ?? []).map(({ id }) => ({ value: id, label: id })),
      loading,
      notice: [missingFromCatalog, warning].filter(Boolean).join(' '),
      emptyText: loading ? t('agent.loadingApiModels') : error || t('agent.apiModelsEmpty'),
      onOpenChange: (open: boolean) => {
        if (open) void load()
      },
      action: {
        label: t('agent.refreshApiModels'),
        onSelect: () => void load(true),
        closeOnSelect: false,
      },
    },
  }
}
