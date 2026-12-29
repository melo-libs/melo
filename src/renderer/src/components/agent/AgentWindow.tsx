import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { AgentContext } from '@shared/types/agent'
import { IpcChannels } from '@shared/types/ipc'
import {
  agentCommand,
  agentHistoryAtom,
  agentMessagesAtom,
  agentEntrySeenAtom,
  openAgent,
  agentPanelModeAtom,
  agentPanelWidthAtom,
} from '../../store/agent'
import { appStore } from '../../store/appStore'
import { agentDockWidth, AGENT_DOCK_MIN } from '../../lib/agentPanelLayout'
import { openWorkspaceFile } from '../../lib/documentLinks'
import { agentFilePath } from './agentFiles'
import { toast } from '../Toaster'
import { Icon } from '../Icon'
import { MeloLogo } from '../MeloLogo'
import { useAgentAccounts } from './useAgentAccounts'
import { AgentWelcome } from './AgentWelcome'
import { AgentEntry } from './AgentEntry'
import { AgentTranscript } from './AgentTranscript'
import { liveActivityStatus } from './AgentActivity'
import { AgentElapsed, AgentLoader } from './AgentRunStatus'
import { AgentSearch } from './AgentSearch'
import { AgentSchedules } from './AgentSchedules'
import { AgentComposer } from './AgentComposer'
import { AgentQueued } from './AgentQueued'
import { agentErrorNeedsSettings, agentErrorText } from './agentError'
import { useAgentGeometry } from './useAgentGeometry'
import { useAgentController } from './useAgentController'
import './agent.scss'

