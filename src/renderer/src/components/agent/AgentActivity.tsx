import { agentTool, AGENT_TOOLS } from '@shared/agentCapabilities'
import { WORKSPACE_ROOT_TARGET } from '@shared/agentActivity'
import type { AgentMessage } from '@shared/types/agent'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from '../Icon'
import { NativePermissionDetail } from './AgentPermission'

type SummaryKind = 'read' | 'browse' | 'search' | 'command' | 'edit' | 'other'
const SUMMARY_ORDER: SummaryKind[] = ['read', 'browse', 'search', 'command', 'edit', 'other']
const SEARCH_TOOLS = new Set<string>([AGENT_TOOLS.search.name, AGENT_TOOLS.searchHistory.name])

function summaryKind(message: AgentMessage): SummaryKind {
  if (message.content === AGENT_TOOLS.listFiles.name) return 'browse'
  switch (message.toolActivity?.kind) {
    case 'read':
    case 'fetch':
      return 'read'
    case 'search':
      return 'search'
    case 'execute':
      return 'command'
    case 'edit':
    case 'delete':
    case 'move':
      return 'edit'
  }
  if (SEARCH_TOOLS.has(message.content)) return 'search'
  const tool = agentTool(message.content)
  if (!tool) return 'other'
  return tool.readOnly ? 'read' : 'edit'
}

const fileName = (path: string) => path.split(/[\\/]/).pop()

const isThought = (message: AgentMessage) => message.role === 'assistant' && !!message.thought

/** Steps that read as one line when they run back to back: "Browse Inbox, Projects". */
function groupKey(message: AgentMessage) {
  // Reasoning split only by hidden events is still one train of thought.
  if (isThought(message)) return 'thought'
  if (message.approval || message.toolStatus !== 'completed') return
  if (message.content === AGENT_TOOLS.listFiles.name || SEARCH_TOOLS.has(message.content))
    return message.content
  if (message.toolActivity?.kind === 'read' && !agentTool(message.content)) return 'read'
  return message.content === AGENT_TOOLS.readDocument.name ? 'read' : undefined
}

/** The first sentence stands in for the whole thought until it is opened. */
// Latin stops only end a sentence before a space, so "report.pdf" stays whole.
const firstSentence = (text: string) => text.trim().split(/(?<=[。！？])|(?<=[.!?])\s+|\n/)[0]

/** Wall-clock span of the turn's process: from the first step to the end of the last one. */
function processSeconds(messages: AgentMessage[]) {
  const start = messages[0].createdAt
  const end = Math.max(
    ...messages.map((message) => message.createdAt + (message.thought?.durationMs ?? 0)),
  )
  return Math.max(1, Math.round((end - start) / 1000))
}

function groupSteps(messages: AgentMessage[]) {
  const groups: AgentMessage[][] = []
  for (const message of messages) {
    const last = groups.at(-1)
    const key = groupKey(message)
    if (last && key && groupKey(last[0]) === key) last.push(message)
    else groups.push([message])
  }
  return groups
}

