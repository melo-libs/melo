import { useEffect, useId, useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { useTranslation } from 'react-i18next'
import {
  agentApiService,
  savedAgentApiService,
  agentApiPresets,
  canReuseAgentApiKey,
  normalizeAgentApiUrl,
} from '@shared/agentApi'
import { agentCommand } from '../../store/agent'
import { Button } from '../ui/Button'
import { Select } from '../ui/Select'
import { Segmented } from '../settings/controls'
import { Icon } from '../Icon'
import type { AgentAccountState } from '../../store/agent'
import type { AgentSetup, AgentProvider } from '@shared/types/agent'
import { agentErrorText } from './agentError'
import { AgentAccount } from './AgentAccount'
import { AgentApiModelField } from './AgentApiModelField'
import { AgentRuntimeProgress, runtimeWorking, runtimeMegabytes } from './AgentRuntimeProgress'
import { toast } from '../Toaster'
import type { AgentApiServiceId } from '@shared/agentApi'
import { AgentBrandIcon, agentHarnessBrand, agentServiceBrand } from './AgentBrandIcon'

const connectionLabels = {
  'api-unverified': 'agent.apiUnverified',
  'api-error': 'agent.apiConnectionFailed',
  'api-connected': 'agent.apiVerified',
  'api-checking': 'agent.testingConnection',
  'api-configured': 'agent.apiConfigured',
  'api-unconfigured': 'agent.apiUnconfigured',
  'signed-in': 'agent.accountSignedIn',
  'signed-out': 'agent.accountSignedOut',
  checking: 'agent.accountChecking',
  unknown: 'agent.accountChecking',
  unavailable: 'agent.accountUnavailable',
  error: 'agent.accountCheckFailed',
} as const

export type AgentSettingsProps = {
  disabled?: boolean
  accessRequest?: { access?: 'api' }
  accounts: Record<AgentProvider, AgentAccountState>
  onCheckAccount(provider: AgentProvider): void
  onLogin(provider: AgentProvider): Promise<void>
  onProviderChange(provider: AgentProvider): void
  onBusyChange(busy: boolean): void
}

export interface ConnectionDraft {
  apiService?: AgentApiServiceId
  baseUrl?: string
  model?: string
  apiKey?: string
  replacementModel?: string
  replacingKey?: boolean
}

export function AgentConnectionSettings({
  setup,
  draft,
  onDraftChange,
  disabled = false,
  accessRequest,
  accounts,
  onCheckAccount,
  onLogin,
  onProviderChange,
  onBusyChange,
}: AgentSettingsProps & {
  setup: AgentSetup
  draft?: ConnectionDraft
  onDraftChange(draft?: ConnectionDraft): void
}) {
  const { t } = useTranslation()
  const configuration = setup.configuration
  const component = setup.components?.[configuration.provider]
  const downloading = runtimeWorking(component)
  const presets = agentApiPresets(configuration.provider)
  const savedService = savedAgentApiService(
    configuration.provider,
    configuration.baseUrl,
    configuration.apiService,
  )
  const apiService = draft?.apiService ?? savedService
  const replacingKey = draft?.replacingKey ?? false
  const baseUrl =
    draft?.baseUrl ?? normalizeAgentApiUrl(configuration.provider, configuration.baseUrl)
  const preset = agentApiService(configuration.provider, savedService)
  const model =
    draft?.model ??
    (preset.id === 'deepseek' && configuration.model === 'deepseek'
      ? preset.model
      : configuration.model)
  const [viewAccess, setAccess] = useState<'native' | 'api' | undefined>(
    accessRequest?.access ?? (draft ? 'api' : undefined),
  )
  const access = viewAccess ?? configuration.access
  const editDraft = (changes: ConnectionDraft) => onDraftChange({ ...draft, ...changes })
  const replacementModel = draft?.replacementModel
  const replaceModel = replacementModel !== undefined
  const [confirmRemoveKey, setConfirmRemoveKey] = useState(false)
  const [keyHint, setKeyHint] = useState(configuration.apiKeyHint)
  const [keyHintError, setKeyHintError] = useState('')
  const [pending, setPending] = useState<
    'access' | 'save-key' | 'remove-key' | 'test' | 'save' | 'install' | 'login' | null
  >(null)
  const [error, setError] = useState<{
    operation: NonNullable<typeof pending>
    code: string
  } | null>(null)
  const modelSection = useRef<HTMLElement>(null)
  const errorElement = useRef<HTMLDivElement>(null)
  useEffect(() => {
    errorElement.current?.scrollIntoView({ block: 'nearest' })
  }, [error])
  useEffect(() => {
    if (!replaceModel) return
    modelSection.current?.scrollIntoView({ block: 'nearest' })
    modelSection.current
      ?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)')
      ?.focus()
  }, [replaceModel])
  const working = useRef<typeof pending>(null)
  const desiredAccess = useRef(access)
  useEffect(() => {
    if (accessRequest?.access === 'api') {
      setAccess('api')
      desiredAccess.current = 'api'
    }
  }, [accessRequest])
  const busy = pending !== null || disabled
  const editingDisabled = busy && pending !== 'access'
  const nativeReady = accounts[configuration.provider].status === 'signed-in'
  const savedApiReady = !!(
    configuration.hasApiKey &&
    configuration.baseUrl.trim() &&
    configuration.model.trim()
  )
  const hasKey =
    configuration.hasApiKey &&
    canReuseAgentApiKey(configuration.provider, configuration, { baseUrl, apiService })
  const showSavedKey = hasKey && !replacingKey
  const apiKey = showSavedKey ? '' : (draft?.apiKey ?? '')
  useEffect(() => {
    setKeyHintError('')
    setKeyHint(hasKey ? configuration.apiKeyHint : undefined)
    if (!hasKey || configuration.apiKeyHint) return
    let active = true
    void agentCommand({ action: 'api-key-hint', provider: configuration.provider })
      .then((result) => {
        if (active) setKeyHint(result.apiKeyHint)
      })
      .catch((error) => {
        if (active) setKeyHintError(error instanceof Error ? error.message : 'AGENT_REQUEST_FAILED')
      })
    return () => {
      active = false
    }
  }, [hasKey, configuration.apiKeyHint, configuration.provider])
  const matchesSavedApi = hasKey && !apiKey.trim() && model === configuration.model
  const verified = matchesSavedApi && !!configuration.apiVerified
  const apiEdited =
    !!apiKey.trim() ||
    apiService !== savedService ||
    baseUrl !== normalizeAgentApiUrl(configuration.provider, configuration.baseUrl) ||
    model !== configuration.model
  const apiError = error && ['save', 'save-key', 'test'].includes(error.operation) ? error : null
  const keyError = apiError?.code === 'AGENT_API_AUTH_FAILED'
  const testOnly = verified && configuration.access === 'api' && !replacingKey
  const keyErrorId = useId()
  const keyId = useId()
  const keyHelpId = useId()
  const changingKey = hasKey && replacingKey
  const removeKeyId = useId()
  const providerName = configuration.provider === 'claude' ? 'Claude Code' : 'Codex'
  const selectedModel = replacementModel ?? model
  const ready = !!(
    baseUrl.trim() &&
    selectedModel.trim() &&
    (apiKey.trim() || (hasKey && !replacingKey))
  )
  const change = (update: () => void) => {
    update()
    setError(null)
  }
  const run = async (operation: NonNullable<typeof pending>, work: () => Promise<void>) => {
    if (working.current) return
    working.current = operation
    setPending(operation)
    onBusyChange(true)
    setError(null)
    try {
      await work()
      return true
    } catch (error) {
      if (
        (operation === 'save' || operation === 'save-key' || operation === 'test') &&
        hasKey &&
        error instanceof Error &&
        error.message === 'AGENT_API_AUTH_FAILED'
      )
        editDraft({ replacingKey: true })
      if (!(error instanceof Error && error.message === 'AGENT_DOWNLOAD_CANCELLED'))
        setError({
          operation,
          code: error instanceof Error ? error.message : '',
        })
      return false
    } finally {
      working.current = null
      setPending(null)
      onBusyChange(false)
    }
  }
  const chooseAccess = async (value: 'native' | 'api') => {
    let savedAccess = configuration.access
    if (
      (value === desiredAccess.current && (value === savedAccess || working.current)) ||
      (working.current && working.current !== 'access')
    )
      return
    desiredAccess.current = value
    setAccess(value)
    setError(null)
    if (working.current) return
    if ((value === 'native' && !nativeReady) || (value === 'api' && !savedApiReady)) return
    const saved = await run('access', async () => {
      // Runtime teardown can be slow; coalesce clicks without overlapping configuration writes.
      while (desiredAccess.current !== savedAccess) {
        const next = desiredAccess.current
        if ((next === 'native' && !nativeReady) || (next === 'api' && !savedApiReady)) return
        await agentCommand({
          action: 'set-access',
          provider: configuration.provider,
          access: next,
        })
        savedAccess = next
      }
    })
    if (!saved) {
      desiredAccess.current = savedAccess
      setAccess(savedAccess)
    }
  }
  const saveApi = async (keyOnly = false) => {
    if (keyOnly ? !(hasKey && apiKey.trim()) : !ready) return
    let needsRuntime = false
    const saved = await run(keyOnly ? 'save-key' : 'save', async () => {
      const result = await agentCommand({
        action: 'configure',
        provider: configuration.provider,
        access: 'api',
        apiService,
        baseUrl,
        model: keyOnly ? configuration.model : selectedModel,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      })
      const updated = result.setup!
      onDraftChange(keyOnly && model !== updated.configuration.model ? { model } : undefined)
      toast(t(keyOnly ? 'agent.keyUpdated' : 'agent.connectionSaved'))
      needsRuntime = !updated.runtimeAvailable
    })
    if (saved && needsRuntime)
      await run('install', async () => {
        await agentCommand({ action: 'install', provider: configuration.provider })
      })
  }
  const connected =
    verified && configuration.access === 'api' && setup.runtimeAvailable && !busy && !error
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (access !== 'api') return
        if (hasKey && replacingKey) {
          void saveApi(!replaceModel)
          return
        }
        if (testOnly)
          void run('test', async () => {
            await agentCommand({ action: 'test-connection', provider: configuration.provider })
            toast(t('agent.connectionTestPassed'))
          })
        else void saveApi()
      }}
    >
      <div className="agent-settings-fields">
        <fieldset className="agent-tool-choice">
          <legend className="agent-settings-heading">
            <strong>{t('agent.harness')}</strong>
            <span>{t('agent.harnessHelp')}</span>
          </legend>
          <div className="agent-tool-cards">
            {(['claude', 'codex'] as const).map((provider) => {
              const selected = configuration.provider === provider
              const profile = setup.connectionProfiles?.[provider]
              const usesApi = selected ? configuration.access === 'api' : profile?.access === 'api'
              const apiConfigured = selected ? savedApiReady : profile?.apiConfigured
              const apiStatus =
                pending === 'save' || pending === 'save-key' || pending === 'test'
                  ? 'api-checking'
                  : apiError
                    ? 'api-error'
                    : verified || (changingKey && configuration.apiVerified)
                      ? 'api-connected'
                      : apiEdited
                        ? 'api-unverified'
                        : apiConfigured
                          ? 'api-configured'
                          : 'api-unconfigured'
              const status =
                selected && access === 'api'
                  ? apiStatus
                  : !(setup.components
                        ? setup.components[provider].status === 'ready'
                        : setup.runtimeAvailable)
                    ? 'unavailable'
                    : usesApi
                      ? (selected ? configuration.apiVerified : profile?.apiVerified)
                        ? 'api-connected'
                        : apiConfigured
                          ? 'api-configured'
                          : 'api-unconfigured'
                      : accounts[provider].status
              return (
                <div key={provider} className="agent-harness-card" data-inspected={selected}>
                  <Button
                    className="agent-tool-card"
                    disabled={busy || replacingKey}
                    aria-pressed={selected}
                    onClick={() => {
                      if (!selected) onProviderChange(provider)
                    }}
                  >
                    <span className="agent-tool-icon">
                      <AgentBrandIcon brand={agentHarnessBrand(provider)} size={20} />
                    </span>
                    <span className="agent-tool-info">
                      <strong>{provider === 'claude' ? 'Claude Code' : 'Codex'}</strong>
                      <span className="agent-tool-status" data-state={status}>
                        {t(connectionLabels[status])}
                      </span>
                    </span>
                  </Button>
                </div>
              )
            })}
          </div>
          <p>{t('agent.apiHarnessRecommendation')}</p>
        </fieldset>
        <section className="agent-connection-section">
          <h3 className="agent-settings-heading">
            <strong>{t('agent.harnessConnection', { provider: providerName })}</strong>
            <span>{t('agent.harnessConnectionHelp', { provider: providerName })}</span>
          </h3>
          <div className="agent-connection-card">
            <div className="agent-access-mode" aria-busy={pending === 'access'}>
              <span>{t('agent.access')}</span>
              <Segmented
                variant="field"
                value={access}
                disabled={editingDisabled || replacingKey}
                options={[
                  {
                    value: 'native',
                    label: t(
                      configuration.provider === 'claude'
                        ? 'agent.claudeAccount'
                        : 'agent.chatgptAccount',
                    ),
                  },
                  { value: 'api', label: t('agent.apiKey') },
                ]}
                onChange={(value) => void chooseAccess(value)}
              />
            </div>
            {(!setup.runtimeAvailable || error?.operation === 'install') && (
              <div className="agent-runtime">
                {error?.operation === 'install' && (
                  <div className="agent-error" role="alert" ref={errorElement}>
                    {agentErrorText(error.code)}
                  </div>
                )}
                {component &&
                ['downloading', 'preparing', 'paused', 'error'].includes(component.status) ? (
                  <AgentRuntimeProgress component={component} />
                ) : (
                  <p>
                    {t(
                      component?.source === 'local'
                        ? 'agent.componentLocal'
                        : 'agent.componentRequired',
                      { size: runtimeMegabytes(component?.total ?? 0) },
                    )}
                  </p>
                )}
                <Button
                  disabled={!downloading && (busy || setup.installing)}
                  onClick={() =>
                    downloading
                      ? void agentCommand({
                          action: 'cancel-install',
                          provider: configuration.provider,
                        }).catch((error) =>
                          setError({
                            operation: 'install',
                            code: error.message,
                          }),
                        )
                      : void run('install', async () => {
                          await agentCommand({
                            action: 'install',
                            provider: configuration.provider,
                          })
                        })
                  }
                >
                  {t(
                    downloading
                      ? 'common.cancel'
                      : component?.status === 'error' || component?.status === 'paused'
                        ? 'agent.componentRetry'
                        : 'agent.componentConnect',
                  )}
                </Button>
              </div>
            )}
            {access === 'native' ? (
              <AgentAccount
                provider={configuration.provider}
                account={accounts[configuration.provider]}
                usingApi={configuration.access === 'api'}
                onUse={
                  configuration.access === 'api' && nativeReady
                    ? () => void chooseAccess('native')
                    : undefined
                }
                onCheck={() => onCheckAccount(configuration.provider)}
                runtimeAvailable={setup.runtimeAvailable}
                busy={busy}
                onLogin={() =>
                  void run('login', async () => {
                    await onLogin(configuration.provider)
                  })
                }
              />
            ) : (
              <>
                <label>
                  {t('agent.apiProvider')}
                  <Select
                    variant="field"
                    value={apiService}
                    icon={<AgentBrandIcon brand={agentServiceBrand(apiService)} />}
                    label={t('agent.apiProvider')}
                    displayValue={
                      apiService === 'custom'
                        ? t('agent.customProvider')
                        : agentApiService(configuration.provider, apiService).label
                    }
                    description={
                      configuration.provider === 'codex' ? t('agent.apiProtocolHelp') : undefined
                    }
                    disabled={editingDisabled || replacingKey}
                    options={presets.map((item) => ({
                      value: item.id,
                      label: item.id === 'custom' ? t('agent.customProvider') : item.label,
                      icon: <AgentBrandIcon brand={agentServiceBrand(item.id)} />,
                    }))}
                    onChange={(value) =>
                      change(() => {
                        if (value === apiService) return
                        if (value === savedService && configuration.baseUrl) {
                          onDraftChange(undefined)
                          return
                        }
                        const next = presets.find((item) => item.id === value)!
                        onDraftChange({
                          apiService: next.id,
                          baseUrl: next.baseUrl,
                          model: next.model,
                        })
                      })
                    }
                  />
                </label>
                {apiService !== 'custom' && (
                  <small>
                    {t('agent.presetUrlHelp', {
                      service: agentApiService(configuration.provider, apiService).label,
                    })}
                  </small>
                )}
                <div
                  className="agent-key-field"
                  ref={keyError || apiError?.operation === 'save-key' ? errorElement : undefined}
                >
                  <label htmlFor={showSavedKey ? undefined : keyId}>
                    {changingKey ? t('agent.newKey') : t('agent.apiKey')}
                  </label>
                  <div className="agent-key-row">
                    {showSavedKey ? (
                      <div
                        className="agent-saved-key"
                        role="status"
                        aria-label={t('agent.keySaved', { hint: keyHint ?? '••••••••' })}
                      >
                        <span className="agent-key-hint">{keyHint ?? '••••••••'}</span>
                      </div>
                    ) : (
                      <input
                        id={keyId}
                        autoFocus={changingKey}
                        type="password"
                        aria-invalid={keyError || undefined}
                        aria-describedby={
                          [changingKey && keyHelpId, keyError && keyErrorId]
                            .filter(Boolean)
                            .join(' ') || undefined
                        }
                        value={apiKey}
                        disabled={editingDisabled}
                        autoComplete="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        onChange={(event) =>
                          change(() =>
                            editDraft({ apiKey: event.target.value, apiService, baseUrl }),
                          )
                        }
                      />
                    )}
                    {showSavedKey && (
                      <Button
                        className="agent-change-key"
                        size="small"
                        disabled={busy}
                        onClick={() =>
                          change(() => {
                            editDraft({
                              replacingKey: true,
                              replacementModel: undefined,
                              apiKey: '',
                            })
                          })
                        }
                      >
                        {t('agent.replaceKey')}
                      </Button>
                    )}
                    {showSavedKey && (
                      <Popover.Root
                        open={confirmRemoveKey}
                        onOpenChange={(open) => {
                          if (!busy) {
                            setConfirmRemoveKey(open)
                            if (open) setError(null)
                          }
                        }}
                      >
                        <Popover.Trigger asChild>
                          <Button
                            className="agent-remove-key"
                            variant="danger-ghost"
                            size="small"
                            disabled={busy || replacingKey}
                          >
                            {t('agent.removeKeyAction')}
                          </Button>
                        </Popover.Trigger>
                        <Popover.Portal>
                          <Popover.Content
                            className="agent-history-confirm"
                            side="top"
                            align="end"
                            sideOffset={8}
                            collisionPadding={12}
                            aria-labelledby={removeKeyId}
                            aria-describedby={`${removeKeyId}-description`}
                          >
                            <h3 id={removeKeyId}>{t('agent.removeKeyTitle')}</h3>
                            <p id={`${removeKeyId}-description`}>
                              {t('agent.removeKeyHelp', { provider: providerName })}
                            </p>
                            {error?.operation === 'remove-key' && (
                              <p className="agent-error" role="alert">
                                {agentErrorText(error.code)}
                              </p>
                            )}
                            <div className="agent-history-confirm-actions">
                              <Button
                                size="small"
                                disabled={busy || replacingKey}
                                onClick={() => setConfirmRemoveKey(false)}
                              >
                                {t('common.cancel')}
                              </Button>
                              <Button
                                className="agent-confirm-remove-key"
                                variant="danger"
                                size="small"
                                disabled={busy || replacingKey}
                                onClick={() =>
                                  void run('remove-key', async () => {
                                    setAccess('api')
                                    await agentCommand({
                                      action: 'remove-api-key',
                                      provider: configuration.provider,
                                    })
                                    onDraftChange(
                                      model !== configuration.model ? { model } : undefined,
                                    )
                                    setConfirmRemoveKey(false)
                                  })
                                }
                              >
                                {t('agent.removeKey')}
                              </Button>
                            </div>
                          </Popover.Content>
                        </Popover.Portal>
                      </Popover.Root>
                    )}
                  </div>
                  {changingKey && (
                    <>
                      <small id={keyHelpId}>{t('agent.keyReplacementHelp')}</small>
                      <div className="agent-key-editor-actions">
                        {!replaceModel && (
                          <Button
                            className="agent-save-key"
                            type="submit"
                            variant="primary"
                            size="small"
                            disabled={busy || !apiKey.trim()}
                          >
                            {t(
                              pending === 'save-key'
                                ? 'agent.verifyingConnection'
                                : 'agent.saveKey',
                            )}
                          </Button>
                        )}
                        {!replaceModel && (
                          <Button
                            size="small"
                            disabled={busy}
                            onClick={() => editDraft({ replacementModel: model })}
                          >
                            {t('agent.changeModelWithKey')}
                          </Button>
                        )}
                        <Button
                          className="agent-cancel-key"
                          size="small"
                          disabled={busy}
                          onClick={() =>
                            change(() => {
                              const remaining: ConnectionDraft = {}
                              if (apiService !== savedService) remaining.apiService = apiService
                              if (
                                baseUrl !==
                                normalizeAgentApiUrl(configuration.provider, configuration.baseUrl)
                              )
                                remaining.baseUrl = baseUrl
                              if (draft?.model !== undefined && model !== configuration.model)
                                remaining.model = model
                              onDraftChange(Object.keys(remaining).length ? remaining : undefined)
                            })
                          }
                        >
                          {t('common.cancel')}
                        </Button>
                      </div>
                    </>
                  )}
                  {apiError && (keyError || apiError.operation === 'save-key') && (
                    <div className="agent-key-error" role="alert" id={keyErrorId}>
                      {agentErrorText(apiError.code)}
                    </div>
                  )}
                  {showSavedKey && keyHintError && (
                    <small className="agent-error" role="alert">
                      {agentErrorText(keyHintError, t('agent.keyHintUnavailable'))}
                    </small>
                  )}
                  <small className="agent-key-note">
                    <Icon name="lock" size={14} />
                    {t('agent.keyStorage')}
                  </small>
                </div>
                <details
                  className="agent-api-advanced"
                  open={apiService === 'custom' ? true : undefined}
                >
                  <summary>{t('agent.advanced')}</summary>
                  <label>
                    {t('agent.baseUrl')}
                    <input
                      value={baseUrl}
                      readOnly={apiService !== 'custom'}
                      disabled={editingDisabled || replacingKey}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(event) =>
                        change(() => editDraft({ baseUrl: event.target.value, apiKey: undefined }))
                      }
                      placeholder={
                        configuration.provider === 'claude'
                          ? 'https://api.anthropic.com'
                          : 'https://api.openai.com/v1'
                      }
                    />
                  </label>
                  {testOnly && (
                    <div className="agent-test-row">
                      <Button type="submit" size="small" disabled={busy || !ready}>
                        {t(pending === 'test' ? 'agent.testingConnection' : 'agent.testConnection')}
                      </Button>
                      {connected && (
                        <span className="agent-test-success" role="status">
                          <Icon name="tick" size={14} />
                          {t('agent.connectionReady')}
                        </span>
                      )}
                    </div>
                  )}
                </details>
              </>
            )}
          </div>
        </section>
        {access === 'api' && (
          <section className="agent-model-section" ref={modelSection}>
            <h3 className="agent-settings-heading">
              <strong>{t('agent.model')}</strong>
              <span>{t('agent.defaultModelHelp', { provider: providerName })}</span>
            </h3>
            <AgentApiModelField
              key={apiService}
              provider={configuration.provider}
              apiService={apiService}
              baseUrl={baseUrl}
              apiKey={apiKey}
              hasKey={hasKey && !replacingKey}
              model={selectedModel}
              disabled={editingDisabled || (replacingKey && !replaceModel)}
              onChange={(value) =>
                change(() =>
                  replaceModel
                    ? editDraft({ replacementModel: value })
                    : editDraft({ model: value }),
                )
              }
            />
            <div
              ref={
                apiError && !keyError && apiError.operation !== 'save-key'
                  ? errorElement
                  : undefined
              }
            >
              {apiError && !keyError && apiError.operation !== 'save-key' && (
                <div className="agent-error" role="alert">
                  {agentErrorText(apiError.code)}
                </div>
              )}
              {!testOnly && (!replacingKey || replaceModel) && (
                <div className="agent-test-row">
                  <Button type="submit" variant="primary" size="small" disabled={busy || !ready}>
                    {t(
                      pending === 'save'
                        ? 'agent.verifyingConnection'
                        : changingKey
                          ? 'agent.saveKeyAndModel'
                          : 'agent.saveApiConnection',
                    )}
                  </Button>
                </div>
              )}
            </div>
          </section>
        )}
        {error &&
          !['save', 'save-key', 'test', 'install'].includes(error.operation) &&
          !confirmRemoveKey && (
            <div className="agent-error" role="alert" ref={errorElement}>
              {agentErrorText(error.code)}
            </div>
          )}
      </div>
    </form>
  )
}
