import { useTranslation } from 'react-i18next'
import type { AgentChange, AgentMessage, AgentPlanEntry } from '@shared/types/agent'
import { Icon } from '../Icon'
import { FileThumbnail } from '../ui/FileThumbnail'

export function AgentPlan({ entries, active }: { entries: AgentPlanEntry[]; active: boolean }) {
  return (
    <ol className="agent-plan" data-active={active || undefined}>
      {entries.map((entry, index) => (
        <li key={index} data-status={entry.status}>
          <span className="agent-plan-marker">
            {entry.status === 'completed' ? <Icon name="tick" size={12} /> : index + 1}
          </span>
          <span className="agent-plan-label">{entry.content}</span>
        </li>
      ))}
    </ol>
  )
}

export function AgentChanges({
  messages,
  disabled,
  onUndo,
  onOpenFile,
}: {
  messages: AgentMessage[]
  disabled: boolean
  onUndo(ids: string[]): void
  onOpenFile(path: string): void
}) {
  const { t } = useTranslation()
  const changes = messages.flatMap((message) =>
    message.change && message.change.kind !== 'import' ? [message.change] : [],
  )
  const pending = changes.filter((change) => !change.undone)
  const single = changes.length === 1
  const trashed = changes.every((change) => change.kind === 'trash')
  const folder = (path: string) =>
    path.split('/').slice(0, -1).join('/') || t('agent.workspaceRoot')
  const caption = (change: AgentChange) =>
    change.undone
      ? t(change.kind === 'trash' ? 'agent.restored' : 'agent.undone')
      : change.kind === 'move' && change.source
        ? `${folder(change.source)} → ${folder(change.path)}`
        : change.kind === 'create-note' || change.kind === 'edit'
          ? `${t(`agent.changeStatus.${change.kind}`)} · ${folder(change.path)}`
          : t(`agent.changeStatus.${change.kind}`)
  const undoLabel = (change?: AgentChange) =>
    t(
      (change ? change.kind === 'trash' : trashed)
        ? change || pending.length === 1
          ? 'agent.restore'
          : 'agent.restoreAll'
        : change || pending.length === 1
          ? 'agent.undo'
          : 'agent.undoAll',
    )
  const undoAll = !!pending.length && (
    <button
      className="agent-quiet agent-change-undo"
      disabled={disabled}
      onClick={() => onUndo(pending.map((change) => change.id))}
    >
      {undoLabel()}
    </button>
  )
  if (!changes.length) return null
  return (
    <div
      className="agent-filing-result agent-changes"
      aria-label={t('agent.changes')}
      data-undone={!pending.length || undefined}
    >
      {!single && (
        <div className="agent-filing-head">
          <span role="status">
            {t(
              !pending.length
                ? trashed
                  ? 'agent.restored'
                  : 'agent.undone'
                : trashed
                  ? 'agent.trashedCount'
                  : 'agent.changeCount',
              { count: trashed && pending.length ? pending.length : changes.length },
            )}
          </span>
          {undoAll}
        </div>
      )}
      {changes.map((change) => (
        <div className="agent-filing-row" key={change.id} data-undone={change.undone || undefined}>
          {change.kind === 'create-folder' || change.kind === 'smart-folder' ? (
            <span className="agent-filing-folder">
              <Icon name="folder" size={20} />
            </span>
          ) : (
            <FileThumbnail name={change.path.split('/').pop()!} />
          )}
          <div className="agent-filing-meta">
            {change.kind === 'trash' ||
            change.kind === 'create-folder' ||
            change.kind === 'smart-folder' ||
            change.undone ? (
              <strong title={change.path}>{change.path.split('/').pop()}</strong>
            ) : (
              <button title={change.path} onClick={() => onOpenFile(change.path)}>
                {change.path.split('/').pop()}
              </button>
            )}
            <span
              title={
                change.kind === 'move'
                  ? t('agent.movedPath', { from: change.source, to: change.path })
                  : change.path
              }
            >
              {caption(change)}
            </span>
          </div>
          {single
            ? undoAll
            : pending.length > 1 &&
              !change.undone && (
                <button
                  className="agent-quiet agent-change-row-undo"
                  disabled={disabled}
                  onClick={() => onUndo([change.id])}
                >
                  {undoLabel(change)}
                </button>
              )}
        </div>
      ))}
    </div>
  )
}
