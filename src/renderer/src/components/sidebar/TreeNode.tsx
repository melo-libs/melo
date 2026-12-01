import i18n from '../../i18n'
import { Icon } from '../Icon'
import { FileTypeIcon, fileTypeLabel } from '../FileTypeIcon'
import { FileContextMenu, type ContextAction } from './FileContextMenu'
import { NameInput } from './NameInput'
import { cn } from '../../lib/cn'
import type { FileNode } from './types'
import { sortNodes, type TreeSortRule } from './treeOps'

const EXT_RE =
  /\.(md|markdown|txt|rtf|html?|pdf|epub|png|jpe?g|gif|webp|svg|heic|mp3|wav|m4a|aac|flac|mp4|mov|mkv|webm|js|jsx|ts|tsx|py|rb|go|rs|sh|css|scss|csv|tsv|json|yaml|yml|xml|toml|zip|tar|gz|7z)$/i

export interface TreeNodeProps {
  node: FileNode
  /** File currently open in the editor. */
  activeId: string | null
  selectedIds: ReadonlySet<string>
  /** Outermost nodes of the multi-selection (empty when not multi-selecting):
   *  what a selected row's menu acts on. */
  selectionGroup: FileNode[]
  /** Plain clicks open files and toggle folders; modifier clicks build a multi-selection. */
  onSelectNode: (node: FileNode, event: React.MouseEvent) => void
  expanded: Record<string, boolean>
  recentIds: string[]
  sortRule: TreeSortRule
  /** Row currently in inline-rename mode (absolute path id). */
  renameId?: string | null
  onRenameCommit?: (id: string, name: string | null) => void
  /** Inline create input — when folderId matches this folder, render the input. */
  inlineCreate?: { folderId: string; type: 'note' | 'folder' } | null
  onInlineCreateCommit?: (name: string | null) => void
  /** Node currently being dragged (absolute path id). */
  draggingId?: string | null
  onDragNode?: (id: string | null) => void
  /** Folder row currently hovered by a compatible drag. */
  dropId?: string | null
  onDropHint?: (id: string | null) => void
  /** False for folders the current drag may not enter: a dragged folder,
   *  or any folder inside it. */
  canDropInto?: (folderId: string) => boolean
  onMoveNode?: (sourceId: string, folderId: string) => void
  onSelectRow: (id: string) => void
  onToggle: (id: string) => void
  onAction: (action: ContextAction, node: FileNode) => void
}

