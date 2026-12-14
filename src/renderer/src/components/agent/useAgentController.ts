import { useEffect, useRef, useState } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import type {
  AgentCommand,
  AgentContext,
  AgentConversation,
  AgentModelControl,
  AgentProvider,
  AgentSetup,
} from '@shared/types/agent'
import {
  agentCommand,
  agentAccountsAtom,
  agentHistoryAtom,
  agentSetupAtom,
  agentNativeCatalogsAtom,
  agentViewAtom,
  agentIntakeAtom,
  agentWindowAtom,
  agentQueuedAtom,
  agentConfigurationBusyAtom,
  agentSettingsErrorAtom,
  type AgentModelLoadState,
  type AgentQueuedMessage,
} from '../../store/agent'
import { workspacePathAtom } from '../../store/workspace'
import { activeTabIdAtom } from '../../store/editor'
import { appStore } from '../../store/appStore'
import { apiModelConnection, conversationConfiguration } from '@shared/agentApi'
import { agentErrorText } from './agentError'

const preparationKey = (conversation: AgentConversation, { configuration }: AgentSetup) => {
  const c = conversationConfiguration(configuration, conversation)
  return JSON.stringify([
    conversation.id,
    c.provider,
    c.access,
    c.baseUrl,
    c.model,
    c.hasApiKey,
    c.native?.model,
    c.native?.effort,
  ])
}

