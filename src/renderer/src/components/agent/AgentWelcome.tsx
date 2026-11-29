import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentProvider, AgentSetup } from '@shared/types/agent'
import type { AgentAccountState } from '../../store/agent'
import { Button } from '../ui/Button'
import { MeloLogo } from '../MeloLogo'
import { AgentRuntimeProgress, AgentRuntimeStatus, runtimeMegabytes } from './AgentRuntimeProgress'
import { agentErrorText } from './agentError'
import { AgentBrandIcon, agentHarnessBrand } from './AgentBrandIcon'

export function AgentWelcome({
  setup,
  checking = false,
  accounts,
  busy,
  onProvider,
  onSettings,
}: {
  setup: AgentSetup | null
  checking?: boolean
  accounts: Record<AgentProvider, AgentAccountState>
  busy: boolean
  onProvider(provider: AgentProvider): Promise<boolean>
  onSettings(provider: AgentProvider, access?: 'api'): void
}) {
  const { t } = useTranslation()
  const [slowCheck, setSlowCheck] = useState(false)
  useEffect(() => {
    setSlowCheck(false)
    if (!checking) return
    const timer = setTimeout(() => setSlowCheck(true), 1000)
    return () => clearTimeout(timer)
  }, [checking])
  const [pending, setPending] = useState<AgentProvider | null>(null)
  const [error, setError] = useState('')
  const working = useRef(false)
  const connect = async (provider: AgentProvider) => {
    if (working.current || !setup) return
    working.current = true
    setPending(provider)
    setError('')
    try {
      const available = setup.components
        ? setup.components[provider].status === 'ready'
        : setup.runtimeAvailable
      const profile = setup.connectionProfiles?.[provider]
      if (
        available &&
        (profile?.access === 'api'
          ? profile.apiConfigured
          : accounts[provider].status === 'signed-in')
      )
        await onProvider(provider)
      else onSettings(provider, profile?.access === 'api' ? 'api' : undefined)
    } catch (error) {
      const code = error instanceof Error ? error.message : ''
      setError(agentErrorText(code))
    } finally {
      working.current = false
      setPending(null)
    }
  }
  if (checking)
    return (
      <section className="agent-welcome" role="status" aria-label={t('agent.preparingConnection')}>
        <span className="agent-welcome-logo" aria-hidden="true">
          <MeloLogo size={44} />
        </span>
        <p
          className="agent-welcome-description"
          aria-hidden={!slowCheck}
          style={{ visibility: slowCheck ? 'visible' : 'hidden' }}
        >
          {t('agent.preparingConnection')}
        </p>
      </section>
    )
  return (
    <section className="agent-welcome" aria-labelledby="agent-welcome-title">
      <span className="agent-welcome-logo">
        <MeloLogo size={44} />
      </span>
      <h2 id="agent-welcome-title">{t('agent.welcomeConnectTitle')}</h2>
      <p className="agent-welcome-description">{t('agent.welcomeConnectDescription')}</p>
      <div className="agent-connect-options">
        {(['claude', 'codex'] as const).map((provider) => {
          const account = accounts[provider]
          const profile = setup?.connectionProfiles?.[provider]
          const apiReady = profile?.access === 'api' && profile.apiConfigured
          const checking = !setup || account.status === 'checking' || account.status === 'unknown'
          const component = setup?.components?.[provider]
          const available = component ? component.status === 'ready' : setup?.runtimeAvailable
          const connected =
            apiReady || (profile?.access !== 'api' && account.status === 'signed-in')
          const showProgress =
            component && ['downloading', 'preparing', 'error', 'paused'].includes(component.status)
          const status = showProgress
            ? 'checking'
            : !setup
              ? 'checking'
              : !available
                ? 'unavailable'
                : apiReady
                  ? 'api-configured'
                  : account.status
          return (
            <div className="agent-connect-option" key={provider}>
              <span className="agent-tool-icon">
                <AgentBrandIcon brand={agentHarnessBrand(provider)} size={20} />
              </span>
              <div className="agent-tool-info">
                <strong>{provider === 'claude' ? 'Claude Code' : 'Codex'}</strong>
                <span className="agent-tool-status" data-state={status} role="status">
                  <span />
                  {showProgress ? (
                    <AgentRuntimeStatus component={component} />
                  ) : (
                    t(
                      !setup
                        ? 'agent.accountChecking'
                        : !available
                          ? component?.source === 'local'
                            ? 'agent.componentLocal'
                            : 'agent.componentRequired'
                          : apiReady
                            ? 'agent.apiConfigured'
                            : connected
                              ? 'agent.accountSignedIn'
                              : checking
                                ? 'agent.accountChecking'
                                : account.status === 'error'
                                  ? 'agent.accountCheckFailed'
                                  : component?.source === 'local'
                                    ? 'agent.componentLocal'
                                    : 'agent.accountSignedOut',
                      { size: runtimeMegabytes(component?.total ?? 0) },
                    )
                  )}
                </span>
              </div>
              <Button
                size="small"
                variant={connected || provider === 'claude' ? 'primary' : 'secondary'}
                disabled={
                  busy || pending !== null || !setup || (!!available && checking && !apiReady)
                }
                onClick={() => void connect(provider)}
              >
                {t(
                  pending === provider
                    ? 'agent.welcomeConnecting'
                    : !setup || (available && checking && !apiReady)
                      ? 'agent.accountChecking'
                      : available && connected
                        ? 'agent.welcomeUseConnection'
                        : 'agent.setupConnection',
                )}
              </Button>
              {component &&
                ['downloading', 'preparing', 'error', 'paused'].includes(component.status) && (
                  <AgentRuntimeProgress component={component} showLabel={false} />
                )}
            </div>
          )
        })}
      </div>
      {setup?.installing && <p className="agent-welcome-help">{t('agent.componentBackground')}</p>}
      {error && (
        <p className="agent-welcome-error" role="alert">
          {error}
        </p>
      )}
      <button
        className="agent-quiet agent-welcome-api"
        onClick={() => onSettings(setup!.configuration.provider, 'api')}
        disabled={!setup || busy || pending !== null}
      >
        {t('agent.welcomeApi')}
      </button>
    </section>
  )
}
