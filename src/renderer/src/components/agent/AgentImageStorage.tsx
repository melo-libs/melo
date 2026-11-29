import { useEffect, useId, useState } from 'react'
import { useAtomValue } from 'jotai'
import * as Popover from '@radix-ui/react-popover'
import { useTranslation } from 'react-i18next'
import { agentCommand, agentRunningAtom } from '../../store/agent'
import { agentImageVersionAtom } from '../../store/agentImages'
import { formatSize } from '../../lib/format'
import { Button } from '../ui/Button'
import { toast } from '../Toaster'
import { agentErrorText } from './agentError'

export function AgentImageStorage({
  disabled,
  error,
  onClear,
}: {
  disabled: boolean
  error?: string
  onClear(): Promise<boolean | undefined>
}) {
  const { t } = useTranslation()
  const version = useAtomValue(agentImageVersionAtom)
  const running = useAtomValue(agentRunningAtom)
  const [bytes, setBytes] = useState<number | null>(null)
  const [loadError, setLoadError] = useState('')
  const [open, setOpen] = useState(false)
  const id = useId()
  useEffect(() => {
    if (running) return
    let active = true
    let request = 0
    const refresh = () => {
      const current = ++request
      void agentCommand({ action: 'image-storage' })
        .then((result) => {
          if (active && current === request) {
            setBytes(result.imageStorage!.bytes)
            setLoadError('')
          }
        })
        .catch((error) => {
          if (active && current === request)
            setLoadError(agentErrorText(error instanceof Error ? error.message : ''))
        })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
    }
  }, [version, running])
  return (
    <section className="agent-history-data">
      <div>
        <h3>{t('agent.chatImages')}</h3>
        <p>
          {bytes === null
            ? t('agent.chatImagesHelp')
            : t('agent.chatImagesSize', { size: formatSize(bytes) })}
        </p>
        {loadError && (
          <p className="agent-error" role="alert">
            {loadError}
          </p>
        )}
      </div>
      <Popover.Root
        open={open}
        onOpenChange={(value) => {
          if (!disabled) setOpen(value)
        }}
      >
        <Popover.Trigger asChild>
          <Button variant="danger-ghost" size="small" disabled={disabled || !bytes}>
            {t('agent.clearChatImagesShort')}
          </Button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            className="agent-history-confirm"
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            aria-labelledby={id}
            aria-describedby={`${id}-description`}
          >
            <h3 id={id}>{t('agent.clearChatImagesTitle')}</h3>
            <p id={`${id}-description`}>{t('agent.clearChatImagesDetail')}</p>
            {error && (
              <p className="agent-error" role="alert">
                {error}
              </p>
            )}
            <div className="agent-history-confirm-actions">
              <Button size="small" disabled={disabled} onClick={() => setOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="danger"
                size="small"
                disabled={disabled}
                onClick={() =>
                  void (async () => {
                    if (await onClear()) {
                      setOpen(false)
                      setBytes(0)
                      toast(t('agent.chatImagesCleared'))
                    }
                  })()
                }
              >
                {t('agent.clearChatImages')}
              </Button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </section>
  )
}
