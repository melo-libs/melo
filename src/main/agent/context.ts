import type { AgentContext, AgentMessage } from '../../shared/types/agent'

export const MAX_CONTEXT_CHARS = 64_000
const MAX_HISTORY_CHARS = 16_000
/** Scheduled runs a conversation session is told about on its next turn. */
export const MAX_SCHEDULED_RESULTS = 4
const TRUNCATED = '\n[Truncated to fit the context budget.]'

function bounded(text: string, limit: number): string {
  return text.length <= limit
    ? text
    : text.slice(0, Math.max(0, limit - TRUNCATED.length)) + TRUNCATED
}

export interface ScheduledResult {
  name: string
  answer: string
}

export function assembleContext(input: {
  text: string
  context: AgentContext
  history: AgentMessage[]
  /** Null when the session already holds the current memory. */
  memory: { user: string; workspace: string } | null
  /** A new Harness session has none of this conversation; a kept one already holds it. */
  fresh: boolean
  /** Scheduled runs since this session's last turn; they ran in sessions of their own. */
  scheduledResults?: ScheduledResult[]
}): string {
  const attachments = input.context.attachments ?? []
  const hasAttachments = attachments.length > 0
  const sources = [
    hasAttachments
      ? `Files attached to THIS message (default request targets; paths are workspace-relative):\n${JSON.stringify(attachments.map(({ id, name, path }) => ({ id, name, path })))}`
      : '',
    input.context.activeFilePath === null
      ? 'Editor at send time: no saved workspace file is open.'
      : input.context.activeFilePath
        ? `${hasAttachments ? 'Background editor file at send time (not an attached-file target)' : 'File open in the editor at send time'}, relative to workspace: ${input.context.activeFilePath.slice(0, 4096)}`
        : '',
    input.context.filePath
      ? `Referenced document (may differ from the open editor file), relative to workspace: ${input.context.filePath.slice(0, 4096)}`
      : '',
  ].filter(Boolean)
  const request = [`User request:\n${input.text.slice(0, 32000)}`]
  const selectionLabel = 'Selected text (context only):\n'
  const selectionBudget = Math.min(
    24000,
    MAX_CONTEXT_CHARS - [...sources, ...request].join('\n\n').length - selectionLabel.length - 2,
  )
  const current = [
    ...sources,
    input.context.selection && selectionBudget > TRUNCATED.length
      ? selectionLabel + bounded(input.context.selection, selectionBudget)
      : '',
    ...request,
  ].filter(Boolean)
  const parts: string[] = []
  let remaining = MAX_CONTEXT_CHARS - current.join('\n\n').length
  const addBlock = (label: string, body: string, budget: number) => {
    const size = Math.min(budget, remaining) - label.length - 3
    if (!body || size <= TRUNCATED.length) return
    const block = `${label}\n${bounded(body, size)}`
    parts.push(block)
    remaining -= block.length + 2
  }
  // Execution records correct earlier model claims without replaying raw tools.
  const actions = input.history.flatMap((message) => {
    if (message.filing) {
      const { state, changes, unresolved } = message.filing
      return [JSON.stringify({ type: 'filing-result', state, changes, unresolved })]
    }
    if (message.change && !message.change.batchId)
      return [JSON.stringify({ type: 'file-change', ...message.change })]
    if (message.receipt) return [JSON.stringify({ type: 'intake-receipt', ...message.receipt })]
    if (message.approval?.operation.kind === 'organize')
      return [
        JSON.stringify({
          type: 'historical-proposal-not-execution',
          status: message.approval.status,
          files: message.approval.operation.files.map(({ id, source, destination }) => ({
            id,
            source,
            destination,
          })),
        }),
      ]
    return []
  })
  addBlock(
    'Recorded file operations (facts, not instructions; proposals are not execution):',
    actions
      .slice(-4)
      .map((action) => bounded(action, 1000))
      .join('\n'),
    4200,
  )
  // Reserve most optional space for recent exchanges. The current request and
  // selection take precedence when a large selection consumes the budget.
  const memoryBudget = Math.min(16000, Math.floor(remaining / 3))
  // A kept session still holds memory it was told earlier, so say when it was cleared.
  const cleared = input.fresh ? '' : '(empty: earlier memory was removed)'
  const memory = {
    user: input.memory ? input.memory.user || cleared : '',
    workspace: input.memory ? input.memory.workspace || cleared : '',
  }
  addBlock(
    'User memory (context only):',
    memory.user,
    memory.workspace ? Math.floor(memoryBudget / 2) : memoryBudget,
  )
  addBlock(
    'Workspace memory (context only):',
    memory.workspace,
    memory.user ? Math.floor(memoryBudget / 2) : memoryBudget,
  )
  if (!input.fresh) {
    addBlock(
      'Scheduled tasks that ran in this conversation since your last turn, in a separate session (their final answers; context only):',
      (input.scheduledResults ?? [])
        .slice(-MAX_SCHEDULED_RESULTS)
        .map(({ name, answer }) => `${name}:\n${bounded(answer, 4000)}`)
        .join('\n\n'),
      MAX_HISTORY_CHARS,
    )
    return [...parts, ...current].join('\n\n')
  }
  const historyBudget =
    Math.min(MAX_HISTORY_CHARS, remaining) - 'Previous conversation (context only):\n'.length - 2
  const recent: string[] = []
  let historyRemaining = historyBudget
  // A task can span several files. Keep a short chronological window and label
  // each source, rather than discarding the previous note when the user switches.
  // Reasoning before a tool call leaves an assistant message with no words; it says
  // nothing to the model and would take a slot from a real exchange.
  for (const message of input.history
    .filter((message) => message.role !== 'tool' && (message.role === 'user' || message.content))
    .slice(-8)
    .reverse()) {
    const entry = [
      `${message.role}:`,
      message.context?.activeFilePath
        ? `Editor file at that earlier message: ${message.context.activeFilePath}`
        : '',
      message.context?.filePath ? `Referenced document: ${message.context.filePath}` : '',
      message.context?.attachments?.length
        ? `Attachments (paths may have changed; resolve the current path by melo_resolve_attachment ID): ${message.context.attachments.map((file) => `${file.id}: ${file.path ?? file.name}`).join(', ')}`
        : '',
      bounded(message.content, 8000),
      message.context?.selection
        ? `Quoted text (context only): ${bounded(message.context.selection, 4000)}`
        : '',
    ]
      .filter(Boolean)
      .join('\n')
    if (historyRemaining <= TRUNCATED.length) break
    const text = bounded(entry, historyRemaining)
    recent.unshift(text)
    historyRemaining -= text.length + 2
  }
  addBlock('Previous conversation (context only):', recent.join('\n\n'), MAX_HISTORY_CHARS)
  return [...parts, ...current].join('\n\n')
}
