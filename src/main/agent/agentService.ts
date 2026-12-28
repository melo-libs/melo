import { AGENT_OPERATIONS, type AgentOperation } from '../../shared/agentCapabilities'
import { randomUUID } from 'node:crypto'
import type {
  AgentApproval,
  AgentChange,
  AgentAttachment,
  AgentConversation,
  AgentContext,
  AgentMessage,
  AgentProvider,
  AgentView,
  ScheduledMessageMeta,
} from '../../shared/types/agent'
import type { AgentRuntime, RuntimeFactory, RuntimeEvent } from './agentTypes'
import { ConversationStore } from './storage/conversationStore'
import { MemoryService } from './storage/memory'
import { assembleContext, MAX_SCHEDULED_RESULTS, type ScheduledResult } from './context'
import type { AttachmentReceipt } from '../../shared/agentAttachments'
import { APPROVAL_TIMEOUT_MS, ApprovalUnavailableError } from './approval'

type ApprovalDecision = Exclude<AgentApproval['status'], 'pending'>

type TurnOutcome = {
  status: 'succeeded' | 'failed' | 'stopped'
  error: string | null
}

interface LiveConversation {
  view: AgentView
  runtime: AgentRuntime | null
  turn: AbortController | null
  completion: Promise<void> | null
  permission: ((decision: ApprovalDecision) => void) | null
  approvalFailure: 'timed-out' | 'expired' | null
  permissionQueue: Promise<void>
  lastPersisted: number
  dirtyMessages: Set<string>
  publication: ReturnType<typeof setTimeout> | null
  turnId: string
  /** Memory as the current session last saw it; sent again only when it changes. */
  memorySeen: string | null
  /** The conversation's model changed; its next turn starts a new session. */
  stale: boolean
  /** Unattended scheduled turn: auto-allows managed changes and declines unmanaged prompts fast. */
  unattended: boolean
  /** A scheduled run's own session; the conversation's session stays as the user left it. */
  taskRuntime: AgentRuntime | null
  /** Final answers of scheduled runs the conversation's session has not been told about. */
  taskResults: ScheduledResult[]
}

// How long a stopped turn may take to wind down before its session is closed instead.
const CANCEL_GRACE_MS = 5_000

export class AgentService {
  private readonly live = new Map<string, LiveConversation>()
  get running(): boolean {
    return [...this.live.values()].some((live) => live.turn || live.completion)
  }
  constructor(
    private readonly store: ConversationStore,
    private readonly memory: MemoryService,
    private readonly createRuntime: RuntimeFactory,
    private readonly publish: (view: AgentView) => void,
    private readonly suspensions = new Set<string>(),
    private readonly undoChange?: (
      id: string,
      conversationId: string,
      root: string,
    ) => Promise<void>,
    private readonly receiveFile?: (
      conversation: AgentConversation,
      id: string,
      signal: AbortSignal,
    ) => Promise<AgentAttachment>,
    private readonly onRunningChange?: (running: boolean) => void,
    /** A second Harness process, so a scheduled run never takes the conversation's session. */
    private readonly createTaskRuntime: RuntimeFactory = createRuntime,
  ) {}

  private trackCompletion(live: LiveConversation, operation: Promise<void>): Promise<void> {
    const first = ![...this.live.values()].some((entry) => entry.completion)
    live.completion = operation.finally(() => {
      live.completion = null
      if (!this.running) this.onRunningChange?.(false)
    })
    if (first) this.onRunningChange?.(true)
    return live.completion
  }

  create(workspaceRoot: string, provider: AgentProvider): AgentView {
    return this.open(this.store.create(workspaceRoot, provider).id)
  }

  current(workspaceRoot: string, provider: AgentProvider): AgentView {
    const existing = this.store.list(workspaceRoot)[0]
    return existing ? this.open(existing.id) : this.create(workspaceRoot, provider)
  }

  async maintainHistory(operation: () => Promise<void>): Promise<void> {
    if (this.suspensions.has('history') || this.running) throw new Error('AGENT_HISTORY_BUSY')
    try {
      await this.suspend('history')
      await operation()
    } finally {
      this.resume('history')
    }
  }

