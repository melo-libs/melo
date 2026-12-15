import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AgentAttachment } from '@shared/types/agent'
import type { AttachmentReceipt } from '@shared/agentAttachments'
import { Button } from '../ui/Button'
import { Icon } from '../Icon'
import { formatSize } from '../../lib/format'
import { AgentAttachmentVisual } from './AgentAttachmentVisual'
import { filePreview } from '@shared/filePreview'
import { AgentImage } from './AgentImage'

export function AgentAttachments({
  files,
  disabled,
  onRemove,
  onOpen,
  workspaceRoot,
  receipt,
}: {
  files: AgentAttachment[]
  disabled?: boolean
  onRemove?(id: string): void
  onOpen?(id: string): void
  workspaceRoot?: string
  /** Where the sent files were saved; one quiet line under them. */
  receipt?: AttachmentReceipt
}) {
  const { t } = useTranslation()
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set())
  if (!files.length) return null
  const stored = receipt?.files.filter((file) => file.status === 'stored').length ?? 0
  const incomplete = (receipt?.files.length ?? 0) - stored
  return (
    <div
      className="agent-attachments"
      data-sent={!!onOpen || undefined}
      aria-label={t('agent.attachments')}
    >
      {files.map((file) => {
        if (onOpen && filePreview(file.name).kind === 'image' && !broken.has(file.id))
          return (
            <div key={file.id} className="agent-sent-image">
              <AgentImage
                attachmentId={file.id}
                alt={file.name}
                workspaceRoot={workspaceRoot}
                onUnavailable={() => setBroken((ids) => new Set(ids).add(file.id))}
              />
              <Button
                size="small"
                className="agent-image-file"
                aria-label={file.name}
                onClick={() => onOpen(file.id)}
              >
                <span className="agent-attachment-meta">
                  <strong title={file.name}>{file.name}</strong>
                  <small>{formatSize(file.size)}</small>
                </span>
              </Button>
            </div>
          )
        // An image that cannot be shown is listed like any other file, its name said once.
        const label = (
          <>
            <AgentAttachmentVisual file={file} workspaceRoot={workspaceRoot} />
            <span className="agent-attachment-meta">
              <strong title={file.name}>{file.name}</strong>
              <small>
                {broken.has(file.id)
                  ? `${formatSize(file.size)} · ${t('agent.noPreview')}`
                  : formatSize(file.size)}
              </small>
            </span>
          </>
        )
        return (
          <div key={file.id} className="agent-attachment" title={file.path ?? file.name}>
            {onOpen ? (
              <Button size="small" aria-label={file.name} onClick={() => onOpen(file.id)}>
                {label}
              </Button>
            ) : (
              <span className="agent-attachment-label">{label}</span>
            )}
            {onRemove && (
              <Button
                size="small"
                disabled={disabled}
                aria-label={t('agent.removeAttachment', { name: file.name })}
                onClick={() => onRemove(file.id)}
              >
                <Icon name="x" size={14} />
              </Button>
            )}
          </div>
        )
      })}
      {receipt && (
        <p className="agent-attachments-receipt" role="status">
          {receipt.files.some((file) => file.status === 'pending')
            ? t('agent.receipt.receiving', { count: stored, total: receipt.files.length })
            : [
                t('agent.receipt.saved'),
                ...(incomplete ? [t('agent.receipt.incomplete', { count: incomplete })] : []),
              ].join(' · ')}
        </p>
      )}
    </div>
  )
}
