import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentThought as Thought } from '@shared/types/agent'
import { Icon } from '../Icon'

/** The model's reasoning above its reply: one folded line, the raw text one click away. */
export function AgentThought({ thought, active }: { thought: Thought; active: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <div className="agent-activity agent-thought" data-active={active || undefined}>
      <button className="agent-activity-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="lightbulb" size={14} />
        <span className={active ? 'agent-shimmer' : undefined}>
          {active
            ? t('agent.thinking')
            : t('agent.thoughtFor', { count: Math.max(1, Math.round(thought.durationMs / 1000)) })}
        </span>
        <Icon name="chev" size={12} />
      </button>
      {open && (
        <div className="agent-activity-trace">
          <p className="agent-thought-text">{thought.text.trim()}</p>
        </div>
      )}
    </div>
  )
}