  open(id: string): AgentView {
    let live = this.live.get(id)
    if (!live) {
      live = {
        view: {
          conversation: this.store.get(id),
          messages: this.store.messages(id, 60),
          status: 'idle',
          allowChanges: false,
          permission: null,
          error: null,
        },
        runtime: null,
        turn: null,
        completion: null,
        permission: null,
        approvalFailure: null,
        permissionQueue: Promise.resolve(),
        lastPersisted: 0,
        dirtyMessages: new Set(),
        publication: null,
        turnId: '',
        memorySeen: null,
        stale: false,
        unattended: false,
        taskRuntime: null,
        taskResults: [],
      }
      this.live.set(id, live)
    }
    return live.view
  }

  resume(reason = 'workspace'): void {
    this.suspensions.delete(reason)
  }

  assertAvailable(): void {
    if (!this.suspensions.size) return
    if (this.suspensions.has('window') || this.suspensions.has('workspace'))
      throw new Error('Agent workspace is closing')
    throw new Error(
      this.suspensions.has('configuration') ? 'AGENT_CONFIGURATION_BUSY' : 'AGENT_HISTORY_CLEANING',
    )
  }

  async prepare(id: string): Promise<void> {
    this.assertAvailable()
    // A session kept for any conversation holds the one Harness process.
    if (this.running || [...this.live.values()].some((live) => live.runtime)) return
    const view = this.open(id)
    await this.createRuntime.prepare?.(view.conversation)
  }

  async setProvider(id: string, provider: AgentProvider): Promise<AgentView> {
    this.open(id)
    const live = this.live.get(id)!
    if (live.turn || live.completion)
      throw new Error('Stop the current turn before changing providers')
    await live.runtime?.close()
    live.runtime = null
    await this.createRuntime.close?.()
    live.view.conversation.provider = provider
    this.emit(live, true)
    return live.view
  }

  /** Harness preferences changed; every kept session restarts on its next turn. */
  refreshSessions(): void {
    for (const live of this.live.values()) live.stale = true
  }

  setApiModel(id: string, connection: string, model: string | null): AgentView {
    this.assertAvailable()
    const view = this.open(id)
    if (this.running) throw new Error('AGENT_CONFIGURATION_BUSY')
    const conversation = {
      ...view.conversation,
      apiModel: model,
      apiModelConnection: model ? connection : null,
    }
    this.store.save(conversation, [])
    view.conversation = conversation
    this.live.get(id)!.stale = true
    this.publish(structuredClone(view))
    return view
  }

  send(id: string, text: string, context: AgentContext): AgentView {
    this.assertAvailable()
    this.open(id)
    const live = this.live.get(id)!
    if (live.turn || live.completion || !['idle', 'error'].includes(live.view.status))
      throw new Error('A turn is already running in this conversation')
    const history = [...live.view.messages]
    const controller = new AbortController()
    live.turn = controller
    live.approvalFailure = null
    live.turnId = randomUUID()
    live.view.completedTurn = undefined
    live.view.error = null
    live.view.status =
      live.runtime && !live.runtime.closed && !live.stale ? 'running' : 'connecting'
    const submittedContext = structuredClone(context)
    live.view.messages.push({
      id: randomUUID(),
      role: 'user',
      content: text,
      context: submittedContext,
      createdAt: Date.now(),
    })
    live.dirtyMessages.add(live.view.messages.at(-1)!.id)
    if (!live.view.conversation.title) live.view.conversation.title = text.slice(0, 60)
    live.view.conversation.updatedAt = Date.now()
    try {
      this.emit(live, true)
    } catch (error) {
      live.turn = null
      live.dirtyMessages.delete(live.view.messages.pop()!.id)
      live.view.status = 'error'
      live.view.error = 'AGENT_STORAGE_FAILED'
      throw error
    }
    this.trackCompletion(
      live,
      this.run(live, text, submittedContext, history, controller).then(
        () => undefined,
        () => {
          live.view.status = 'error'
          live.view.error = 'AGENT_STORAGE_OR_CLEANUP_FAILED'
          this.publish(structuredClone(live.view))
        },
      ),
    )
    return live.view
  }

