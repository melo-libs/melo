import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useTranslation } from 'react-i18next'
import * as ContextMenu from '@radix-ui/react-context-menu'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { IpcChannels } from '@shared/types/ipc'
import { Icon } from '../Icon'
import { toast } from '../Toaster'
import { setSetting, settingsAtom } from '../../store/settings'
import { formatSize } from '../../lib/format'
import { SIcon } from '../smart/SmartIcon'
import { newRule, smartViewName } from '../smart/smartData'
import {
  activeSmartIdAtom,
  deleteSmartViewAtom,
  smartBuilderAtom,
  smartCountsAtom,
  smartFoldersAtom,
  smartVocabAtom,
} from '../../store/smart'
import {
  activeNoteAtom,
  inlineCreateAtom,
  recentNotesAtom,
  revealDirectoryAtom,
  searchOpenAtom,
  treeCreatingAtom,
  treeCreatingFolderAtom,
  treeSelectionAtom,
  treeRowsAtom,
  workspacePathAtom,
  workspaceTreeAtom,
} from '../../store/workspace'
import { activeTabIdAtom } from '../../store/editor'
import { appStore } from '../../store/appStore'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'
import { TreeNode } from './TreeNode'
import { NameInput } from './NameInput'
import { FileTypeIcon } from '../FileTypeIcon'
import { ancestorChain, findNode, sortNodes, type TreeSortRule } from './treeOps'
import type { ContextAction } from './FileContextMenu'
import type { FileNode } from './types'
import { cn } from '../../lib/cn'
import { safeName } from '../../lib/safeName'
import { outermostNodes, selectRows, visibleRows } from './treeSelection'
import { canBrowseMoveFolder } from './moveDestination'
import { useFileActions } from './useFileActions'
import './sidebar.scss'

const emptySelection = new Set<string>()
const noGroup: FileNode[] = []

interface SidebarProps {
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void
  onResetWidth: () => void
}

