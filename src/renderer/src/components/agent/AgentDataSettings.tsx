import { useId, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { useTranslation } from 'react-i18next'
import { agentCommand } from '../../store/agent'
import { Button } from '../ui/Button'
import { toast } from '../Toaster'
import { agentErrorText } from './agentError'
import { AgentImageStorage } from './AgentImageStorage'

const clearActions = {
  images: 'clear-images',
  history: 'clear-history',
  cleanup: 'retry-history-cleanup',
} as const
type DataKind = keyof typeof clearActions

export function AgentDataSettings({
  busy,
  cleanupPending,
  onBusyChange,
}: {
  cleanupPending: boolean
  busy: boolean
  onBusyChange(busy: boolean): void
}) {
  const { t } = useTranslation()
  const [confirmClear, setConfirmClear] = useState(false)
  const [error, setError] = useState<{ operation: DataKind; message: string } | null>(null)
  const confirmationId = useId()
  async function clear(operation: DataKind) {
    onBusyChange(true)
    setError(null)
    try {
      const result = await agentCommand({ action: clearActions[operation] })
      if (operation === 'history') {
        setConfirmClear(false)
        if (!result.historyCleanupPending) toast(t('agent.historyCleared'))
      } else if (operation === 'cleanup') {
        if (result.historyCleanupPending)
          setError({ operation, message: t('agent.historyCleanupFailed') })
        else toast(t('agent.historyFilesCleared'))
      }
      return true
    } catch (cause) {
      setError({ operation, message: agentErrorText(cause instanceof Error ? cause.message : '') })
      return false
    } finally {
      onBusyChange(false)
    }
  }
  return (
    <>
      <AgentImageStorage
        disabled={busy}
        error={error?.operation === 'images' ? error.message : undefined}
        onClear={() => clear('images')}
      />
      <section className="agent-history-data">
        <div>
          <h3>{t('agent.historyData')}</h3>
          <p>{t('agent.clearHistoryHelp')}</p>
          {cleanupPending && (
            <div>
              <p role="status">{t('agent.historyFilesPending')}</p>
              <Button size="small" disabled={busy} onClick={() => void clear('cleanup')}>
                {t('agent.retryFileCleanup')}
              </Button>
              {error?.operation === 'cleanup' && <p role="alert">{error.message}</p>}
            </div>
          )}
        </div>
        <Popover.Root
          open={confirmClear}
          onOpenChange={(open) => {
            if (busy) return
            setConfirmClear(open)
            if (open) setError(null)
          }}
        >
          <Popover.Trigger asChild>
            <Button
              className="agent-history-clear"
              variant="danger-ghost"
              size="small"
              disabled={busy}
            >
              {t('agent.clearHistoryShort')}
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              className="agent-history-confirm"
              side="top"
              align="end"
              sideOffset={8}
              collisionPadding={12}
              aria-labelledby={confirmationId}
              aria-describedby={`${confirmationId}-description`}
            >
              <h3 id={confirmationId}>{t('agent.confirmClearHistory')}</h3>
              <p id={`${confirmationId}-description`}>{t('agent.clearHistoryDetail')}</p>
              {error?.operation === 'history' && (
                <p className="agent-error" role="alert">
                  {error.message}
                </p>
              )}
              <div className="agent-history-confirm-actions">
                <Button size="small" disabled={busy} onClick={() => setConfirmClear(false)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  className="agent-history-delete"
                  variant="danger"
                  size="small"
                  disabled={busy}
                  onClick={() => void clear('history')}
                >
                  {t('agent.clearHistory')}
                </Button>
              </div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </section>
    </>
  )
}
