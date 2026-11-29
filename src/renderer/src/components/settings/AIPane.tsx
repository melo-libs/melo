import { useCallback, useEffect, useRef, useState } from 'react'
import { useAtom, useAtomValue, useStore } from 'jotai'
import { useTranslation } from 'react-i18next'
import {
  agentCommand,
  agentConfigurationBusyAtom,
  agentRunningAtom,
  agentSettingsErrorAtom,
  agentSetupAtom,
  agentSettingsProviderAtom,
} from '../../store/agent'
import { settingsTargetAtom } from '../../store/settings'
import { AgentSettings } from '../agent/AgentSettings'
import { useAgentAccounts } from '../agent/useAgentAccounts'
import { agentErrorText } from '../agent/agentError'
import type { AgentProvider } from '@shared/types/agent'
import '../agent/agent.scss'

export function AIPane() {
  const { t } = useTranslation()
  const store = useStore()
  const [target, setTarget] = useAtom(settingsTargetAtom)
  const [accessRequest, setAccessRequest] = useState<{ access?: 'api' }>()
  const [provider, setProvider] = useAtom(agentSettingsProviderAtom)
  const setup = useAtomValue(agentSetupAtom)
  const running = useAtomValue(agentRunningAtom)
  const configuring = useAtomValue(agentConfigurationBusyAtom)
  const syncError = useAtomValue(agentSettingsErrorAtom)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const requests = useRef({ generation: 0 })
  const initialProvider = useRef(target ? null : (provider ?? undefined))
  const { accounts, check, login } = useAgentAccounts(true)
  const load = useCallback(
    async (provider?: AgentProvider, access?: { access?: 'api' }) => {
      const state = requests.current
      const current = ++state.generation
      setLoading(true)
      setError('')
      if (provider) setProvider(provider)
      try {
        const result = await agentCommand({ action: 'setup', provider })
        if (current !== state.generation) return
        const selected = result.setup!.configuration.provider
        setProvider(selected)
        // A newer settings refresh can supersede this response in the shared store.
        if (store.get(agentSetupAtom)?.configuration.provider !== selected)
          await agentCommand({ action: 'setup', provider: selected })
        if (current !== state.generation) return
        setAccessRequest(access)
      } catch (error) {
        if (current === state.generation) {
          setProvider(store.get(agentSetupAtom)?.configuration.provider ?? null)
          setError(error instanceof Error ? error.message : 'Agent request failed')
        }
      } finally {
        if (current === state.generation) setLoading(false)
      }
    },
    [setProvider, store],
  )
  useEffect(() => {
    const state = requests.current
    if (initialProvider.current !== null) void load(initialProvider.current)
    return () => {
      state.generation++
    }
  }, [load])
  useEffect(() => {
    if (!target || busy || configuring) return
    setTarget(null)
    void load(target.provider ?? provider ?? undefined, target)
  }, [target, busy, configuring, provider, load, setTarget])
  const switching =
    loading || (!error && !syncError && !!provider && setup?.configuration.provider !== provider)
  return (
    <div className="pane prefs-ai" aria-busy={switching}>
      {(error || syncError) && (
        <p className="agent-error" role="alert">
          {agentErrorText(error || syncError)}
        </p>
      )}
      {!setup ? (
        !error && <p role="status">{t('agent.preparingConnection')}</p>
      ) : (
        <>
          {running && (
            <p className="agent-settings-notice" role="status">
              {t('prefs.aiTaskRunning')}
            </p>
          )}
          <div
            ref={(element) => {
              if (element) element.inert = switching
            }}
          >
            <AgentSettings
              accessRequest={switching ? undefined : accessRequest}
              accounts={accounts}
              onCheckAccount={(provider) => void check(provider)}
              onLogin={login}
              onProviderChange={(provider) => void load(provider)}
              disabled={busy || configuring || running}
              onBusyChange={setBusy}
            />
          </div>
        </>
      )}
    </div>
  )
}