export function AgentActivity({
  messages,
  active,
  waiting = false,
  stepsDone,
}: {
  messages: AgentMessage[]
  active: boolean
  /** The run is paused on a confirmation card below the trace. */
  waiting?: boolean
  /** Plan steps all finished in this turn; the summary says so instead of a row of its own. */
  stepsDone?: number
}) {
  const { t } = useTranslation()
  // Follows the run: open while the agent works, folds to one summary line when it finishes.
  const [open, setOpen] = useState(active)
  useEffect(() => setOpen(active), [active])
  const label = (message: AgentMessage) =>
    agentTool(message.content) || message.content === 'network_fallback'
      ? t(`agent.tools.${message.content}`)
      : t(`agent.activityKinds.${message.toolActivity?.kind ?? 'other'}`)
  /** The step in the user's terms: a verb and what it acted on, falling back to the tool's name. */
  const describe = (message: AgentMessage): { verb: string; object?: string } => {
    const { target, detail } = message.toolActivity ?? {}
    if (message.toolActivity?.kind === 'read' && target && !agentTool(message.content))
      return { verb: t('agent.activityVerbs.read'), object: fileName(target) }
    if (message.content === AGENT_TOOLS.listFiles.name && target)
      return {
        verb: t('agent.activityVerbs.browse'),
        // Folders keep their path: "融资" alone does not say where it lives.
        object: target === WORKSPACE_ROOT_TARGET ? t('agent.workspaceRoot') : target,
      }
    if (SEARCH_TOOLS.has(message.content) && detail)
      return { verb: t('agent.activityVerbs.search'), object: `“${detail}”` }
    // Without a stated purpose (Codex, older records) the command itself is the best object.
    if (message.toolActivity?.kind === 'execute' && (detail || message.content))
      return {
        verb: t('agent.activityVerbs.execute'),
        object: detail ?? message.content.split('\n')[0],
      }
    return { verb: label(message), object: target && fileName(target) }
  }
  const headline = (message: AgentMessage) => {
    const { verb, object } = describe(message)
    return [verb, object].filter(Boolean).join(' ')
  }
  const last = messages.at(-1)
  // Streaming reasoning with nothing said yet: the model is thinking right now.
  const thinking = active && last && isThought(last) && !last.content
  const current =
    active && !thinking
      ? messages.findLast((message) => message.toolStatus === 'pending')
      : undefined
  const steps = messages.filter((message) => !isThought(message))
  const seconds = processSeconds(messages)
  const worked = steps.length
    ? t('agent.workedFor', { count: seconds })
    : t('agent.thoughtFor', { count: seconds })
  const counts = new Map<SummaryKind, number>()
  for (const message of steps)
    if (!message.approval && message.toolStatus !== 'failed' && message.toolStatus !== 'cancelled')
      counts.set(summaryKind(message), (counts.get(summaryKind(message)) ?? 0) + 1)
  const failed = steps.filter((message) => message.toolStatus === 'failed').length
  const counted = [
    ...SUMMARY_ORDER.flatMap((kind) =>
      counts.get(kind) ? [t(`agent.activitySummary.${kind}`, { count: counts.get(kind) })] : [],
    ),
    ...(failed ? [t('agent.activitySummary.failed', { count: failed })] : []),
  ]
  const separator = t('agent.activitySummary.separator')
  // Folded, the line keeps to the time plus what the user must know: steps finished, steps
  // failed. What was browsed or run is in the trace and the tooltip.
  const folded = [
    counted.length ? worked : steps.length ? t('agent.activityDetails') : worked,
    ...(stepsDone ? [t('agent.activitySummary.steps', { count: stepsDone })] : []),
    ...(failed ? [t('agent.activitySummary.failed', { count: failed })] : []),
  ].join(separator)
  return (
    <div className="agent-activity" data-active={active || undefined}>
      <button
        className="agent-activity-head"
        aria-expanded={open}
        title={active ? undefined : counted.join(separator) || undefined}
        onClick={() => setOpen(!open)}
      >
        <span role="status" className={active && !waiting ? 'agent-shimmer' : undefined}>
          {active
            ? waiting
              ? t('agent.waitingForYou')
              : thinking
                ? t('agent.thinking')
                : current
                  ? headline(current)
                  : t('agent.activityWorking')
            : folded}
        </span>
        <Icon name="chev" size={12} />
      </button>
      {/* Kept mounted while folded so command details stay in the transcript. */}
      <div className="agent-activity-trace" hidden={!open}>
        {groupSteps(messages).map((group) => {
          const message = group[0]
          if (isThought(message)) {
            const text = group.map((step) => step.thought!.text.trim()).join('\n\n')
            return (
              <details className="agent-tool agent-tool-thought" key={message.id}>
                <summary>
                  <span className="agent-tool-label">{t('agent.activityVerbs.think')}</span>
                  <span className="agent-tool-target">{firstSentence(text)}</span>
                </summary>
                <p className="agent-thought-text">{text}</p>
              </details>
            )
          }
          const approval = message.approval
          const { verb, object } = describe(message)
          const objects =
            group.length > 1
              ? group.map((step) => describe(step).object ?? '').filter(Boolean)
              : object
                ? [object]
                : []
          const row = (
            <>
              <span className="agent-tool-label">
                {approval
                  ? t(
                      `agent.nativeApproval.${approval.status === 'pending' ? 'expired' : approval.status}`,
                    )
                  : verb}
              </span>
              {objects.length > 0 && (
                <span
                  className="agent-tool-target"
                  title={group.length > 1 ? objects.join('\n') : message.toolActivity?.target}
                >
                  {objects.join(t('agent.activitySummary.separator'))}
                </span>
              )}
              {!approval && message.toolStatus === 'failed' && (
                <span className="agent-tool-note">{t('agent.activityAttemptFailed')}</span>
              )}
              {!approval && message.toolStatus === 'cancelled' && (
                <span className="agent-tool-note">{t('agent.activityCancelled')}</span>
              )}
              {!approval && message.toolStatus === 'pending' && !active && (
                <span className="agent-tool-note">{t('agent.activityEnded')}</span>
              )}
            </>
          )
          const native = approval?.operation.kind === 'native' ? approval.operation : undefined
          // Melo tools are fully described by their label; anything else (shell commands,
          // provider tools) keeps its raw text one click away.
          const raw =
            !approval &&
            !agentTool(message.content) &&
            message.content !== 'network_fallback' &&
            message.content
          return native || raw ? (
            <details
              className="agent-tool"
              key={message.id}
              data-status={message.toolStatus}
              data-current={message === current || undefined}
            >
              <summary>{row}</summary>
              {native ? (
                <NativePermissionDetail detail={native.detail} access={native.access} expanded />
              ) : (
                <pre>{message.content}</pre>
              )}
            </details>
          ) : (
            <div
              className="agent-tool"
              key={message.id}
              data-status={message.toolStatus}
              data-current={message === current || undefined}
            >
              {row}
            </div>
          )
        })}
      </div>
    </div>
  )
}