/** Conversation commands and loading state; geometry and scroll stay with the view. */
export function useAgentController() {
  const [state, setWindow] = useAtom(agentWindowAtom),
    [view, setView] = useAtom(agentViewAtom),
    [queuedMessages, setQueuedMessages] = useAtom(agentQueuedAtom)
  const history = useAtomValue(agentHistoryAtom),
    intake = useAtomValue(agentIntakeAtom),
    setup = useAtomValue(agentSetupAtom),
    catalogs = useAtomValue(agentNativeCatalogsAtom),
    accounts = useAtomValue(agentAccountsAtom),
    root = useAtomValue(workspacePathAtom)
  const [commandBusy, setCommandBusy] = useState(false),
    [receivingFiles, setReceivingFiles] = useState(false),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [modelRequests, setModelRequests] = useState<
      Partial<Record<AgentProvider, AgentModelLoadState>>
    >({})
  const pendingCommands = useRef(0)
  const pendingFiles = useRef(0)
  const pendingModels = useRef(new Set<AgentProvider>())
  const prepared = useRef('')
  const preparing = useRef('')
  const [preparation, setPreparation] = useState<AgentModelLoadState>({ status: 'idle' })
  const [providerSwitch, setProviderSwitch] = useState<{
    provider: AgentProvider
    target: AgentProvider
    setup: AgentSetup | null
    connected: boolean
    pending: boolean
  } | null>(null)
  const previousRoot = useRef(root)
  const configuring = useAtomValue(agentConfigurationBusyAtom)
  const settingsError = useAtomValue(agentSettingsErrorAtom)
  const running = !!view && !['idle', 'error'].includes(view.status)
  const queued = view ? queuedMessages[view.conversation.id] : undefined
  const setQueued = (conversationId: string, message: AgentQueuedMessage | null) =>
    setQueuedMessages((current) => {
      const next = { ...current }
      if (message) next[conversationId] = message
      else delete next[conversationId]
      return next
    })
  const selectedProvider = view?.conversation.provider ?? setup?.configuration.provider ?? 'claude'
  const modelLoad: AgentModelLoadState =
    modelRequests[selectedProvider] ??
    (setup?.configuration.access === 'native' && !setup.configuration.native
      ? preparation
      : { status: 'idle' })
  const submittedFiles = new Set(
    running
      ? view?.messages
          .filter((message) => message.role === 'user')
          .at(-1)
          ?.context?.attachments?.map((file) => file.id)
      : [],
  )
  const attachments =
    intake?.workspaceRoot === root
      ? intake.attachments.filter((file) => !submittedFiles.has(file.id))
      : []
  const accountStatus = accounts[selectedProvider].status
  const connected =
    !!setup?.runtimeAvailable &&
    setup.configuration.provider === selectedProvider &&
    (setup.configuration.access === 'api'
      ? !!(
          setup.configuration.hasApiKey &&
          setup.configuration.baseUrl &&
          setup.configuration.model
        )
      : accountStatus === 'signed-in')
  const switchingProvider =
    !!providerSwitch &&
    (providerSwitch.pending ||
      (!!setup?.runtimeAvailable &&
        setup.configuration.provider === providerSwitch.target &&
        setup.configuration.access === 'native' &&
        (accountStatus === 'unknown' || accountStatus === 'checking')))
  useEffect(() => {
    if (providerSwitch && !switchingProvider) setProviderSwitch(null)
  }, [providerSwitch, switchingProvider])
  const connectionChecking =
    !switchingProvider &&
    (((!setup ||
      !view ||
      view.conversation.workspaceRoot !== root ||
      setup.configuration.provider !== selectedProvider) &&
      !error) ||
      (!!setup?.runtimeAvailable &&
        setup.configuration.access === 'native' &&
        (accountStatus === 'unknown' || accountStatus === 'checking')))
  const ready =
    !switchingProvider &&
    !connectionChecking &&
    connected &&
    !!root &&
    !!view &&
    !commandBusy &&
    !loading &&
    (setup?.configuration.access === 'api' || !!setup?.configuration.native)
  const canSend =
    ready &&
    !receivingFiles &&
    (!running || view?.status === 'awaiting-permission') &&
    (!!state.draft.trim() || attachments.length > 0)
  // Attachments are bound to the turn that consumes them, so only plain text can wait in line.
  const canQueue =
    ready &&
    running &&
    view?.status !== 'awaiting-permission' &&
    !queued &&
    !receivingFiles &&
    !attachments.length &&
    !!state.draft.trim()
  const perform = async (work: () => Promise<unknown>): Promise<boolean> => {
    pendingCommands.current += 1
    setCommandBusy(true)
    setError('')
    try {
      await work()
      return true
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Agent request failed')
      return false
    } finally {
      pendingCommands.current -= 1
      setCommandBusy(pendingCommands.current > 0)
    }
  }
  useEffect(() => {
    if (previousRoot.current === root) return
    previousRoot.current = root
    setProviderSwitch(null)
    setView(null)
    setWindow((state) => ({ ...state, context: {}, ...(!root ? { open: false } : {}) }))
  }, [root, setView, setWindow])
  useEffect(() => {
    if (!state.open || !root) return
    let live = true
    setLoading(true)
    setError('')
    void (async () => {
      const response = await agentCommand({ action: 'current', workspaceRoot: root })
      if (!live || appStore.get(workspacePathAtom) !== root) return
      await agentCommand({
        action: 'setup',
        provider: response.view!.conversation.provider,
      })
      if (!appStore.get(agentHistoryAtom)) await agentCommand({ action: 'history' })
    })()
      .catch((error) => {
        if (live) setError(error.message)
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [state.open, root])
  useEffect(() => {
    if (!state.open) {
      prepared.current = ''
      return
    }
    if (
      loading ||
      configuring ||
      !setup?.runtimeAvailable ||
      !view ||
      running ||
      view.conversation.workspaceRoot !== root ||
      setup.configuration.provider !== selectedProvider ||
      !connected
    )
      return
    const key = preparationKey(view.conversation, setup)
    if (prepared.current === key || preparing.current === key) return
    prepared.current = key
    preparing.current = key
    setPreparation({ status: 'loading' })
    void agentCommand({ action: 'prepare', conversationId: view.conversation.id })
      .then((response) => {
        if (preparing.current !== key) return
        if (response.setup) prepared.current = preparationKey(view.conversation, response.setup)
        setPreparation({ status: 'idle' })
      })
      .catch((error: Error) => {
        if (preparing.current === key) setPreparation({ status: 'error', message: error.message })
      })
      .finally(() => {
        if (preparing.current === key) preparing.current = ''
      })
  }, [
    state.open,
    loading,
    configuring,
    connected,
    setup,
    view,
    root,
    running,
    selectedProvider,
    accountStatus,
  ])
  const wasRunning = useRef(false)
  useEffect(() => {
    if (wasRunning.current && !running) {
      if (!appStore.get(agentHistoryAtom)?.hasNewer)
        void agentCommand({ action: 'history' }).catch((error) => setError(error.message))
      if (root)
        void agentCommand({ action: 'draft-attachments', workspaceRoot: root }).catch((error) =>
          setError(error.message),
        )
    }
    wasRunning.current = running
  }, [running, root])
  // A queued line was typed as text only; whatever sits in the intake belongs to the
  // turn that just ended or to the next one the user composes, never to this line.
  const send = (text: string, context: AgentContext, { withAttachments = true } = {}) => {
    if (
      !ready ||
      !root ||
      receivingFiles ||
      !view ||
      !text ||
      (running && view.status !== 'awaiting-permission')
    )
      return false
    const activeFile = appStore.get(activeTabIdAtom)
    const submittedContext: AgentContext = {
      ...context,
      ...(withAttachments && attachments.length ? { attachments } : {}),
      activeFilePath: activeFile?.startsWith(root + '/') ? activeFile.slice(root.length + 1) : null,
    }
    void perform(async () => {
      if (running) await agentCommand({ action: 'cancel', conversationId: view.conversation.id })
      if (history?.hasNewer) await agentCommand({ action: 'history' })
      await agentCommand({
        action: 'send',
        conversationId: view.conversation.id,
        text,
        context: submittedContext,
      })
      setWindow((current) => ({
        ...current,
        draft: current.draft.trim() === text ? '' : current.draft,
        context: current.context === context ? {} : current.context,
      }))
    })
    return true
  }
  const queue = (text: string, context: AgentContext) => {
    if (!canQueue || !view || !text) return false
    setQueued(view.conversation.id, { text, context, held: false })
    setWindow((current) => ({
      ...current,
      draft: current.draft.trim() === text ? '' : current.draft,
      context: current.context === context ? {} : current.context,
    }))
    return true
  }
  useEffect(() => {
    if (running || !queued || queued.held || !ready || !view) return
    // The turn it was waiting on failed: hold it until the user decides, even after a
    // later turn succeeds and clears the error.
    if (view.error) setQueued(view.conversation.id, { ...queued, held: true })
    else if (send(queued.text, queued.context, { withAttachments: false }))
      setQueued(view.conversation.id, null)
  })
  const sendQueued = () => {
    if (!queued || !view) return
    if (send(queued.text, queued.context, { withAttachments: false }))
      setQueued(view.conversation.id, null)
  }
  const editQueued = () => {
    if (!queued || !view) return
    setWindow((current) => ({
      ...current,
      draft: current.draft.trim() ? `${queued.text}\n${current.draft}` : queued.text,
      context: queued.context.selection ? queued.context : current.context,
    }))
    setQueued(view.conversation.id, null)
  }
  const removeQueued = () => {
    if (view) setQueued(view.conversation.id, null)
  }
  const changeProvider = async (provider: AgentProvider) => {
    // The two commands update separate atoms; keep their intermediate mismatch out of the UI.
    setProviderSwitch({
      provider: selectedProvider,
      target: provider,
      setup,
      connected,
      pending: true,
    })
    const changed = await perform(async () => {
      if (view)
        await agentCommand({ action: 'provider', conversationId: view.conversation.id, provider })
      await agentCommand({ action: 'select-provider', provider })
    })
    setProviderSwitch((current) => (changed && current ? { ...current, pending: false } : null))
    return changed
  }

  const pasteAttachments = async (files?: File[], workspaceFile?: string): Promise<boolean> => {
    if (!root) return false
    pendingFiles.current++
    setReceivingFiles(true)
    try {
      const paths =
        files?.map((file) => window.api.getPathForFile(file)) ??
        (workspaceFile ? [workspaceFile] : undefined)
      if (paths && (paths.length > 20 || paths.some((file) => !file)))
        throw new Error('AGENT_ATTACHMENT_LIMIT')
      const result = await agentCommand(
        paths
          ? { action: 'drop-attachments', workspaceRoot: root, files: paths }
          : { action: 'paste-attachments', workspaceRoot: root },
      )
      if (result.intakeErrors?.length)
        setError(
          result.intakeErrors
            .map((item) => `${item.name}: ${agentErrorText(item.error)}`)
            .join('\n'),
        )
      return result.intakeHandled === true
    } catch (error) {
      setError(error instanceof Error ? error.message : 'AGENT_ATTACHMENT_CAPTURE_FAILED')
      return true
    } finally {
      pendingFiles.current--
      setReceivingFiles(pendingFiles.current > 0)
    }
  }
  const removeAttachment = (attachmentId: string) => {
    if (root)
      void perform(() =>
        agentCommand({ action: 'remove-attachment', workspaceRoot: root, attachmentId }),
      )
  }

  const loadModels = async () => {
    const provider = selectedProvider
    if (pendingModels.current.has(provider)) return
    pendingModels.current.add(provider)
    setModelRequests((current) => ({ ...current, [provider]: { status: 'loading' } }))
    try {
      const response = await agentCommand({ action: 'native-options', provider })
      if (!response.setup?.nativeControls) throw new Error('AGENT_MODELS_UNAVAILABLE')
      setModelRequests((current) => ({ ...current, [provider]: { status: 'idle' } }))
    } catch (error) {
      setModelRequests((current) => ({
        ...current,
        [provider]: {
          status: 'error',
          message: error instanceof Error ? error.message : 'AGENT_MODELS_UNAVAILABLE',
        },
      }))
    } finally {
      pendingModels.current.delete(provider)
    }
  }
  const changeModel = (category: AgentModelControl['category'], value: string) => {
    if (setup?.configuration.access === 'api') {
      if (view && category === 'model')
        void perform(() =>
          agentCommand({
            action: 'conversation-model',
            conversationId: view.conversation.id,
            connection: apiModelConnection(setup.configuration),
            model: value,
          }),
        )
      return
    }
    void perform(() =>
      agentCommand({ action: 'native-option', provider: selectedProvider, category, value }),
    )
  }

  const loadHistory = (cursor: Omit<Extract<AgentCommand, { action: 'history' }>, 'action'> = {}) =>
    perform(() => agentCommand({ action: 'history', ...cursor }))
  const respond = (
    conversationId: string,
    permissionId: string,
    allow: boolean,
    conversation = false,
  ) =>
    void perform(() =>
      agentCommand({
        action: 'permission',
        conversationId,
        permissionId,
        allow,
        conversation,
      }),
    )
  const undo = (conversationId: string, changeIds: string[]) =>
    void perform(() => agentCommand({ action: 'undo', conversationId, changeIds }))
  const undoFiling = (conversationId: string, batchId: string) =>
    void perform(() => agentCommand({ action: 'undo-filing', conversationId, batchId }))
  const deleteMessage = (messageId: string) =>
    void perform(() => agentCommand({ action: 'delete-message', messageId }))
  const cancel = () => {
    if (view && queued) setQueued(view.conversation.id, { ...queued, held: true })
    if (view)
      void perform(() => agentCommand({ action: 'cancel', conversationId: view.conversation.id }))
  }

  const catalog = setup && catalogs[setup.configuration.provider]
  const displayedSetup =
    setup?.configuration.access === 'native' &&
    catalog &&
    catalog.model === setup.configuration.native?.model
      ? { ...setup, nativeControls: catalog.controls }
      : setup?.configuration.access === 'api' && view
        ? {
            ...setup,
            configuration: conversationConfiguration(setup.configuration, view.conversation),
          }
        : setup
  return {
    state,
    setWindow,
    view,
    history,
    setup: switchingProvider ? providerSwitch!.setup : displayedSetup,
    runtimeAvailable: !!setup?.runtimeAvailable,
    root,
    busy: commandBusy || switchingProvider,
    loading,
    connectionChecking,
    modelLoad,
    error: error || settingsError,
    running,
    selectedProvider: switchingProvider ? providerSwitch!.provider : selectedProvider,
    ready,
    connected: switchingProvider ? providerSwitch!.connected : connected && !connectionChecking,
    canSend,
    canQueue,
    queued: queued ? { text: queued.text, held: queued.held || (!running && !!view?.error) } : null,
    queue,
    sendQueued,
    editQueued,
    removeQueued,
    attachments,
    receivingFiles,
    pasteAttachments,
    removeAttachment,
    send,
    changeProvider,
    loadModels,
    changeModel,
    loadHistory,
    respond,
    undo,
    undoFiling,
    deleteMessage,
    cancel,
  }
}
