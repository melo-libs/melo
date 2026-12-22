import { Fragment, memo, useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { JSONContent } from '@tiptap/core'
import { IpcChannels } from '@shared/types/ipc'
import { safeExternalUrl } from '../../lib/url'
import type { AgentContext, ScheduledMessageMeta } from '@shared/types/agent'
import { Icon } from '../Icon'
import { AgentQuote } from './AgentQuote'
import { AgentAttachments } from './AgentAttachments'
import { agentFilePath } from './agentFiles'
import { agentMarkdown, userMarkdown } from './agentMarkdown'
import type { AttachmentReceipt } from '@shared/agentAttachments'
import { AgentImage } from './AgentImage'

function renderNode(
  node: JSONContent,
  key: number,
  onOpenFile?: (path: string) => void,
  onOpenMessage?: (id: string) => void,
  workspaceRoot?: string,
): ReactNode {
  // One highlighted sentence is often several text runs (plain, code, link); wrapping
  // each run in its own <mark> leaves seams, so a run of highlighted siblings shares one.
  let children: ReactNode[] | undefined
  if (node.content) {
    children = []
    let highlighted: ReactNode[] = []
    const flush = () => {
      if (highlighted.length)
        children!.push(<mark key={`mark:${children!.length}`}>{highlighted}</mark>)
      highlighted = []
    }
    node.content.forEach((child, index) => {
      const marks = child.marks ?? []
      if (child.type === 'text' && marks.some((mark) => mark.type === 'highlight')) {
        const plain = { ...child, marks: marks.filter((mark) => mark.type !== 'highlight') }
        highlighted.push(renderNode(plain, index, onOpenFile, onOpenMessage, workspaceRoot))
        return
      }
      flush()
      children!.push(renderNode(child, index, onOpenFile, onOpenMessage, workspaceRoot))
    })
    flush()
  }
  if (node.type === 'text') {
    let text: ReactNode = node.text
    for (const mark of node.marks ?? []) {
      switch (mark.type) {
        case 'bold':
          text = <strong>{text}</strong>
          break
        case 'italic':
          text = <em>{text}</em>
          break
        case 'strike':
          text = <s>{text}</s>
          break
        case 'code':
          text = <code>{text}</code>
          break
        case 'link': {
          const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : ''
          if (href.startsWith('melo-message:') && /^[\w:-]{1,256}$/.test(href.slice(13))) {
            if (onOpenMessage)
              text = (
                <button className="agent-inline-file" onClick={() => onOpenMessage(href.slice(13))}>
                  {text}
                </button>
              )
            break
          }
          const filePath = agentFilePath(href)
          if (filePath) {
            if (onOpenFile)
              text = (
                <button className="agent-inline-file" onClick={() => onOpenFile(filePath)}>
                  {text}
                </button>
              )
            break
          }
          const url = /^(https?:|mailto:)/i.test(href) ? safeExternalUrl(href) : null
          if (url)
            text = (
              <a
                href={url}
                onClick={(event) => {
                  event.preventDefault()
                  void window.api.invoke(IpcChannels.InvokeOpenExternal, { url })
                }}
              >
                {text}
              </a>
            )
          break
        }
      }
    }
    return <Fragment key={key}>{text}</Fragment>
  }
  switch (node.type) {
    case 'image':
      return (
        <AgentImage
          key={key}
          source={typeof node.attrs?.src === 'string' ? node.attrs.src : ''}
          alt={typeof node.attrs?.alt === 'string' ? node.attrs.alt : ''}
          workspaceRoot={workspaceRoot}
        />
      )
    case 'paragraph':
      return <p key={key}>{children}</p>
    case 'heading':
      return <h4 key={key}>{children}</h4>
    case 'hardBreak':
      return <br key={key} />
    case 'horizontalRule':
      return <hr key={key} />
    case 'bulletList':
      return <ul key={key}>{children}</ul>
    case 'orderedList':
      return (
        <ol key={key} start={node.attrs?.start}>
          {children}
        </ol>
      )
    case 'listItem':
      return <li key={key}>{children}</li>
    case 'taskList':
      return (
        <ul className="agent-task-list" key={key}>
          {children}
        </ul>
      )
    case 'taskItem':
      return (
        <li key={key}>
          <input type="checkbox" checked={!!node.attrs?.checked} readOnly tabIndex={-1} />
          {children}
        </li>
      )
    case 'blockquote':
      return <blockquote key={key}>{children}</blockquote>
    case 'codeBlock':
      return (
        <pre key={key}>
          <code>{children}</code>
        </pre>
      )
    case 'table':
      return (
        <div className="agent-table" key={key}>
          <table>
            <tbody>{children}</tbody>
          </table>
        </div>
      )
    case 'tableRow':
      return <tr key={key}>{children}</tr>
    case 'tableHeader':
      return <th key={key}>{children}</th>
    case 'tableCell':
      return <td key={key}>{children}</td>
    default:
      return <Fragment key={key}>{children}</Fragment>
  }
}

export const AgentMessage = memo(function AgentMessage({
  content,
  role,
  context,
  scheduled,
  onOpenFile,
  onOpenMessage,
  workspaceRoot,
  receipt,
}: {
  content: string
  role: 'assistant' | 'user'
  context?: AgentContext
  scheduled?: ScheduledMessageMeta
  onOpenFile?(path: string): void
  onOpenMessage?(id: string): void
  workspaceRoot?: string
  receipt?: AttachmentReceipt
}) {
  const { t } = useTranslation()
  const document = useMemo(
    () => (role === 'assistant' ? agentMarkdown : userMarkdown).parse(content),
    [content, role],
  )
  const body = useMemo(
    () =>
      document.content?.map((node, index) =>
        renderNode(node, index, onOpenFile, onOpenMessage, workspaceRoot),
      ),
    [document, onOpenFile, onOpenMessage, workspaceRoot],
  )
  if (role === 'user' && scheduled) {
    return (
      <details className="agent-message agent-scheduled">
        <summary>
          <Icon name="clock" size={14} />
          <span className="agent-scheduled-name">{scheduled.taskName}</span>
          <span className="agent-scheduled-trigger">
            {t(`agent.schedules.trigger.${scheduled.trigger}`)}
          </span>
        </summary>
        {content && <div className="agent-scheduled-prompt">{content}</div>}
      </details>
    )
  }
  return (
    <div className={`agent-message agent-${role}`}>
      {role === 'user' && context?.attachments && (
        <AgentAttachments
          files={context.attachments}
          workspaceRoot={workspaceRoot}
          receipt={receipt}
          onOpen={onOpenFile ? (id) => onOpenFile(`melo-attachment:${id}`) : undefined}
        />
      )}
      {role === 'user' && context?.selection && (
        <AgentQuote context={context} onOpenFile={onOpenFile} />
      )}
      {content && (
        <div className={`agent-markdown${role === 'user' ? ' agent-user-text' : ''}`}>{body}</div>
      )}
    </div>
  )
})
