import i18n from '../../i18n'

export function agentErrorText(code: string, fallback?: string): string {
  const key = `agent.errors.${code}`
  return i18n.exists(key) ? i18n.t(key) : fallback || code || i18n.t('agent.failed')
}