export const Sidebar = ({ onResizeStart, onResetWidth }: SidebarProps) => {
  const { t } = useTranslation()
  const workspacePath = useAtomValue(workspacePathAtom)
  const tree = useAtomValue(workspaceTreeAtom)
  const activeTabId = useAtomValue(activeTabIdAtom)
  const [, setActiveId] = useAtom(activeNoteAtom)
  const [selectedId, setSelectedId] = useAtom(treeSelectionAtom)
  const [selection, setSelection] = useAtom(treeRowsAtom)
  const [directoryToReveal, setDirectoryToReveal] = useAtom(revealDirectoryAtom)
  const pushRecent = useSetAtom(recentNotesAtom)
  const setSearchOpen = useSetAtom(searchOpenAtom)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [creating, setCreating] = useAtom(treeCreatingAtom)
  const [creatingFolder, setCreatingFolder] = useAtom(treeCreatingFolderAtom)
  const [inlineCreate, setInlineCreate] = useAtom(inlineCreateAtom)
  const [renameId, setRenameId] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropId, setDropId] = useState<string | null>(null)

  // Smart folders (shared with the center column via atoms).
  const smartFolders = useAtomValue(smartFoldersAtom)
  const smartCounts = useAtomValue(smartCountsAtom)
  const smartVocab = useAtomValue(smartVocabAtom)
  const [activeSmartId, setActiveSmartId] = useAtom(activeSmartIdAtom)
  const setBuilder = useSetAtom(smartBuilderAtom)
  const deleteSmartView = useSetAtom(deleteSmartViewAtom)

  // Seed expansion from `open` flags whenever new folders appear (workspace
  // load / reload), without clobbering the user's manual toggles.
  useEffect(() => {
    setExpanded((prev) => {
      const next = { ...prev }
      const walk = (n: FileNode) => {
        if (n.children) {
          if (!(n.id in next) && n.open) next[n.id] = true
          n.children.forEach(walk)
        }
      }
      tree.forEach(walk)
      return next
    })
  }, [tree])

  const onToggle = (id: string) => {
    if (!selection.anchor) selectFolder(id)
    setExpanded((e) => ({ ...e, [id]: !e[id] }))
  }
  useEffect(() => {
    if (!directoryToReveal) return
    const chain = ancestorChain(tree, directoryToReveal.path)
    setExpanded((previous) => {
      const next = { ...previous }
      for (const id of chain) next[id] = true
      return next
    })
    setDirectoryToReveal(null)
  }, [directoryToReveal, setDirectoryToReveal, tree])
  const activateNote = (id: string) => {
    setActiveId(id)
    setSelectedId(id)
    setActiveSmartId(null)
    pushRecent(id)
  }
  const selectFolder = (id: string) => {
    setSelectedId(id)
    setActiveSmartId(null)
  }

  useEffect(() => {
    if (!activeTabId) return
    const cut = Math.max(activeTabId.lastIndexOf('/'), activeTabId.lastIndexOf('\\'))
    if (cut > 0) revealFolder(tree, activeTabId.slice(0, cut))
    // eslint-disable-next-line
  }, [activeTabId])

  // Reveal a folder by expanding it and every ancestor on the way down.
  const revealFolder = (nextTree: FileNode[], folderId: string) => {
    const chain = ancestorChain(nextTree, folderId)
    setExpanded((e) => {
      const next = { ...e }
      chain.forEach((id) => (next[id] = true))
      return next
    })
  }

  const fileActions = useFileActions({ onRevealFolder: revealFolder })
  const { reload, fail, inboxId } = fileActions

  const onAction = async (action: ContextAction, node: FileNode) => {
    if (action === 'new-note-in') {
      if (node.kind !== 'folder') return
      revealFolder(tree, node.id)
      setInlineCreate({ folderId: node.id, type: 'note' })
    } else if (action === 'new-folder-in') {
      if (node.kind !== 'folder') return
      revealFolder(tree, node.id)
      setInlineCreate({ folderId: node.id, type: 'folder' })
    } else if (action === 'open') {
      if (node.kind !== 'folder') activateNote(node.id)
    } else if (action === 'paste') {
      if (node.kind !== 'folder') return
      let res = await window.api.invoke(IpcChannels.InvokePasteFiles, { targetPath: node.id })
      // Name conflicts: nothing was copied yet — ask, Finder style, and
      // apply the choice to every conflicting item.
      if (res.success && res.data?.conflicts?.length) {
        const c = res.data.conflicts
        const box = await window.api.invoke(IpcChannels.InvokeShowMessageBox, {
          type: 'question',
          title: t('sidebar.pasteTitle'),
          message:
            c.length === 1
              ? t('sidebar.pasteExistsOne', { name: c[0] })
              : t('sidebar.pasteExistsMany', { count: c.length }),
          detail: t('sidebar.pasteDetail'),
          buttons: [t('sidebar.keepBoth'), t('sidebar.replace'), t('common.cancel')],
          defaultId: 0,
          cancelId: 2,
        })
        const choice = box.success ? box.data?.response : 2
        if (choice === 2 || choice == null) return
        res = await window.api.invoke(IpcChannels.InvokePasteFiles, {
          targetPath: node.id,
          onConflict: choice === 0 ? 'keep-both' : 'replace',
        })
      }
      if (!res.success) return fail(res.error, t('sidebar.couldNotPaste'))
      const n = res.data?.copiedFiles.length ?? 0
      const failedCount = res.data?.failed ?? 0
      toast(
        n === 0 && failedCount === 0
          ? t('sidebar.nothingToPaste')
          : failedCount === 0
            ? t('sidebar.pasted', { count: n })
            : n === 0
              ? t('sidebar.couldNotPaste')
              : t('sidebar.pastedPartial', { count: n, failed: failedCount }),
      )
      if (n > 0) await reload()
    } else if (action === 'rename') {
      setRenameId(node.id)
    } else {
      await fileActions.onAction(action, node)
    }
  }

  const commitRename = (id: string, raw: string | null) => {
    setRenameId(null)
    const node = findNode(tree, id)
    if (node) void fileActions.commitRename(node, raw)
  }

  // Target folder for new note/folder: selected folder → selected file's
  // parent → Inbox → workspace root.
  const { newNoteLocation, treeSort } = useAtomValue(settingsAtom)
  const sortedTree = useMemo(() => sortNodes(tree, treeSort), [tree, treeSort])

  // Real on-disk footprint (includes .assets/.melo the tree hides) —
  // refreshed when the watcher reports changes, lightly debounced so a
  // burst of writes triggers one walk.
  const [wsBytes, setWsBytes] = useState<number | null>(null)
  useEffect(() => {
    if (!workspacePath) {
      setWsBytes(null)
      return
    }
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const measure = () => {
      window.api
        .invoke(IpcChannels.InvokeGetWorkspaceSize, { directoryPath: workspacePath })
        .then((res) => {
          if (alive && res.success && res.data) setWsBytes(res.data.bytes)
        })
    }
    measure()
    const off = window.api.on(IpcChannels.OnWorkspaceChanged, ({ kind }) => {
      if (kind !== 'filesystem') return
      if (timer) clearTimeout(timer)
      timer = setTimeout(measure, 2000)
    })
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
      off()
    }
  }, [workspacePath])
  const createTarget = useMemo(() => {
    if (!workspacePath) return workspacePath
    if (newNoteLocation === 'inbox') return inboxId ?? workspacePath
    if (selectedId) {
      const node = findNode(tree, selectedId)
      if (node?.kind === 'folder') return node.id
      const sep = Math.max(selectedId.lastIndexOf('/'), selectedId.lastIndexOf('\\'))
      if (sep > 0) return selectedId.slice(0, sep)
    }
    return inboxId ?? workspacePath
  }, [selectedId, tree, workspacePath, inboxId, newNoteLocation])

  const doNewNote = () => {
    if (!workspacePath) return
    const folderId = createTarget ?? workspacePath
    if (folderId !== workspacePath) revealFolder(tree, folderId)
    setInlineCreate({ folderId, type: 'note' })
  }

  const doNewFolder = () => {
    if (!workspacePath) return
    const folderId = createTarget ?? workspacePath
    if (folderId !== workspacePath) revealFolder(tree, folderId)
    setInlineCreate({ folderId, type: 'folder' })
  }

  const commitInlineCreate = async (raw: string | null) => {
    const target = inlineCreate
    setInlineCreate(null)
    const base = raw ? safeName(raw) : ''
    if (!base || !target || !workspacePath) return
    if (target.type === 'note') {
      const name = base.includes('.') ? base : `${base}.md`
      const res = await window.api.invoke(IpcChannels.InvokeCreateFile, {
        parentPath: target.folderId,
        name,
      })
      if (!res.success) return fail(res.error, t('sidebar.couldNotCreateNote'))
      const next = await reload()
      if (target.folderId !== workspacePath) revealFolder(next, target.folderId)
      activateNote(res.data?.filePath ?? `${target.folderId}/${name}`)
    } else {
      const res = await window.api.invoke(IpcChannels.InvokeCreateDirectory, {
        parentPath: target.folderId,
        name: base,
      })
      if (!res.success) return fail(res.error, t('sidebar.couldNotCreateFolder'))
      const next = await reload()
      const newId = res.data?.directoryPath ?? `${target.folderId}/${base}`
      revealFolder(next, newId)
      selectFolder(newId)
    }
  }

  // App.tsx sets these atoms (from ⌘N, search-palette commands, etc.) to
  // signal "create a note/folder".  We react here, then clear the flag.
  useEffect(() => {
    if (!creating) return
    setCreating(false)
    doNewNote()
  }, [creating]) // eslint-disable-line
  useEffect(() => {
    if (!creatingFolder) return
    setCreatingFolder(false)
    doNewFolder()
  }, [creatingFolder]) // eslint-disable-line

  const selectedNodes = useMemo(() => {
    if (!selection.anchor || !selection.ids.size) return []
    return visibleRows(tree, expanded, treeSort).filter((node) => selection.ids.has(node.id))
  }, [tree, expanded, treeSort, selection])
  useEffect(() => {
    // A watcher refresh can remove files from a selection. Let an in-flight
    // move remap the paths first, before pruning anything still missing.
    if (fileActions.moving || !selection.anchor || selectedNodes.length === selection.ids.size)
      return
    const ids = new Set(selectedNodes.map((node) => node.id))
    setSelection({
      ids,
      anchor: ids.has(selection.anchor) ? selection.anchor : (selectedNodes[0]?.id ?? null),
    })
  }, [fileActions.moving, selection, selectedNodes, setSelection])

  // Rows inside a selected folder travel with it, so they don't make a group on their own.
  // Any selected row stands for the whole group, so dragging or right-clicking
  // a file inside a selected folder acts on that folder, like the keyboard does.
  const groupNodes = useMemo(() => outermostNodes(selectedNodes), [selectedNodes])
  const inGroup = (node: FileNode) => selection.anchor !== null && selection.ids.has(node.id)
  const groupSources = (node: FileNode) => (inGroup(node) ? groupNodes : [node])

  const onTreeAction = (action: ContextAction, node: FileNode) => {
    if (action === 'move-picker') fileActions.openMovePicker(groupSources(node))
    else if (action === 'delete' && inGroup(node)) void fileActions.trashNodes(groupSources(node))
    else void onAction(action, node)
  }

  const onMoveNode = (sourceId: string, folderId: string) => {
    setDraggingId(null)
    setDropId(null)
    const node = findNode(tree, sourceId)
    if (!node) return
    void fileActions.moveNodes(groupSources(node), folderId)
  }

  // While dragging, a folder is no target if it is (or is inside) a dragged folder.
  const draggedNode = draggingId ? findNode(tree, draggingId) : undefined
  const canDropInto = (folderId: string) =>
    !draggedNode ||
    groupSources(draggedNode).every((source) => canBrowseMoveFolder(source, folderId))

  // Leaving a multi-selection returns to the default state: only the open document is selected.
  const clearFileSelection = () =>
    setSelectedId(activeTabId && findNode(tree, activeTabId) ? activeTabId : null)

  const onSelectNode = (node: FileNode, event: React.MouseEvent) => {
    const toggle = navigator.platform.startsWith('Mac') ? event.metaKey : event.ctrlKey
    const rows = visibleRows(tree, expanded, treeSort)
    if ((!toggle && !event.shiftKey) || !rows.some((row) => row.id === node.id)) {
      return node.kind === 'folder' ? onToggle(node.id) : activateNote(node.id)
    }
    // A folder highlighted by a plain click only expanded it, so it must not
    // silently join a new selection and take all of its contents along.
    const start = selection.anchor
      ? selection
      : {
          ...selection,
          ids: new Set(
            rows
              .filter((row) => row.kind !== 'folder' && selection.ids.has(row.id))
              .map((row) => row.id),
          ),
        }
    setSelection(selectRows(start, rows, node.id, event.shiftKey))
    setActiveSmartId(null)
  }
  const trashSelection = () => {
    if (groupNodes.length) void fileActions.trashNodes(groupNodes)
  }

  // The shortcuts advertised in the context menu, acting on the selected
  // row whenever focus isn't in an input, the editor, or an open overlay.
  const multiSelecting = selection.anchor !== null
  const keyCtx = useRef({
    selectedId,
    tree,
    onAction,
    activeSmartId,
    multiSelecting,
    clearFileSelection,
    trashSelection,
  })
  keyCtx.current = {
    selectedId,
    tree,
    onAction,
    activeSmartId,
    multiSelecting,
    clearFileSelection,
    trashSelection,
  }

  // Top-bar "More" menu routes document actions here so copy-link /
  // reveal / info / trash have exactly one implementation. Untitled tabs
  // have no node in the tree — those actions quietly no-op.
  useEffect(() => {
    const onDocAction = (e: Event) => {
      const { action } = (e as CustomEvent<{ action: ContextAction }>).detail
      const id = appStore.get(activeTabIdAtom)
      if (!id) return
      const node = findNode(keyCtx.current.tree, id)
      if (node) void keyCtx.current.onAction(action, node)
    }
    window.addEventListener('melo:doc-action', onDocAction)
    return () => window.removeEventListener('melo:doc-action', onDocAction)
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (
        t?.closest(
          'input, textarea, select, button, a, [role="button"], [contenteditable="true"], [role="dialog"], [role="menu"]',
        )
      )
        return
      const { selectedId: id, tree: cur, onAction: act, activeSmartId: smart } = keyCtx.current
      if (keyCtx.current.multiSelecting && !e.defaultPrevented) {
        if (e.key === 'Escape') {
          e.preventDefault()
          keyCtx.current.clearFileSelection()
          return
        }
        if (e.key === 'Backspace' && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          e.preventDefault()
          keyCtx.current.trashSelection()
          return
        }
      }
      if (!id || smart) return
      const node = findNode(cur, id)
      if (!node) return
      const mod = e.metaKey || e.ctrlKey
      if (e.key === 'F2' && !mod) {
        e.preventDefault()
        act('rename', node)
      } else if (e.key === 'Enter' && !mod) {
        e.preventDefault()
        act('open', node)
      } else if (e.key === 'Backspace' && !mod && !e.shiftKey && !e.altKey) {
        e.preventDefault()
        act('delete', node)
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault()
        act('duplicate', node)
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'i') {
        e.preventDefault()
        act('info', node)
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault()
        act('copy-link', node)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <aside className="sidebar">
      <div className="sb-top">
        {/* Spacer reserving room for the real macOS traffic lights
            (drawn by the OS via titleBarStyle: 'hidden'). */}
        <div className="sb-traffic-spacer" />
        <WorkspaceSwitcher />
      </div>

      <button className="sb-search" onClick={() => setSearchOpen(true)}>
        <Icon name="search" size={14} />
        <span className="sb-search-ph">{t('sidebar.searchWorkspace')}</span>
        <kbd>⌘K</kbd>
      </button>

      <div className="sb-section">
        <span>{t('sidebar.smartFolders')}</span>
        <button
          title={t('sidebar.newSmartFolder')}
          onClick={() =>
            setBuilder({ name: '', glyph: 'bookmark', rules: [newRule('Kind', smartVocab)] })
          }
        >
          <Icon name="plus" size={13} />
        </button>
      </div>
      <div className="sf-list">
        {smartFolders.map((f) => {
          const name = smartViewName(f)
          return (
            <ContextMenu.Root key={f.id}>
              <ContextMenu.Trigger asChild>
                <button
                  className={'sf-row' + (f.id === activeSmartId ? ' active' : '')}
                  onClick={() => {
                    setSelectedId(null)
                    setActiveSmartId(f.id)
                  }}
                >
                  <SIcon n={f.glyph} s={15} cls="sf-glyph" />
                  <span className="sf-row-label">{name}</span>
                  {f.preset !== 'recent' && (
                    <span className="sb-count">{smartCounts[f.id] ?? 0}</span>
                  )}
                </button>
              </ContextMenu.Trigger>
              <ContextMenu.Portal>
                <ContextMenu.Content className="ctx-menu">
                  <ContextMenu.Item
                    className="ctx-item"
                    onSelect={() =>
                      setBuilder({ name, glyph: f.glyph, rules: f.rules, editId: f.id })
                    }
                  >
                    <span className="ctx-ic">
                      <SIcon n="sliders" s={14} />
                    </span>
                    <span className="ctx-lbl">{t('ctx.editSmartFolder')}</span>
                  </ContextMenu.Item>
                  <ContextMenu.Separator className="ctx-sep" />
                  <ContextMenu.Item
                    className="ctx-item danger"
                    onSelect={() =>
                      void deleteSmartView(f.id).then((ok) =>
                        toast(
                          ok
                            ? t('sidebar.deletedSmart', { name })
                            : t('sidebar.couldNotDeleteSmart'),
                        ),
                      )
                    }
                  >
                    <span className="ctx-ic">
                      <SIcon n="trash" s={14} />
                    </span>
                    <span className="ctx-lbl">{t('ctx.delete')}</span>
                  </ContextMenu.Item>
                </ContextMenu.Content>
              </ContextMenu.Portal>
            </ContextMenu.Root>
          )
        })}
      </div>

      <div className="sb-section">
        <span>{t('sidebar.workspace')}</span>
        <span className="sb-section-actions">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <button title={t('sidebar.sortTree')} data-on={treeSort !== 'name-asc' || undefined}>
                <Icon name="sortAsc" size={13} />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                className="ctx-menu sb-sort-menu"
                align="start"
                sideOffset={4}
                onCloseAutoFocus={(e) => e.preventDefault()}
              >
                <div className="sb-sort-head">{t('sidebar.sortBy')}</div>
                {(
                  [
                    [
                      ['name-asc', t('sidebar.sortNameAsc')],
                      ['name-desc', t('sidebar.sortNameDesc')],
                    ],
                    [
                      ['modified-desc', t('sidebar.sortModifiedDesc')],
                      ['modified-asc', t('sidebar.sortModifiedAsc')],
                    ],
                    [
                      ['created-desc', t('sidebar.sortCreatedDesc')],
                      ['created-asc', t('sidebar.sortCreatedAsc')],
                    ],
                  ] as [TreeSortRule, string][][]
                ).map((group, gi) => (
                  <div key={gi}>
                    {gi > 0 && <div className="ctx-sep" />}
                    {group.map(([value, label]) => (
                      <DropdownMenu.Item
                        key={value}
                        className={'ctx-item' + (treeSort === value ? ' sb-sort-on' : '')}
                        onSelect={() => setSetting('treeSort', value)}
                      >
                        <span className="ctx-lbl">{label}</span>
                        {/* Same selected-state language as the app's other
                            pickers: accent tick, right-aligned. */}
                        {treeSort === value && (
                          <span className="sb-sort-ck">
                            <Icon name="tick" size={13} />
                          </span>
                        )}
                      </DropdownMenu.Item>
                    ))}
                  </div>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
          <button title={t('sidebar.newFolder')} onClick={doNewFolder}>
            <Icon name="folderPlus" size={13} />
          </button>
          <button title={t('sidebar.newNote')} onClick={doNewNote}>
            <Icon name="plus" size={13} />
          </button>
        </span>
      </div>

      <div
        className={cn(
          'sb-tree',
          selection.anchor && 'file-selection',
          dropId === workspacePath && 'drop-root',
        )}
        // The workspace top level has no row of its own — the tree's blank
        // area is its drop target (row handlers stop propagation, so only
        // drops outside folder rows land here).
        onDragOver={(e) => {
          if (!workspacePath) return
          if (!Array.from(e.dataTransfer.types).includes('application/x-melo-node')) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          setDropId(workspacePath)
        }}
        onDragLeave={() => {
          if (dropId === workspacePath) setDropId(null)
        }}
        onDrop={(e) => {
          if (!workspacePath) return
          const nodeId = e.dataTransfer.getData('application/x-melo-node')
          if (!nodeId) return
          e.preventDefault()
          void onMoveNode(nodeId, workspacePath)
        }}
        // Clicking the blank area below the rows deselects, as in Finder.
        onClick={(e) => {
          if (e.target === e.currentTarget && multiSelecting) clearFileSelection()
        }}
      >
        {inlineCreate?.folderId === workspacePath && (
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
                  ? t('sidebar.folderNamePlaceholder')
                  : t('sidebar.noteNamePlaceholder')
              }
              onCommit={commitInlineCreate}
            />
          </div>
        )}
        {sortedTree.map((node) => (
          <TreeNode
            key={node.id}
            node={node}
            activeId={activeSmartId || selection.anchor ? null : activeTabId}
            selectedIds={activeSmartId ? emptySelection : selection.ids}
            selectionGroup={multiSelecting ? groupNodes : noGroup}
            expanded={expanded}
            recentIds={[]}
            sortRule={treeSort}
            renameId={renameId}
            onRenameCommit={commitRename}
            inlineCreate={inlineCreate}
            onInlineCreateCommit={commitInlineCreate}
            draggingId={draggingId}
            onDragNode={(id) => {
              if (id && !selection.ids.has(id)) setSelectedId(id)
              setDraggingId(id)
            }}
            dropId={dropId}
            onDropHint={setDropId}
            canDropInto={canDropInto}
            onMoveNode={onMoveNode}
            onSelectNode={onSelectNode}
            onSelectRow={setSelectedId}
            onToggle={onToggle}
            onAction={onTreeAction}
          />
        ))}
      </div>

      <div className="sb-bottom" data-floating-obstacle>
        <div className="sb-storage">
          {t('sidebar.local')}
          {wsBytes != null && <span className="sb-storage-size"> · {formatSize(wsBytes)}</span>}
        </div>
        <button
          className="sb-icon-btn"
          title={t('sidebar.revealWorkspace')}
          onClick={() =>
            workspacePath &&
            window.api.invoke(IpcChannels.InvokeRevealInFinder, { path: workspacePath })
          }
        >
          <Icon name="folderOpen" size={14} />
        </button>
        <button
          className="sb-icon-btn"
          title={t('sidebar.settings')}
          onClick={() => void window.api.invoke(IpcChannels.InvokeOpenSettingsWindow, undefined)}
        >
          <Icon name="dots" size={14} />
        </button>
      </div>

      {fileActions.dialogs}
      <div
        className="sb-resize"
        onPointerDown={onResizeStart}
        onDoubleClick={onResetWidth}
        title={t('misc.dragResize')}
      />
    </aside>
  )
}
