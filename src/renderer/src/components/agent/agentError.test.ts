import { describe, expect, it } from 'vitest'
import { agentErrorNeedsSettings } from './agentError'

describe('agentErrorNeedsSettings', () => {
  it('offers connection settings only where they fix the failure', () => {
    for (const code of [
      'AGENT_SIGN_IN_REQUIRED',
      'AGENT_API_AUTH_FAILED',
      'AGENT_API_MODEL_INVALID',
      'spawn claude ENOENT',
    ])
      expect(agentErrorNeedsSettings(code), code).toBe(true)
    for (const code of [
      'AGENT_API_RATE_LIMITED',
      'AGENT_API_TIMEOUT',
      'AGENT_API_PAYMENT_REQUIRED',
      'AGENT_HISTORY_BUSY',
    ])
      expect(agentErrorNeedsSettings(code), code).toBe(false)
  })
})