  sendScheduled(
    id: string,
    text: string,
    scheduled: ScheduledMessageMeta,
    options?: {
      onFinish?: (outcome: {
        status: 'succeeded' | 'failed' | 'stopped'
        error: string | null
      }) => void
    },
  ): { view: AgentView; triggerMessageId: string } {
    this.assertAvailable()
    this.open(id)
    const live = this.live.get(id)!
    if (live.turn || live.completion || !['idle', 'error'].includes(live.view.status))
      throw new Error('A turn is already running in this conversation')
    const controller = new AbortController()
    live.turn = controller
    live.approvalFailure = null
    live.turnId = randomUUID()
    // Scheduled runs get a session of their own and auto-approve reversible Melo tools.
    live.unattended = true
    live.view.allowChanges = true
    live.view.completedTurn = undefined
    live.view.error = null
    live.view.status = 'connecting'
    const triggerMessageId = randomUUID()
    live.view.messages.push({
      id: triggerMessageId,
      role: 'user',
      content: text,
      context: {},
      scheduled,
      createdAt: Date.now(),
    })
    live.dirtyMessages.add(triggerMessageId)
    if (!live.view.conversation.title)
      live.view.conversation.title = scheduled.taskName.slice(0, 60)
    live.view.conversation.updatedAt = Date.now()
    try {
      this.emit(live, true)
    } catch (error) {
      live.turn = null
      live.unattended = false
      live.view.allowChanges = false
      live.dirtyMessages.delete(live.view.messages.pop()!.id)
      live.view.status = 'error'
      live.view.error = 'AGENT_STORAGE_FAILED'
      throw error
    }
    const notifyFinish = (outcome: TurnOutcome) => {
      try {
        options?.onFinish?.(outcome)
      } catch (error) {
        console.error('Scheduled run completion handler failed', error)
      }
    }
    this.trackCompletion(
      live,
      this.run(live, text, {}, [], controller, { scheduled }).then(
        (outcome) => notifyFinish(outcome),
        () => {
          live.view.status = 'error'
          live.view.error = 'AGENT_STORAGE_OR_CLEANUP_FAILED'
          this.publish(structuredClone(live.view))
          notifyFinish({ status: 'failed', error: live.view.error })
        },
      ),
    )
    return { view: live.view, triggerMessageId }
  }

  private async receiveAttachments(
    live: LiveConversation,
    submitted: AgentMessage,
    signal: AbortSignal,
  ): Promise<void> {
    const files = submitted.context?.attachments
    if (!files?.length) return
    const receipt: AttachmentReceipt = {
      files: files.map((file) => ({ id: file.id, name: file.name, status: 'pending' })),
    }
    const message: AgentMessage = {
      id: `receipt:${live.turnId}`,
      role: 'tool',
      content: '',
      createdAt: Date.now(),
      receipt,
    }
    live.view.messages.push(message)
    live.dirtyMessages.add(message.id)
    this.emit(live, true)
    try {
      for (const [index, file] of files.entries()) {
        const item = receipt.files[index]
        try {
          const received = await this.receiveFile!(live.view.conversation, file.id, signal)
          Object.assign(file, received)
          item.path = received.path
          item.status = 'stored'
          live.dirtyMessages.add(submitted.id)
          live.dirtyMessages.add(message.id)
          this.emit(live, true)
        } catch (error) {
          item.status = signal.aborted ? 'cancelled' : 'failed'
          live.dirtyMessages.add(message.id)
          throw error
        }
      }
    } finally {
      for (const file of receipt.files)
        if (file.status === 'pending') {
          file.status = 'cancelled'
          live.dirtyMessages.add(message.id)
        }
    }
  }

  private async startSession(live: LiveConversation, turn: AbortController): Promise<void> {
    await live.runtime?.close()
    live.runtime = null
    live.stale = false
    live.memorySeen = null
    // A new session is replayed the recent conversation, scheduled runs included.
    live.taskResults = []
    // One Harness process serves every conversation; release sessions others keep idle.
    // A scheduled turn runs in its own process and leaves its conversation's session idle.
    for (const other of this.live.values()) {
      if (other === live || !other.runtime || (other.turn && !other.unattended)) continue
      const runtime = other.runtime
      other.runtime = null
      // Another conversation's cleanup must not fail this turn; a failed release
      // already discards the Harness process, and this turn starts a new one.
      await runtime.close().catch((error) => console.error('Harness session release failed', error))
    }
    live.runtime = await this.openSession(live, turn, this.createRuntime)
  }

