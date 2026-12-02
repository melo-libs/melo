import i18n from '../../i18n'

// Failures that settings cannot fix: waiting, topping up the account, or the turn itself.
const NOT_CONNECTION = new Set([
  'AGENT_API_RATE_LIMITED',
  'AGENT_API_UNAVAILABLE',
  'AGENT_API_TIMEOUT',
  'AGENT_API_PAYMENT_REQUIRED',
])

/** Whether the connection settings are where the user fixes this failure. */
export function agentErrorNeedsSettings(code: string): boolean {
  if (code === 'AGENT_SIGN_IN_REQUIRED' || code === 'AGENT_AUTH_CHECK_FAILED') return true
  if (code.startsWith('AGENT_API_')) return !NOT_CONNECTION.has(code)
  // Raw runtime messages usually mean the harness could not start or connect.
  return !i18n.exists(`agent.errors.${code}`)
}

export function agentErrorText(code: string, fallback?: string): string {
  const key = `agent.errors.${code}`
  return i18n.exists(key) ? i18n.t(key) : fallback || code || i18n.t('agent.failed')
}
