import { useTranslation } from 'react-i18next'
import { Icon } from '../Icon'

export function AgentQueued({
  text,
  held,
  disabled,
  onSend,
  onEdit,
  onRemove,
}: {
  text: string
  /** The turn was stopped or failed, so the message waits for an explicit send. */
  held: boolean
  disabled: boolean
  onSend(): void
  onEdit(): void
  onRemove(): void
}) {
  const { t } = useTranslation()
  return (
    <div className="agent-queued" role="status" data-held={held || undefined}>
      <span className="agent-queued-label">
        {t(held ? 'agent.queue.held' : 'agent.queue.waiting')}
      </span>
      <p className="agent-queued-text" title={text}>
        {text}
      </p>
      <div className="agent-queued-actions">
        {held && (
          <button className="agent-quiet" disabled={disabled} onClick={onSend}>
            {t('agent.queue.sendNow')}
          </button>
        )}
        <button className="agent-quiet" onClick={onEdit}>
          {t('agent.queue.edit')}
        </button>
        <button className="agent-quiet" aria-label={t('agent.queue.remove')} onClick={onRemove}>
          <Icon name="x" size={12} />
        </button>
      </div>
    </div>
  )
}