  private async openSession(
    live: LiveConversation,
    turn: AbortController,
    createRuntime: RuntimeFactory,
  ): Promise<AgentRuntime | null> {
    const startup = new AbortController()
    const abort = () => startup.abort()
    turn.signal.addEventListener('abort', abort, { once: true })
    let runtime: AgentRuntime
    try {
      runtime = await createRuntime({
        signal: startup.signal,
        isActive: () => this.suspensions.size === 0 && !!live.turn && !live.turn.signal.aborted,
        conversation: live.view.conversation,
        onEvent: (event) => {
          if (
            live.turn &&
            (!live.turn.signal.aborted || event.type === 'change' || event.type === 'filing')
          )
            this.onEvent(live, event)
        },
        authorize: (operation, signal) => this.authorize(live, operation, signal),
      })
    } finally {
      turn.signal.removeEventListener('abort', abort)
    }
    if (!turn.signal.aborted) return runtime
    await runtime.close()
    return null
  }

  private async run(
    live: LiveConversation,
    text: string,
    context: AgentContext,
    history: AgentMessage[],
    turn: AbortController,
    options?: {
      scheduled?: ScheduledMessageMeta
    },
  ): Promise<TurnOutcome> {
    const submitted = live.view.messages.at(-1)!
    let outcome!: TurnOutcome
    try {
      await this.receiveAttachments(live, submitted, turn.signal)
      const memory = await this.memory.read(live.view.conversation.workspaceRoot)
      if (!turn.signal.aborted) {
        // A conversation keeps its Harness session across turns, so the model remembers
        // what it read. Only a new session needs the conversation replayed to it.
        if (options?.scheduled) {
          live.taskRuntime = await this.openSession(live, turn, this.createTaskRuntime)
          if (live.taskRuntime) {
            live.view.status = 'running'
            this.emit(live)
            await live.taskRuntime.prompt(
              assembleContext({ text, context, history, memory, fresh: true }),
              turn.signal,
            )
            if (!turn.signal.aborted) live.view.completedTurn = live.turnId
          }
        } else {
          const fresh = !live.runtime || live.runtime.closed || live.stale
          if (fresh) await this.startSession(live, turn)
          if (!turn.signal.aborted && live.runtime) {
            live.view.status = 'running'
            this.emit(live)
            const memorySeen = JSON.stringify(memory)
            const sendMemory = fresh || memorySeen !== live.memorySeen
            const prompt = assembleContext({
              text,
              context,
              history,
              memory: sendMemory ? memory : null,
              fresh,
              scheduledResults: live.taskResults,
            })
            live.taskResults = []
            // Memory squeezed out by a large request has not reached the session yet.
            if (sendMemory)
              live.memorySeen = [memory.user, memory.workspace].every((part) =>
                prompt.includes(part),
              )
                ? memorySeen
                : null
            await live.runtime.prompt(prompt, turn.signal)
            if (!turn.signal.aborted) live.view.completedTurn = live.turnId
          }
        }
      }
    } catch (error) {
      if (!turn.signal.aborted) {
        live.view.error = error instanceof Error ? error.message : 'Agent request failed'
        live.view.status = 'error'
      }
      // Closing drains MCP requests, including an approval wait. Release that
      // wait first or a disconnected harness can deadlock its own cleanup.
      turn.abort()
      live.permission?.('expired')
      // A scheduled run's session is closed below; the conversation's own is not its to close.
      if (!options?.scheduled) {
        const runtime = live.runtime
        live.runtime = null
        if (runtime) await runtime.close()
      }
    } finally {
      // An abort without a recorded error means the user stopped the turn (or the
      // workspace closed under it); leave a record of where it ended.
      const stopped = turn.signal.aborted && live.view.status !== 'error'
      if (stopped) {
        const id = `stopped:${live.turnId}`
        live.view.messages.push({
          id,
          role: 'tool',
          content: '',
          stopped: true,
          createdAt: Date.now(),
        })
        live.dirtyMessages.add(id)
      }
      live.permission?.('expired')
      live.permission = null
      live.view.permission = null
      for (const message of live.view.messages) {
        if (message.toolStatus === 'pending') {
          message.toolStatus = stopped ? 'cancelled' : 'failed'
          live.dirtyMessages.add(message.id)
        }
      }
      turn.abort()
      try {
        // The session outlives the turn unless the turn failed and closed it above.
        if (live.runtime?.closed) {
          await live.runtime.close()
          live.runtime = null
        }
        if (options?.scheduled) {
          const runtime = live.taskRuntime
          live.taskRuntime = null
          try {
            await runtime?.close()
          } finally {
            // The task's process has no later turn to stay warm for.
            if (this.createTaskRuntime !== this.createRuntime)
              await this.createTaskRuntime.close?.()
          }
        }
      } finally {
        const status: TurnOutcome['status'] = stopped
          ? 'stopped'
          : live.view.status === 'error'
            ? 'failed'
            : 'succeeded'
        outcome = { status, error: live.view.error }
        live.turn = null
        live.unattended = false
        live.view.allowChanges = false
        // The conversation's session did not see this run; its next turn is told the outcome.
        // A failed or stopped run has no final answer, only wherever its output broke off.
        if (options?.scheduled && live.runtime && status === 'succeeded') {
          const answer = live.view.messages
            .slice(live.view.messages.indexOf(submitted) + 1)
            .findLast((message) => message.role === 'assistant' && message.content)
          if (answer)
            live.taskResults = [
              ...live.taskResults,
              { name: options.scheduled.taskName, answer: answer.content },
            ].slice(-MAX_SCHEDULED_RESULTS)
        }
        if (live.view.status !== 'error') live.view.status = 'idle'
        this.emit(live, true)
        live.view.messages = live.view.messages.slice(-100)
      }
    }
    return outcome
  }

