import { useState } from 'react'
import { useAtomValue } from 'jotai'
import type { AgentProvider } from '@shared/types/agent'
import { agentSetupAtom } from '../../store/agent'
import {
  AgentConnectionSettings,
  type ConnectionDraft,
  type AgentSettingsProps,
} from './AgentConnectionSettings'
import { AgentDataSettings } from './AgentDataSettings'

export function AgentSettings(props: AgentSettingsProps) {
  const setup = useAtomValue(agentSetupAtom)!
  const provider = setup.configuration.provider
  // Unsaved credentials live only as long as this settings pane.
  const [drafts, setDrafts] = useState<Partial<Record<AgentProvider, ConnectionDraft>>>({})
  return (
    <div className="agent-settings">
      <AgentConnectionSettings
        {...props}
        key={provider}
        setup={setup}
        draft={drafts[provider]}
        onDraftChange={(draft) => setDrafts((current) => ({ ...current, [provider]: draft }))}
      />
      <AgentDataSettings
        cleanupPending={!!setup.historyCleanupPending}
        busy={!!props.disabled}
        onBusyChange={props.onBusyChange}
      />
    </div>
  )
}