export const AgentWindow = ({
  docked,
  dockWidth,
  maxDockWidth,
}: {
  docked: boolean
  dockWidth: number
  maxDockWidth: number
}) => {
  const { t } = useTranslation()
  const openSettings = (access?: 'api', provider = selectedProvider) => {
    void window.api
      .invoke(IpcChannels.InvokeOpenSettingsWindow, {
        section: 'ai',
        provider,
        access,
      })
      .catch((error) => toast(agentErrorText(error.message)))
  }
  const [searching, setSearching] = useState(false),
    [showSchedules, setShowSchedules] = useState(false),
    [showLatest, setShowLatest] = useState(false),
    [headerScrolling, setHeaderScrolling] = useState(false),
    [highlight, setHighlight] = useState<string | null>(null),
    [pagingDirection, setPagingDirection] = useState<'before' | 'after' | null>(null)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const {
    state,
    setWindow,
    view,
    history,
    setup,
    root,
    busy,
    loading,
    connectionChecking,
    modelLoad,
    error,
    running,
    selectedProvider,
    ready,
    connected,
    canSend,
    canQueue,
    queued,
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
  } = useAgentController()
  const { accounts } = useAgentAccounts(state.open)
  const collapsed = !state.open || state.collapsed
  const setEntrySeen = useSetAtom(agentEntrySeenAtom)
  useEffect(() => {
    if (root && !collapsed) setEntrySeen(true)
  }, [root, collapsed, setEntrySeen])
  const setPanelMode = useSetAtom(agentPanelModeAtom)
  const setPanelWidth = useSetAtom(agentPanelWidthAtom)
  const { panel, drag, resize, captureClick, dockPreview } = useAgentGeometry(
    !!root,
    state.anchor,
    collapsed,
    {
      docked,
      maxWidth: maxDockWidth,
      onMode: setPanelMode,
      onWidth: setPanelWidth,
    },
  )
  const wasExpanded = useRef(false)
  useLayoutEffect(() => {
    if (collapsed && wasExpanded.current) panel.current?.querySelector('button')?.focus()
    wasExpanded.current = !collapsed
  }, [collapsed, panel])
  const collapse = () => {
    setWindow((state) => ({ ...state, collapsed: true }))
  }
  const scroll = useRef<HTMLDivElement>(null),
    scrollTop = useRef(0),
    nearBottom = useRef(true),
    paging = useRef(false),
    autoLoadedBefore = useRef<number | null>(null),
    prepend = useRef<{ height: number; top: number; oldest: number } | null>(null),
    jump = useRef<string | null>(null),
    headerIdle = useRef<ReturnType<typeof setTimeout> | null>(null)
  const messages = useAtomValue(agentMessagesAtom)
  const turnStart = view?.messages.map((message) => message.role).lastIndexOf('user') ?? -1
  const turnMessages = view?.messages.slice(turnStart + 1) ?? []
  const planMessage = turnMessages.filter((message) => message.plan).at(-1)
  const turnAt = view?.messages[turnStart]?.createdAt
  const plan = planMessage?.plan,
    inProgress = plan?.findIndex((entry) => entry.status === 'in_progress') ?? -1
  const step =
    inProgress >= 0 ? inProgress : (plan?.findIndex((entry) => entry.status === 'pending') ?? -1)
  const liveStep = running && !view?.permission ? liveActivityStatus(turnMessages, t) : undefined
  const status =
    liveStep ??
    t(
      view?.permission
        ? 'agent.waitingForYou'
        : view?.messages[turnStart]?.context?.attachments?.length
          ? 'agent.processingFiles'
          : 'agent.working',
    )
  const progress =
    plan && step >= 0 && !busy
      ? t('agent.stepProgress', { step: step + 1, total: plan.length, status })
      : status
  useLayoutEffect(() => {
    if (state.context.selection) {
      setSearching(false)
      setShowSchedules(false)
      nearBottom.current = true
      jump.current = null
    }
  }, [state.context])
  useLayoutEffect(() => {
    const element = scroll.current
    if (!element || collapsed || searching || showSchedules) return
    // Dragging out of the sidebar and reflowing a draft can resize the body
    // without a React layout change. Preserve the same reading position then too.
    const observer = new ResizeObserver((entries) => {
      if (paging.current || prepend.current || jump.current) return
      if (nearBottom.current) element.scrollTop = element.scrollHeight
      else if (entries.some((entry) => entry.target === element))
        element.scrollTop = scrollTop.current
    })
    observer.observe(element)
    const transcript = element.querySelector('.agent-transcript')
    if (transcript) observer.observe(transcript)
    return () => observer.disconnect()
  }, [collapsed, searching, showSchedules])
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el || searching || showSchedules || collapsed) return
    if (jump.current) {
      const target = [
        ...el.querySelectorAll<HTMLElement>('[data-message-id], [data-permission-id]'),
      ].find(
        (node) =>
          node.dataset.messageId === jump.current || node.dataset.permissionId === jump.current,
      )
      if (target) {
        target.scrollIntoView({ block: 'center' })
        scrollTop.current = el.scrollTop
        nearBottom.current = false
        jump.current = null
      }
      return
    }
    if (prepend.current) {
      if (history?.messages[0]?.sequence !== prepend.current.oldest) {
        el.scrollTop = prepend.current.top + el.scrollHeight - prepend.current.height
        scrollTop.current = el.scrollTop
        prepend.current = null
      }
    } else el.scrollTop = nearBottom.current ? el.scrollHeight : scrollTop.current
  }, [
    history,
    messages,
    view?.status,
    searching,
    showSchedules,
    state.open,
    collapsed,
    state.context,
    docked,
    dockWidth,
  ])
  useEffect(() => {
    setHeaderScrolling(false)
    return () => {
      if (headerIdle.current) clearTimeout(headerIdle.current)
    }
  }, [state.open, collapsed, searching, showSchedules, root])
  useEffect(() => {
    if (!highlight) return
    const timer = setTimeout(() => setHighlight(null), 1800)
    return () => clearTimeout(timer)
  }, [highlight])

  const openFile = useCallback(
    async (relative: string, workspace = root) => {
      try {
        if (relative.startsWith('melo-attachment:') && workspace) {
          const response = await agentCommand({
            action: 'attachment',
            workspaceRoot: workspace,
            attachmentId: relative.slice(16),
          })
          if (!response.attachment?.path) throw Error(t('agent.fileUnavailable'))
          relative = response.attachment.path
        }
        if (!workspace || !agentFilePath(relative)) throw Error(t('agent.fileUnavailable'))
        const expected = workspace.replace(/\/$/, '') + '/'
        const response = await window.api.invoke(IpcChannels.InvokeGetFileStats, {
          filePath: expected + relative,
        })
        if (
          !response.success ||
          !response.data ||
          response.data.isDirectory ||
          !response.data.canonicalPath.startsWith(expected)
        )
          throw Error(t('agent.fileUnavailable'))
        openWorkspaceFile(response.data.canonicalPath, workspace)
      } catch (error) {
        toast(error instanceof Error ? error.message : t('agent.fileUnavailable'))
      }
    },
    [root, t],
  )
  const submit = (
    text = state.draft.trim() || (attachments.length ? t('agent.organizeAttachments') : ''),
    context: AgentContext = state.context,
  ) => {
    const accepted =
      running && view?.status !== 'awaiting-permission' ? queue(text, context) : send(text, context)
    if (accepted) {
      setSearching(false)
      nearBottom.current = true
    }
  }
  const loadPage = async (direction: 'before' | 'after') => {
    if (paging.current || !history) return
    const cursor =
      direction === 'before' ? history.messages[0]?.sequence : history.messages.at(-1)?.sequence
    if (!cursor) return
    paging.current = true
    setPagingDirection(direction)
    if (direction === 'before' && scroll.current)
      prepend.current = {
        height: scroll.current.scrollHeight,
        top: scroll.current.scrollTop,
        oldest: cursor,
      }
    try {
      const ok = await loadHistory({ [direction]: cursor })
      if (!ok) prepend.current = null
    } finally {
      if (
        prepend.current?.oldest === cursor &&
        appStore.get(agentHistoryAtom)?.messages[0]?.sequence === cursor
      )
        prepend.current = null
      paging.current = false
      setPagingDirection(null)
    }
  }
  const loadPageRef = useRef(loadPage)
  loadPageRef.current = loadPage
  useEffect(() => {
    autoLoadedBefore.current = null
  }, [root])
  useEffect(() => {
    const el = scroll.current
    if (
      !el ||
      el.clientHeight === 0 ||
      collapsed ||
      searching ||
      showSchedules ||
      !history?.hasOlder ||
      paging.current ||
      pagingDirection !== null ||
      jump.current ||
      prepend.current
    )
      return
    const oldest = history.messages[0]?.sequence
    if (!oldest || oldest === autoLoadedBefore.current) return
    // A page full of collapsed tool steps can leave the transcript unscrollable
    // or stuck at scrollTop = 0, where onScroll will never fire again.
    const needsFill = el.scrollHeight <= el.clientHeight + 48
    const stuckAtTop = !nearBottom.current && el.scrollTop < 48
    if (!needsFill && !stuckAtTop) return
    autoLoadedBefore.current = oldest
    void loadPageRef.current('before')
  }, [history, messages, collapsed, searching, showSchedules, pagingDirection, docked, dockWidth])
  const openMessage = async (id: string) => {
    autoLoadedBefore.current = null
    jump.current = id
    if (!(await loadHistory({ around: id }))) {
      jump.current = null
      return
    }
    nearBottom.current = false
    setHighlight(id)
    setSearching(false)
    setShowSchedules(false)
  }
  const openMessageRef = useRef(openMessage)
  openMessageRef.current = openMessage
  useEffect(() => {
    return window.api.on(IpcChannels.OnAgentFocusMessage, ({ messageId }) => {
      openAgent()
      setSearching(false)
      setShowSchedules(false)
      void openMessageRef.current(messageId)
    })
  }, [])
  const returnLatest = async () => {
    autoLoadedBefore.current = null
    nearBottom.current = true
    setShowLatest(false)
    if (await loadHistory())
      scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' })
  }

  if (!root) return null
  return (
    <div
      ref={panel}
      className="agent-window"
      onDragOver={(event) => {
        if (
          collapsed ||
          !connected ||
          !event.dataTransfer.types.some(
            (type) => type === 'Files' || type === 'application/x-melo-node',
          )
        )
          return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'copy'
        setDraggingFiles(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDraggingFiles(false)
      }}
      onDrop={(event) => {
        setDraggingFiles(false)
        if (collapsed || !connected) return
        const files = Array.from(event.dataTransfer.files)
        const workspaceFile = event.dataTransfer.getData('application/x-melo-node')
        if (!files.length && !workspaceFile) return
        event.preventDefault()
        event.stopPropagation()
        if (files.length) void pasteAttachments(files)
        else if (workspaceFile.startsWith(root! + '/'))
          void pasteAttachments(undefined, workspaceFile)
      }}
      role={collapsed ? undefined : docked ? 'complementary' : 'dialog'}
      aria-label={t('agent.title')}
      onPointerDown={collapsed ? drag : undefined}
      onClickCapture={captureClick}
      data-collapsed={collapsed || undefined}
      data-docked={docked || undefined}
      data-scrolling={(!collapsed && headerScrolling) || undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          if (searching || showSchedules) return
          event.stopPropagation()
          collapse()
        }
      }}
    >
      {dockPreview !== null &&
        createPortal(
          <div
            className="agent-dock-preview"
            style={{ width: dockWidth, top: dockPreview }}
            aria-hidden="true"
          >
            <span>{t('agent.dockPreview')}</span>
          </div>,
          document.body,
        )}
      {collapsed ? (
        <AgentEntry
          onOpen={() => {
            if (state.draft.trim() || state.context.selection || attachments.length)
              setWindow((state) => ({ ...state, open: true, collapsed: false }))
            else openAgent()
          }}
        />
      ) : searching ? (
        <AgentSearch
          onClose={() => setSearching(false)}
          onJump={openMessage}
          canAsk={ready && !running}
          onAsk={(query) => submit(t('agent.historyQuestion', { query }), {})}
        />
      ) : showSchedules ? (
        <AgentSchedules
          workspaceRoot={root}
          onClose={() => setShowSchedules(false)}
          onJump={(id) => void openMessage(id)}
        />
      ) : (
        <>
          <div className="agent-head" onPointerDown={drag}>
            <span className="agent-brand" title={t('agent.drag')}>
              <MeloLogo size={26} />
              <Icon name="grip" size={18} />
            </span>
            <strong className="agent-conversation-title">Melo</strong>
            <div className="agent-head-actions">
              <button
                className="agent-quiet"
                disabled={!docked && !dockWidth}
                aria-label={t(docked ? 'agent.floatPanel' : 'agent.dockPanel')}
                title={t(
                  docked
                    ? 'agent.floatPanel'
                    : !dockWidth
                      ? 'agent.dockUnavailable'
                      : 'agent.dockPanel',
                )}
                onClick={() => setPanelMode(docked ? 'floating' : 'docked')}
              >
                <Icon name={docked ? 'externalLink' : 'panelR'} size={16} />
              </button>
              <button
                className="agent-quiet"
                aria-label={t('agent.schedules.open')}
                title={t('agent.schedules.open')}
                onClick={() => {
                  scrollTop.current = scroll.current?.scrollTop ?? scrollTop.current
                  setShowSchedules(true)
                }}
              >
                <Icon name="clock" size={16} />
              </button>
              {
                <button
                  className="agent-quiet"
                  aria-label={t('agent.searchHistory')}
                  title={t('agent.searchHistory')}
                  onClick={() => {
                    scrollTop.current = scroll.current?.scrollTop ?? scrollTop.current
                    setSearching(true)
                  }}
                >
                  <Icon name="search" size={16} />
                </button>
              }
              <button
                className="agent-quiet"
                aria-label={t('agent.close')}
                title={t('agent.close')}
                onClick={collapse}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          </div>
          <div
            className="agent-body"
            ref={scroll}
            onScroll={() => {
              const el = scroll.current!
              if (headerIdle.current) clearTimeout(headerIdle.current)
              setHeaderScrolling(el.scrollTop > 1)
              headerIdle.current =
                el.scrollTop > 1 ? setTimeout(() => setHeaderScrolling(false), 180) : null
              if (collapsed) return
              scrollTop.current = el.scrollTop
              nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
              setShowLatest(!nearBottom.current || !!history?.hasNewer)
              if (el.scrollTop < 48 && history?.hasOlder) void loadPage('before')
              else if (nearBottom.current && history?.hasNewer) void loadPage('after')
            }}
          >
            {
              <div
                className={`agent-transcript${!messages.length ? ' agent-transcript-empty' : ''}`}
              >
                {history?.hasOlder && (
                  <button
                    type="button"
                    className="agent-history-more"
                    disabled={pagingDirection === 'before'}
                    onClick={() => void loadPage('before')}
                  >
                    {t(pagingDirection === 'before' ? 'agent.loadingEarlier' : 'agent.loadEarlier')}
                  </button>
                )}
                <AgentTranscript
                  messages={messages}
                  running={running}
                  busy={busy}
                  activeConversation={view?.conversation.id}
                  activeWorkspace={root}
                  activePlan={planMessage?.id}
                  activePermission={view?.permission?.id}
                  onRespond={respond}
                  highlight={highlight}
                  onOpenFile={openFile}
                  onOpenMessage={openMessage}
                  onDelete={deleteMessage}
                  onUndo={undo}
                  onUndoFiling={undoFiling}
                />
                {!connected &&
                  !running &&
                  (setup || connectionChecking) &&
                  (!connectionChecking || !messages.length) && (
                    <AgentWelcome
                      checking={connectionChecking}
                      setup={setup}
                      accounts={accounts}
                      busy={busy || loading}
                      onProvider={changeProvider}
                      onSettings={(provider, access) => openSettings(access, provider)}
                    />
                  )}
                {connected && (!messages.length || !!state.context.selection) && (
                  <div className="agent-empty">
                    {!state.context.selection && (
                      <>
                        <span className="agent-welcome-logo">
                          <MeloLogo size={44} />
                        </span>
                        <h2>{t('agent.welcomeTitle')}</h2>
                      </>
                    )}
                    <p className="agent-empty-intro">
                      {t(state.context.selection ? 'agent.selectionIntro' : 'agent.emptyIntro')}
                    </p>
                    <div className="agent-suggestions">
                      {(state.context.selection
                        ? (['explain', 'rewrite', 'example', 'translate'] as const)
                        : (['summarize', 'write', 'organize'] as const)
                      ).map((key) => (
                        <button
                          key={key}
                          onClick={() => submit(t(`agent.suggestion.${key}`))}
                          disabled={!ready || running}
                        >
                          <Icon
                            name={
                              key === 'write' || key === 'rewrite'
                                ? 'pencil'
                                : key === 'organize'
                                  ? 'folder'
                                  : key === 'translate'
                                    ? 'languages'
                                    : key === 'example'
                                      ? 'file'
                                      : 'lightbulb'
                            }
                            size={16}
                          />
                          <span>{t(`agent.suggestionLabel.${key}`)}</span>
                          <Icon name="chev" size={14} />
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {(error || view?.error) && (
                  <div className="agent-error agent-turn-error" role="alert">
                    <Icon name="info" size={16} />
                    <div>
                      <strong>{t('agent.failed')}</strong>
                      <p>{agentErrorText(error || view?.error || '')}</p>
                      {agentErrorNeedsSettings(error || view?.error || '') && (
                        <button className="agent-quiet" onClick={() => openSettings()}>
                          {t('agent.connectionSettings')}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            }
          </div>
          {(showLatest || history?.hasNewer) && (
            <button className="agent-latest agent-quiet" onClick={returnLatest}>
              <Icon name="arrowDown" size={14} />
              {t('agent.latest')}
            </button>
          )}
          {running && (
            <div className="agent-status" role="status">
              <AgentLoader />
              {view?.permission ? (
                <button
                  className="agent-quiet"
                  onClick={() => {
                    if (history?.hasNewer) {
                      jump.current = view.permission!.id
                      void loadHistory().then((loaded) => {
                        if (!loaded) jump.current = null
                      })
                    } else
                      scroll.current
                        ?.querySelector('.agent-permission[data-pending]')
                        ?.scrollIntoView({ block: 'end', behavior: 'smooth' })
                  }}
                >
                  {progress}
                </button>
              ) : (
                <span className="agent-shimmer" title={progress}>
                  {progress}
                </span>
              )}
              {turnAt !== undefined && <AgentElapsed since={turnAt} />}
            </div>
          )}
          {queued && (
            <AgentQueued
              text={queued.text}
              held={queued.held}
              disabled={busy || (running && !queued.held)}
              onSend={sendQueued}
              onEdit={editQueued}
              onRemove={removeQueued}
            />
          )}
          {
            <AgentComposer
              draggingFiles={draggingFiles}
              attachments={attachments}
              receivingFiles={receivingFiles}
              onPasteAttachments={pasteAttachments}
              onRemoveAttachment={removeAttachment}
              draft={state.draft}
              context={state.context}
              setup={setup}
              provider={selectedProvider}
              running={running}
              interrupting={!!view?.permission && !!state.draft.trim()}
              busy={busy}
              loading={loading}
              modelLoad={modelLoad}
              canSend={canSend}
              canQueue={canQueue}
              connected={connected}
              connectionChecking={connectionChecking}
              focusKey={state.context}
              onDraft={(draft) => setWindow((state) => ({ ...state, draft }))}
              onSend={() => submit()}
              onStop={cancel}
              onProvider={changeProvider}
              onLoadModels={loadModels}
              onModelChange={changeModel}
              onSettings={() => openSettings()}
              onRemoveContext={() => setWindow((state) => ({ ...state, context: {} }))}
              onOpenFile={openFile}
            />
          }
        </>
      )}
      {!collapsed &&
        (docked ? (
          <div
            className="agent-panel-resize"
            role="separator"
            aria-label={t('agent.resizePanel')}
            aria-orientation="vertical"
            aria-valuemin={AGENT_DOCK_MIN}
            aria-valuemax={maxDockWidth}
            aria-valuenow={dockWidth}
            tabIndex={0}
            onPointerDown={resize}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const width =
                event.key === 'Home'
                  ? AGENT_DOCK_MIN
                  : event.key === 'End'
                    ? maxDockWidth
                    : dockWidth + (event.key === 'ArrowLeft' ? 20 : -20)
              setPanelWidth(agentDockWidth(width, maxDockWidth))
            }}
          />
        ) : (
          <button
            className="agent-resize"
            tabIndex={-1}
            aria-label={t('agent.resize')}
            onPointerDown={resize}
          />
        ))}
    </div>
  )
}
