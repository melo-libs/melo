import type { AgentOperation } from '../../shared/agentCapabilities'
import type { AgentToolActivity } from '../../shared/agentActivity'
import type { AgentChange, AgentPlanEntry, AgentConversation } from '../../shared/types/agent'

export type RuntimeEvent =
  | { type: 'filing'; batchId: string }
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'change'; change: AgentChange }
  | { type: 'plan'; entries: AgentPlanEntry[] }
  | {
      type: 'tool'
      id: string
      title: string
      status: 'pending' | 'completed' | 'failed'
      activity?: AgentToolActivity
    }

/** One Harness session, kept for a conversation across turns until it is closed. */
export interface AgentRuntime {
  /** Aborting the signal asks the Harness to stop this turn; the session stays usable. */
  prompt(text: string, signal: AbortSignal): Promise<void>
  close(): Promise<void>
  /** The Harness process went away underneath the session. */
  readonly closed: boolean
}

export interface RuntimeRequest {
  /** Cancels session startup only; each turn passes its own signal to prompt. */
  signal: AbortSignal
  isActive(): boolean
  conversation: AgentConversation
  onEvent(event: RuntimeEvent): void
  authorize(operation: AgentOperation, signal?: AbortSignal): Promise<boolean>
}

export interface RuntimeFactory {
  (request: RuntimeRequest): Promise<AgentRuntime>
  prepare?(conversation: AgentConversation): Promise<void>
  close?(): Promise<void>
}