  private updateFiling(live: LiveConversation, batchId: string): void {
    const conversation = live.view.conversation
    const filing = this.store.filing(batchId, conversation.id, conversation.workspaceRoot)
    const changes = new Map(filing.changes.map((change) => [change.id, change]))
    for (const message of live.view.messages) {
      if (message.filing?.id === batchId) message.filing = filing
      if (message.change?.batchId === batchId) {
        const change = changes.get(message.change.id)
        if (change && message.change.undone !== change.undone) {
          message.change = change
          live.dirtyMessages.add(message.id)
        }
      }
    }
    const id = `filing:${batchId}`
    const message = live.view.messages.find((item) => item.id === id)
    if (message) message.filing = filing
    else
      live.view.messages.push({
        id,
        role: 'tool',
        content: '',
        filing,
        createdAt: filing.createdAt,
      })
    live.dirtyMessages.add(id)
  }

  private onEvent(live: LiveConversation, event: RuntimeEvent): void {
    if (event.type === 'filing') {
      this.updateFiling(live, event.batchId)
      this.emit(live, true)
      return
    }
    if (event.type === 'change' || event.type === 'plan') {
      const id = event.type === 'change' ? `change:${event.change.id}` : `plan:${live.turnId}`
      const index = live.view.messages.findIndex((item) => item.id === id)
      const message: AgentMessage = {
        id,
        role: 'tool',
        content: '',
        createdAt: index < 0 ? Date.now() : live.view.messages[index].createdAt,
        ...(event.type === 'change' ? { change: event.change } : { plan: event.entries }),
      }
      if (index === -1) live.view.messages.push(message)
      else live.view.messages[index] = message
      live.dirtyMessages.add(id)
      if (event.type === 'change' && event.change.batchId)
        this.updateFiling(live, event.change.batchId)
      this.emit(live, true)
      return
    }
    if (event.type === 'text' || event.type === 'thought') {
      let last = live.view.messages.at(-1)
      // Reasoning belongs above the reply it leads to; once that reply has text,
      // further reasoning starts the next reply.
      if (last?.role !== 'assistant' || (event.type === 'thought' && last.content)) {
        last = {
          id: randomUUID(),
          role: 'assistant',
          content: '',
          context: structuredClone(
            live.view.messages.filter((message) => message.role === 'user').at(-1)?.context,
          ),
          createdAt: Date.now(),
        }
        live.view.messages.push(last)
      }
      if (event.type === 'text') last.content += event.text
      else
        last.thought = {
          text: (last.thought?.text ?? '') + event.text,
          // The wall clock can step back mid-turn; stored durations must stay valid.
          durationMs: Math.max(0, Date.now() - last.createdAt),
        }
      live.dirtyMessages.add(last.id)
    } else {
      const id = `tool:${live.turnId}:${event.id}`
      const existing = live.view.messages.find((message) => message.id === id)
      live.dirtyMessages.add(id)
      if (existing) {
        existing.content = event.title
        existing.toolStatus = event.status
        if (event.activity) existing.toolActivity = { ...existing.toolActivity, ...event.activity }
      } else
        live.view.messages.push({
          id,
          role: 'tool',
          content: event.title,
          toolStatus: event.status,
          toolActivity: event.activity,
          createdAt: Date.now(),
        })
    }
    this.emit(live)
  }

