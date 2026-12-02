import { agentTool, AGENT_TOOLS } from '@shared/agentCapabilities'
import type { AgentMessage } from '@shared/types/agent'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from '../Icon'
import { NativePermissionDetail } from './AgentPermission'

type SummaryKind = 'read' | 'search' | 'edit' | 'other'
const SUMMARY_ORDER: SummaryKind[] = ['read', 'search', 'edit', 'other']
const SEARCH_TOOLS = new Set<string>([AGENT_TOOLS.search.name, AGENT_TOOLS.searchHistory.name])

function summaryKind(message: AgentMessage): SummaryKind {
  switch (message.toolActivity?.kind) {
    case 'read':
    case 'fetch':
      return 'read'
    case 'search':
      return 'search'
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

export function AgentActivity({
  messages,
  active,
  waiting = false,
}: {
  messages: AgentMessage[]
  active: boolean
  /** The run is paused on a confirmation card below the trace. */
  waiting?: boolean
}) {
  const { t } = useTranslation()
  // Follows the run: open while the agent works, folds to one summary line when it finishes.
  const [open, setOpen] = useState(active)
  useEffect(() => setOpen(active), [active])
  const label = (message: AgentMessage) =>
    agentTool(message.content) || message.content === 'network_fallback'
      ? t(`agent.tools.${message.content}`)
      : t(`agent.activityKinds.${message.toolActivity?.kind ?? 'other'}`)
  const target = (message: AgentMessage) => message.toolActivity?.target?.split(/[\\/]/).pop()
  const current = active
    ? messages.findLast((message) => message.toolStatus === 'pending')
    : undefined
  const counts = new Map<SummaryKind, number>()
  for (const message of messages)
    if (!message.approval && message.toolStatus !== 'failed' && message.toolStatus !== 'cancelled')
      counts.set(summaryKind(message), (counts.get(summaryKind(message)) ?? 0) + 1)
  const failed = messages.filter((message) => message.toolStatus === 'failed').length
  const summary = [
    ...SUMMARY_ORDER.flatMap((kind) =>
      counts.get(kind) ? [t(`agent.activitySummary.${kind}`, { count: counts.get(kind) })] : [],
    ),
    ...(failed ? [t('agent.activitySummary.failed', { count: failed })] : []),
  ].join(t('agent.activitySummary.separator'))
  return (
    <div className="agent-activity" data-active={active || undefined}>
      <button className="agent-activity-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="sparkle" size={14} />
        <span role="status" className={active && !waiting ? 'agent-shimmer' : undefined}>
          {active
            ? waiting
              ? t('agent.waitingForYou')
              : current
                ? [label(current), target(current)].filter(Boolean).join(' ')
                : t('agent.activityWorking')
            : summary || t('agent.activityDetails')}
        </span>
        <Icon name="chev" size={12} />
      </button>
      {/* Kept mounted while folded so command details stay in the transcript. */}
      <div className="agent-activity-trace" hidden={!open}>
        {messages.map((message) => {
          const approval = message.approval
          const row = (
            <>
              <span className="agent-tool-label">
                {approval
                  ? t(
                      `agent.nativeApproval.${approval.status === 'pending' ? 'expired' : approval.status}`,
                    )
                  : label(message)}
              </span>
              {message.toolActivity?.target && (
                <span className="agent-tool-target" title={message.toolActivity.target}>
                  {target(message)}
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