export const TreeNode = ({
  node,
  activeId,
  selectedIds,
  selectionGroup,
  onSelectNode,
  expanded,
  recentIds,
  sortRule,
  renameId,
  onRenameCommit,
  inlineCreate,
  onInlineCreateCommit,
  draggingId,
  onDragNode,
  dropId,
  onDropHint,
  canDropInto,
  onMoveNode,
  onSelectRow,
  onToggle,
  onAction,
}: TreeNodeProps) => {
  const isFolder = node.kind === 'folder'
  const isOpen = expanded[node.id] ?? node.open ?? false
  const isRenaming = node.id === renameId

  // Drag-and-drop moves nodes into folders — real directories have no
  // custom order, so no reorder. Only the system Inbox is pinned in place.
  const canDrag = !isRenaming && node.system !== 'inbox'
  const dragHandlers = {
    draggable: canDrag,
    onDragStart: (e: React.DragEvent) => {
      if (!canDrag) {
        e.preventDefault()
        return
      }
      e.stopPropagation()
      e.dataTransfer.effectAllowed = 'copyMove'
      e.dataTransfer.setData('application/x-melo-node', node.id)
      e.dataTransfer.setData('text/plain', node.name)
      onDragNode?.(node.id)
    },
    onDragEnd: () => {
      onDragNode?.(null)
      onDropHint?.(null)
    },
    onDragOver: (e: React.DragEvent) => {
      if (!isFolder) {
        // Swallow drags over file rows: without stopping propagation the
        // tree container would treat a drop here as a workspace-top drop.
        e.stopPropagation()
        return
      }
      const types = Array.from(e.dataTransfer.types || [])
      if (!types.includes('application/x-melo-node')) return
      e.preventDefault()
      // Stop here either way, or the tree container would offer the
      // workspace top level as the target instead.
      e.stopPropagation()
      if (canDropInto && !canDropInto(node.id)) {
        // A refused target shows the "not allowed" cursor and no highlight.
        e.dataTransfer.dropEffect = 'none'
        onDropHint?.(null)
        return
      }
      e.dataTransfer.dropEffect = 'move'
      onDropHint?.(node.id)
    },
    onDragLeave: () => {
      if (isFolder && dropId === node.id) onDropHint?.(null)
    },
    onDrop: (e: React.DragEvent) => {
      if (!isFolder) {
        e.stopPropagation()
        return
      }
      const nodeId = e.dataTransfer.getData('application/x-melo-node')
      if (nodeId) {
        e.preventDefault()
        e.stopPropagation()
        onDropHint?.(null)
        onDragNode?.(null)
        onMoveNode?.(nodeId, node.id)
      }
    },
  }
  const isActive = activeId === node.id
  const isSelected = selectedIds.has(node.id)
  const group = isSelected && selectionGroup.length ? selectionGroup : null
  const isInbox = node.system === 'inbox'
  const recent = recentIds.includes(node.id)
  const clipHost = !isFolder ? node.source?.host : undefined

  // Per the design call: every file shows its extension as a dimmed suffix
  // after the base name — quieter than chips when name lengths vary. No
  // known extension (e.g. bookmarks) → no suffix.
  const extMatch = !isFolder ? node.name.match(EXT_RE) : null
  const fileExt = extMatch ? extMatch[0] : ''
  const baseName = fileExt ? node.name.slice(0, -fileExt.length) : node.name

  return (
    <div className="tree-node">
      <FileContextMenu
        node={group?.length === 1 ? group[0] : node}
        onAction={onAction}
        selectionCount={group?.length ?? 1}
      >
        <div
          className={cn(
            'tree-row',
            isActive && 'active',
            isSelected && 'selected',
            isInbox && 'inbox-row',
            recent && 'recent',
            isRenaming && 'renaming',
            draggingId === node.id && 'dragging',
            dropId === node.id && 'drop-inside',
          )}
          onContextMenuCapture={() => {
            if (!isSelected && !isRenaming) onSelectRow(node.id)
          }}
          onClick={(event) => {
            if (isRenaming) return
            if (isFolder && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
              onToggle(node.id)
            } else {
              onSelectNode(node, event)
            }
          }}
          {...dragHandlers}
        >
          <span className={cn('tree-chev', isFolder ? isOpen && 'open' : 'leaf')}>
            {isFolder && <Icon name="chev" size={11} />}
          </span>

          {isFolder ? (
            <span className={cn('tree-folder-icon', isInbox && 'inbox')}>
              <Icon name={isInbox ? 'inboxFill' : isOpen ? 'folderOpen' : 'folder'} size={14} />
            </span>
          ) : (
            <FileTypeIcon
              kind={clipHost ? 'clip' : node.kind}
              size={14}
              bare
              className="tree-file-icon"
              title={clipHost ? `${fileTypeLabel('clip')} · ${clipHost}` : undefined}
            />
          )}

          {node.id === renameId && onRenameCommit ? (
            <NameInput
              defaultValue={node.name}
              onCommit={(name) => onRenameCommit(node.id, name)}
            />
          ) : (
            <span className="tree-label">
              <span className="tree-name">{baseName}</span>
              {fileExt && <span className="tree-ext">{fileExt}</span>}
            </span>
          )}

          {!isFolder && node.starred && (
            <span className="tree-star">
              <Icon name="starFill" size={10} />
            </span>
          )}

          {isFolder && !isRenaming && (
            <span className="tree-create-actions">
              {(['folder', 'note'] as const).map((kind) => {
                const label = i18n.t(kind === 'note' ? 'ctx.newNoteHere' : 'ctx.newFolderHere')
                return (
                  <button
                    key={kind}
                    type="button"
                    className="sb-icon-btn"
                    title={label}
                    aria-label={i18n.t(
                      kind === 'note' ? 'sidebar.newNoteInFolder' : 'sidebar.newFolderInFolder',
                      { folder: node.name },
                    )}
                    onClick={(event) => {
                      event.stopPropagation()
                      onAction(kind === 'note' ? 'new-note-in' : 'new-folder-in', node)
                    }}
                  >
                    <Icon name={kind === 'note' ? 'plus' : 'folderPlus'} size={13} />
                  </button>
                )
              })}
            </span>
          )}
          {isInbox && <span className="sb-count">{node.children?.length ?? 0}</span>}
        </div>
      </FileContextMenu>

      {isFolder && (isOpen || inlineCreate?.folderId === node.id) && (
        <div className="tree-children">
          {inlineCreate?.folderId === node.id && onInlineCreateCommit && (
            <div className="tree-row tree-create-row">
              <span className="tree-chev leaf" />
              <FileTypeIcon
                kind={inlineCreate.type === 'folder' ? 'folder' : 'md'}
                size={14}
                bare
                className="tree-file-icon"
              />
              <NameInput
                placeholder={
                  inlineCreate.type === 'folder'
                    ? i18n.t('sidebar.folderNamePlaceholder')
                    : i18n.t('sidebar.noteNamePlaceholder')
                }
                onCommit={onInlineCreateCommit}
              />
            </div>
          )}
          {sortNodes(node.children ?? [], sortRule).map((child) => (
            <TreeNode
              key={child.id}
              node={child}
              activeId={activeId}
              selectedIds={selectedIds}
              selectionGroup={selectionGroup}
              onSelectNode={onSelectNode}
              expanded={expanded}
              recentIds={recentIds}
              sortRule={sortRule}
              renameId={renameId}
              onRenameCommit={onRenameCommit}
              inlineCreate={inlineCreate}
              onInlineCreateCommit={onInlineCreateCommit}
              draggingId={draggingId}
              onDragNode={onDragNode}
              dropId={dropId}
              onDropHint={onDropHint}
              canDropInto={canDropInto}
              onMoveNode={onMoveNode}
              onSelectRow={onSelectRow}
              onToggle={onToggle}
              onAction={onAction}
            />
          ))}
        </div>
      )}
    </div>
  )
}