  private authorize(
    live: LiveConversation,
    operation: AgentOperation,
    signal?: AbortSignal,
  ): Promise<boolean> {
    const result = live.permissionQueue.then(async () => {
      if (!live.turn || live.turn.signal.aborted || signal?.aborted) return false
      if (AGENT_OPERATIONS[operation.kind].allowRun && live.view.allowChanges) return true
      // Unattended scheduled runs never block waiting on a modal approval for unmanaged operations.
      if (live.unattended) return false
      if (live.approvalFailure) throw new ApprovalUnavailableError(live.approvalFailure)
      live.view.status = 'awaiting-permission'
      const approval: AgentApproval = {
        id: randomUUID(),
        operation,
        status: 'pending',
      }
      live.view.permission = approval
      live.view.messages.push({
        id: `approval:${approval.id}`,
        role: 'tool',
        content: '',
        approval,
        createdAt: Date.now(),
      })
      live.dirtyMessages.add(`approval:${approval.id}`)
      let cancelPermission!: () => void
      const decision = new Promise<ApprovalDecision>((resolve) => {
        live.permission = resolve
        cancelPermission = () => resolve('expired')
      })
      signal?.addEventListener('abort', cancelPermission, { once: true })
      const timeout = setTimeout(() => live.permission?.('timed-out'), APPROVAL_TIMEOUT_MS)
      try {
        this.emit(live, true)
        approval.status = await decision
        if (
          live.turn &&
          !live.turn.signal.aborted &&
          (approval.status === 'timed-out' || approval.status === 'expired')
        ) {
          // A missing decision is not a failed write to retry with a fresh card.
          live.approvalFailure = approval.status
          throw new ApprovalUnavailableError(approval.status)
        }
        return approval.status === 'allowed'
      } finally {
        clearTimeout(timeout)
        signal?.removeEventListener('abort', cancelPermission)
        if (approval.status === 'pending') approval.status = 'expired'
        live.dirtyMessages.add(`approval:${approval.id}`)
        live.permission?.('expired')
        live.permission = null
        live.view.permission = null
        if (live.turn && !live.turn.signal.aborted) live.view.status = 'running'
        this.emit(live, true)
      }
    })
    // Reject this request to its caller, but keep the serialization queue usable.
    live.permissionQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  respond(id: string, permissionId: string, allow: boolean, conversation = false): void {
    const live = this.live.get(id)
    if (!live || live.view.permission?.id !== permissionId)
      throw new Error('Permission request is no longer active')
    if (allow && conversation && AGENT_OPERATIONS[live.view.permission.operation.kind].allowRun)
      live.view.allowChanges = true
    live.permission?.(allow ? 'allowed' : 'declined')
  }

  async undo(id: string, changeIds: string[]): Promise<AgentView> {
    const messages = this.store.changeMessages(id, changeIds)
    if (
      messages.length !== new Set(changeIds).size ||
      messages.some((message) => message.change?.batchId)
    )
      throw new Error('AGENT_UNDO_UNAVAILABLE')
    return this.undoChanges(
      id,
      messages.map((message) => message.change!),
    )
  }

  async undoFiling(id: string, batchId: string): Promise<AgentView> {
    const view = this.open(id)
    const filing = this.store.filing(batchId, id, view.conversation.workspaceRoot)
    if (filing.state === 'applying') throw new Error('Stop the current turn before undoing changes')
    return this.undoChanges(id, filing.changes, batchId)
  }

  private async undoChanges(
    id: string,
    changes: AgentChange[],
    batchId?: string,
  ): Promise<AgentView> {
    this.assertAvailable()
    this.open(id)
    const live = this.live.get(id)!
    if (live.turn || live.completion)
      throw new Error('Stop the current turn before undoing changes')
    const undo = this.undoChange
    if (!undo) throw new Error('AGENT_UNDO_UNAVAILABLE')
    live.view.status = 'running'
    this.emit(live)
    const operation = async () => {
      // The session keeps running across an undo; the next turn carries the recorded
      // outcome, and the rules tell the model to re-read files before relying on them.
      for (const change of [...changes].reverse()) {
        // Even an already committed inverse may still need registry reconciliation.
        await undo(change.id, id, live.view.conversation.workspaceRoot)
        if (change.undone) continue
        change.undone = true
        const messageId = `change:${change.id}`
        let message = live.view.messages.find((item) => item.id === messageId)
        if (!message) {
          message = this.store.changeMessages(id, [change.id])[0] ?? {
            id: messageId,
            role: 'tool',
            content: '',
            createdAt: Date.now(),
          }
          live.view.messages.push(message)
        }
        message.change = change
        live.dirtyMessages.add(messageId)
        if (change.batchId) this.updateFiling(live, change.batchId)
        this.emit(live, true)
      }
    }
    await this.trackCompletion(
      live,
      operation().finally(() => {
        live.view.status = 'idle'
        // A failed callback can still have committed its inverse, and retries may skip every entry.
        if (batchId) this.updateFiling(live, batchId)
        this.emit(live, true)
      }),
    )
    return live.view
  }

  /** Keeping the session suits a user's stop; shutdown paths stop at once. */
  async cancel(
    id: string,
    approvalStatus: 'cancelled' | 'expired' = 'cancelled',
    keepSession = true,
  ): Promise<void> {
    const live = this.live.get(id)
    if (!live) return
    if (!live.turn) {
      await live.completion
      return
    }
    // A scheduled run still opening its session has no taskRuntime yet.
    const scheduled = live.unattended
    live.permission?.(approvalStatus)
    live.turn.abort()
    // Aborting asks the Harness to stop and keeps the session. An agent that ignores
    // cooperative session/cancel gets its session closed; conversation data stays in Melo.
    const completion = live.completion
    let grace: ReturnType<typeof setTimeout> | undefined
    const stopped =
      keepSession &&
      (await Promise.race([
        completion?.then(() => true),
        new Promise<boolean>((resolve) => (grace = setTimeout(resolve, CANCEL_GRACE_MS, false))),
      ]))
    clearTimeout(grace)
    if (!stopped) {
      // The turn's own cleanup releases a scheduled run's session once it is closed.
      if (scheduled) await live.taskRuntime?.close()
      else {
        await live.runtime?.close()
        live.runtime = null
      }
    }
    await live.completion
  }

  async suspend(reason = 'workspace'): Promise<void> {
    this.suspensions.add(reason)
    await Promise.all([...this.live.keys()].map((id) => this.cancel(id, 'expired', false)))
    await Promise.all(
      [...this.live.values()].map(async (live) => {
        await live.runtime?.close()
        live.runtime = null
        this.emit(live, true)
      }),
    )
    this.live.clear()
    try {
      if (this.createTaskRuntime !== this.createRuntime) await this.createTaskRuntime.close?.()
    } finally {
      await this.createRuntime.close?.()
    }
  }

  private emit(live: LiveConversation, persist = false): void {
    if (persist && live.publication) {
      clearTimeout(live.publication)
      live.publication = null
    }
    if (persist || Date.now() - live.lastPersisted > 250) {
      this.store.save(
        live.view.conversation,
        live.view.messages.filter((message) => live.dirtyMessages.has(message.id)),
      )
      live.dirtyMessages.clear()
      live.lastPersisted = Date.now()
    }
    // Approval, completion and cancellation are immediate. Coalesce streaming
    // snapshots before cloning/IPC, without delaying persistence error handling.
    if (persist) {
      this.publish(structuredClone(live.view))
    } else if (!live.publication) {
      live.publication = setTimeout(() => {
        live.publication = null
        this.publish(structuredClone(live.view))
      }, 32)
    }
  }
}
