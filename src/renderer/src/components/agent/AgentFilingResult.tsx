import { useTranslation } from 'react-i18next'
import type { AgentFiling } from '@shared/types/agent'
import { FileThumbnail } from '../ui/FileThumbnail'
import { Icon } from '../Icon'

/** Rows beyond this fold behind a "more" toggle so a large batch stays one glance. */
const VISIBLE_ROWS = 3

const baseName = (path: string) => path.split('/').pop()!
const folderOf = (path: string) => path.split('/').slice(0, -1).join('/')

export function AgentFilingResult({
  filing,
  disabled,
  onUndo,
  onOpenFile,
}: {
  filing: AgentFiling
  disabled: boolean
  onUndo(): void
  onOpenFile(path: string): void
}) {
  const { t } = useTranslation()
  const pending = filing.changes.filter((change) => !change.undone)
  const unresolved = filing.unresolved.length > 0
  const undone = filing.changes.length > 0 && !pending.length && !unresolved
  const partial = !undone && pending.length < filing.changes.length
  const moved = filing.changes.filter((change) => change.kind === 'move').length
  const single = filing.changes.length === 1 && filing.state === 'completed' && !unresolved
  const folder = (path: string) => folderOf(path) || t('agent.workspaceRoot')
  // A single settled move is fully described by its row; anything else needs a status line.
  const status = single
    ? undefined
    : filing.state === 'applying'
      ? 'applying'
      : unresolved
        ? 'unresolved'
        : undone
          ? 'undone'
          : partial
            ? 'partiallyUndone'
            : filing.state === 'failed'
              ? 'failed'
              : 'completed'
  const undo = !!pending.length && (
    <button
      className="agent-quiet agent-filing-undo"
      disabled={disabled || filing.state === 'applying'}
      onClick={onUndo}
    >
      {t(
        unresolved
          ? 'agent.organization.undoConfirmed'
          : single
            ? 'agent.undo'
            : 'agent.organization.undoAll',
      )}
    </button>
  )
  const row = (change: AgentFiling['changes'][number]) => (
    <div className="agent-filing-row" key={change.id} data-undone={change.undone || undefined}>
      {change.kind === 'create-folder' ? (
        <span className="agent-filing-folder">
          <Icon name="folder" size={20} />
        </span>
      ) : (
        <FileThumbnail name={baseName(change.path)} />
      )}
      <div className="agent-filing-meta">
        {change.undone || change.kind === 'create-folder' ? (
          <strong title={change.path}>{baseName(change.path)}</strong>
        ) : (
          <button title={change.path} onClick={() => onOpenFile(change.path)}>
            {baseName(change.path)}
          </button>
        )}
        <span title={change.source ? `${change.source} → ${change.path}` : change.path}>
          {change.undone
            ? t('agent.undone')
            : change.kind === 'move' && change.source
              ? `${folder(change.source)} → ${folder(change.path)}`
              : t(`agent.changeStatus.${change.kind}`)}
        </span>
      </div>
      {single && undo}
    </div>
  )
  return (
    <div className="agent-filing-result" data-undone={undone || undefined}>
      {status && (
        <div className="agent-filing-head">
          <span role="status">
            {t(`agent.organization.${status}`, {
              count: unresolved ? filing.unresolved.length : moved,
              total: filing.fileCount,
            })}
          </span>
          {undo}
        </div>
      )}
      {filing.changes.slice(0, VISIBLE_ROWS).map(row)}
      {filing.changes.length > VISIBLE_ROWS && (
        <details className="agent-filing-more">
          <summary>
            {t('agent.organization.showMore', { count: filing.changes.length - VISIBLE_ROWS })}
            <Icon name="chev" size={12} />
          </summary>
          {filing.changes.slice(VISIBLE_ROWS).map(row)}
        </details>
      )}
      {unresolved && (
        <div className="agent-filing-unresolved">
          <p>{t('agent.organization.unresolvedHelp')}</p>
          {filing.unresolved.map((change) => (
            <div className="agent-change-row" key={change.id}>
              <Icon name="info" size={18} />
              <div className="agent-change-description">
                <span className="agent-change-name">{baseName(change.path)}</span>
                <span>{change.source ? `${change.source} → ${change.path}` : change.path}</span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
