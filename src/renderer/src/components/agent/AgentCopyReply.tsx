import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Icon } from '../Icon'

/** One copy action per turn, below everything the turn produced. */
export function AgentCopyReply({ text }: { text: string }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  return (
    <div className="agent-turn-actions">
      <button
        className="agent-quiet agent-copy"
        aria-label={t(copied ? 'agent.copied' : 'agent.copyReply')}
        title={t(copied ? 'agent.copied' : 'agent.copyReply')}
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => setCopied(true))
        }}
        onMouseLeave={() => setCopied(false)}
      >
        <Icon name={copied ? 'tick' : 'copy'} size={14} />
      </button>
    </div>
  )
}
