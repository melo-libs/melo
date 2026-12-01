import { useMemo, useState } from 'react'
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import { useTranslation } from 'react-i18next'
import { IpcChannels } from '@shared/types/ipc'
import { toast } from '../Toaster'
import { safeExternalUrl } from '../../lib/url'
import { copyText } from '../../lib/clipboard'
import { loadTree, workspaceName } from '../../lib/workspace'
import { safeName } from '../../lib/safeName'
import {
  activeNoteAtom,
  treeSelectionAtom,
  treeRowsAtom,
  workspacePathAtom,
  workspaceTreeAtom,
} from '../../store/workspace'
import { activeTabIdAtom, closeTabAtom, tabsAtom } from '../../store/editor'
import {
  closeSession,
  flush,
  prepareFileOperation,
  releasePrepared,
} from '../../store/documentSession'
import { appStore } from '../../store/appStore'
import { PropertiesCard } from './PropertiesCard'
import { MoveDestinationDialog } from './MoveDestinationDialog'
import { findNode, flattenFolders } from './treeOps'
import { canBrowseMoveFolder, canMoveToFolder, isInsidePath } from './moveDestination'
import type { ContextAction } from './FileContextMenu'
import type { FileNode } from './types'

const movingAtom = atom(false)

interface FileActionOptions {
  onRevealFolder?: (tree: FileNode[], folderId: string) => void
  onPathChanged?: (oldPath: string, newPath: string) => void
}

/** Shared file actions for the tree and Smart Folder results. Both surfaces
 *  stay usable when the other one is hidden or unmounted. */
export function useFileActions({ onRevealFolder, onPathChanged }: FileActionOptions = {}) {
  const { t } = useTranslation()
  const workspacePath = useAtomValue(workspacePathAtom)
  const [tree, setTree] = useAtom(workspaceTreeAtom)
  const [, setActiveId] = useAtom(activeNoteAtom)
  const [, setSelectedId] = useAtom(treeSelectionAtom)
  const moving = useAtomValue(movingAtom)
  const closeTab = useSetAtom(closeTabAtom)
  const [propsNode, setPropsNode] = useState<FileNode | null>(null)
  const [moveRequest, setMoveRequest] = useState<{ workspace: string; nodes: FileNode[] } | null>(
    null,
  )
  const openMovePicker = (nodes: FileNode[]) => {
    if (workspacePath && nodes.length) setMoveRequest({ workspace: workspacePath, nodes })
  }

  const folders = useMemo(() => {
    if (!workspacePath) return flattenFolders(tree)
    const name = workspaceName(workspacePath)
    return [{ id: workspacePath, name, path: name }, ...flattenFolders(tree)]
  }, [tree, workspacePath])
  const inboxId = folders.find((folder) => folder.system === 'inbox')?.id

  const reload = async () => {
    if (!workspacePath) return tree
    try {
      const next = await loadTree(workspacePath)
      if (appStore.get(workspacePathAtom) === workspacePath) setTree(next)
      return next
    } catch {
      toast(t('sidebar.rereadFailed'))
      return tree
    }
  }

  const fail = async (message?: string | null, fallback?: string) => {
    toast(message || fallback || t('sidebar.somethingWrong'))
    await reload()
  }

  const reconcile = (next: FileNode[]) => {
    setPropsNode((node) => (node && !findNode(next, node.id) ? null : node))
    setActiveId((id) => (id && !findNode(next, id) ? null : id))
    setSelectedId((id) => (id && !findNode(next, id) ? null : id))
  }

  const remapTabs = (oldPath: string, newPath: string, openIds: Set<string>) => {
    const remap = (id: string) =>
      id === oldPath ? newPath : isInsidePath(id, oldPath) ? newPath + id.slice(oldPath.length) : id
    if (openIds.size) {
      appStore.set(
        tabsAtom,
        appStore.get(tabsAtom).map((tab) => {
          if (!openIds.has(tab.id)) return tab
          const id = remap(tab.id)
          const basename = id.split(/[\\/]/).pop() ?? id
          return {
            ...tab,
            id,
            path: id,
            title: basename.replace(/\.(md|markdown)$/i, ''),
            dirty: false,
            saveStatus: 'saved' as const,
          }
        }),
      )
      const active = appStore.get(activeTabIdAtom)
      if (active && openIds.has(active)) appStore.set(activeTabIdAtom, remap(active))
    }
    setActiveId((id) => (id ? remap(id) : id))
    setSelectedId((id) => (id ? remap(id) : id))
    return remap
  }

  /** Save and lock every open document at or under `node` while `operation`
   *  runs, so nothing is written to the old path mid-operation. If the
   *  operation fails the sessions stay intact and editable. */
  const withNodeLocked = async <T,>(
    node: FileNode,
    operation: (affectedTabIds: () => Set<string>) => Promise<T>,
  ): Promise<T> => {
    const affectedTabs = () =>
      appStore
        .get(tabsAtom)
        .filter(
          (tab) => tab.id === node.id || (node.kind === 'folder' && isInsidePath(tab.id, node.id)),
        )
    const prepared = new Set<string>()
    try {
      if (node.kind === 'folder') {
        // Flushing yields: include tabs opened while another tab was being saved.
        let pending = affectedTabs()
        while (pending.length) {
          for (const tab of pending) {
            await prepareFileOperation(tab.id)
            prepared.add(tab.id)
          }
          pending = affectedTabs().filter((tab) => !prepared.has(tab.id))
        }
      }
      // Lock the path itself so a tab opened during the IPC stays read-only.
      await prepareFileOperation(node.id)
      prepared.add(node.id)
      return await operation(() => new Set(affectedTabs().map((tab) => tab.id)))
    } finally {
      for (const id of [...prepared].reverse()) releasePrepared(id)
    }
  }

  const moveOne = (node: FileNode, destination: string) =>
    withNodeLocked(node, async (affectedTabIds) => {
      if (appStore.get(workspacePathAtom) !== workspacePath) return
      const res = await window.api.invoke(IpcChannels.InvokeMoveFile, {
        sourcePath: node.id,
        targetPath: destination,
      })
      if (!res.success || !res.data) throw new Error(res.error || t('sidebar.couldNotMove'))
      if (appStore.get(workspacePathAtom) !== workspacePath) return
      const newPath = res.data.newPath
      const openIds = affectedTabIds()
      for (const id of openIds) await closeSession(id, { discard: true })
      const remap = remapTabs(node.id, newPath, openIds)
      onPathChanged?.(node.id, newPath)
      setPropsNode((value) => (value ? { ...value, id: remap(value.id) } : value))
      return newPath
    })

  const moveNodes = async (nodes: FileNode[], destination: string) => {
    // Moving a group into one of its own folders is refused as a whole, as in
    // Finder, instead of moving only the other items there.
    if (!nodes.every((node) => canBrowseMoveFolder(node, destination))) return
    const candidates = nodes.filter((node) => canMoveToFolder(node, destination))
    if (!candidates.length) return
    if (appStore.get(movingAtom)) return toast(t('sidebar.moveInProgress'))
    appStore.set(movingAtom, true)
    const moved = new Map<string, string>()
    const failed: string[] = []
    const renamed: string[] = []
    try {
      for (const node of candidates) {
        if (appStore.get(workspacePathAtom) !== workspacePath) break
        try {
          const newPath = await moveOne(node, destination)
          if (!newPath) return
          moved.set(node.id, newPath)
          const name = newPath.split(/[\\/]/).pop()
          if (name && name !== node.name) renamed.push(node.name + ' → ' + name)
        } catch (error) {
          failed.push(node.name + ' — ' + (error instanceof Error ? error.message : String(error)))
        }
      }
      if (appStore.get(workspacePathAtom) !== workspacePath) return
      const next = await reload()
      if (appStore.get(workspacePathAtom) !== workspacePath) return
      if (moved.size) {
        // Rows inside a moved folder change path too.
        const remapMoved = (id: string) => {
          for (const [oldPath, newPath] of moved) {
            if (id === oldPath) return newPath
            if (isInsidePath(id, oldPath)) return newPath + id.slice(oldPath.length)
          }
          return id
        }
        appStore.set(treeRowsAtom, (selection) => ({
          ids: new Set(Array.from(selection.ids, remapMoved)),
          anchor: selection.anchor ? remapMoved(selection.anchor) : null,
        }))
        onRevealFolder?.(next, destination)
      }
      reconcile(next)
      if (failed.length || renamed.length) {
        const message = t('sidebar.moveResult', { count: moved.size })
        const detail = [
          renamed.length && t('sidebar.moveRenamed') + '\n' + renamed.join('\n'),
          failed.length && t('sidebar.moveFailed') + '\n' + failed.join('\n'),
        ]
          .filter(Boolean)
          .join('\n\n')
        await window.api.invoke(IpcChannels.InvokeShowMessageBox, {
          type: failed.length ? 'warning' : 'info',
          title: t('moveDialog.title'),
          buttons: [t('common.done')],
          message,
          detail,
        })
      }
    } finally {
      appStore.set(movingAtom, false)
    }
  }

  /** Returns null on success, otherwise the error to report (possibly empty). */
  const trashOne = async (node: FileNode): Promise<string | null> => {
    try {
      // Open documents (for a folder, every one inside it) are saved and
      // made read-only first, and only closed once the trash succeeded, so
      // a failure leaves them editable with nothing lost and a later save
      // can't recreate a trashed path.
      return await withNodeLocked(node, async (affectedTabIds) => {
        const res = await window.api.invoke(IpcChannels.InvokeDeleteFile, { path: node.id })
        if (!res.success) return res.error ?? ''
        for (const id of affectedTabIds()) {
          await closeSession(id, { discard: true })
          closeTab(id)
        }
        return null
      })
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  /** Trash a multi-selection after one confirmation. Callers pass the
   *  outermost nodes, so nothing is trashed twice through a parent folder. */
  const trashNodes = async (nodes: FileNode[]) => {
    // A move in flight would hand stale paths to the trash, and trashing
    // shares the same lock so a second Backspace can't start a parallel run.
    if (appStore.get(movingAtom)) return toast(t('sidebar.moveInProgress'))
    const message =
      nodes.length === 1
        ? t('sidebar.confirmTrash', { name: nodes[0].name })
        : t('sidebar.confirmTrashItems', { count: nodes.length })
    if (!window.confirm(message)) return
    if (appStore.get(movingAtom)) return toast(t('sidebar.moveInProgress'))
    appStore.set(movingAtom, true)
    try {
      const failed: string[] = []
      for (const node of nodes) {
        if (appStore.get(workspacePathAtom) !== workspacePath) return
        const error = await trashOne(node)
        if (error !== null) failed.push(error ? node.name + ' — ' + error : node.name)
      }
      if (appStore.get(workspacePathAtom) !== workspacePath) return
      if (failed.length) toast(t('sidebar.couldNotTrashItems', { names: failed.join(', ') }))
      reconcile(await reload())
    } finally {
      appStore.set(movingAtom, false)
    }
  }

  const onAction = async (action: ContextAction, node: FileNode) => {
    if (action === 'duplicate') {
      const res = await window.api.invoke(IpcChannels.InvokeCopyFile, { sourcePath: node.id })
      if (!res.success) return fail(res.error, t('sidebar.couldNotDuplicate'))
      await reload()
    } else if (action === 'move-picker') {
      openMovePicker([node])
    } else if (action === 'delete') {
      if (!window.confirm(t('sidebar.confirmTrash', { name: node.name }))) return
      const error = await trashOne(node)
      if (error !== null) return fail(error, t('sidebar.couldNotTrash'))
      const next = await reload()
      reconcile(next)
    } else if (action === 'reveal') {
      void window.api.invoke(IpcChannels.InvokeRevealInFinder, { path: node.id })
    } else if (action === 'copy-path') {
      void copyText(node.id)
    } else if (action === 'copy-link') {
      if (node.source?.url) void copyText(node.source.url)
      else {
        const res = await window.api.invoke(IpcChannels.InvokeGetFileMeta, { path: node.id })
        const title =
          (res.success && res.data?.meta?.title) || node.name.replace(/\.(md|markdown)$/i, '')
        void copyText(`[[${title}]]`)
      }
    } else if (action === 'info') {
      setPropsNode(node)
    } else if (action === 'open-source') {
      const url = node.source?.url && safeExternalUrl(node.source.url)
      if (url) window.open(url, '_blank')
    }
  }

  const commitRename = async (node: FileNode, raw: string | null) => {
    const name = raw ? safeName(raw) : ''
    if (!name || name === node.name) return
    const id = node.id
    const openTabs = appStore
      .get(tabsAtom)
      .filter((tab) => tab.id === id || (node.kind === 'folder' && isInsidePath(tab.id, id)))
    for (const tab of openTabs) {
      if (!(await flush(tab.id))) return
    }
    const res = await window.api.invoke(IpcChannels.InvokeRenameFile, {
      oldPath: id,
      newName: name,
    })
    if (!res.success) return fail(res.error, t('sidebar.couldNotRename'))
    for (const tab of openTabs) await closeSession(tab.id, { discard: true })
    const cut = Math.max(id.lastIndexOf('/'), id.lastIndexOf('\\'))
    const newPath = res.data?.newPath ?? id.slice(0, cut + 1) + name
    const remap = remapTabs(id, newPath, new Set(openTabs.map((tab) => tab.id)))
    onPathChanged?.(id, newPath)
    const next = await reload()
    setPropsNode((value) => (value ? findNode(next, remap(value.id)) : value))
    reconcile(next)
  }

  const dialogs = (
    <>
      <PropertiesCard node={propsNode} onClose={() => setPropsNode(null)} />
      {moveRequest && moveRequest.workspace === workspacePath && (
        <MoveDestinationDialog
          sources={moveRequest.nodes}
          folders={folders}
          workspaceId={workspacePath}
          onClose={() => setMoveRequest(null)}
          onMove={(folderId) => {
            setMoveRequest(null)
            void moveNodes(moveRequest.nodes, folderId)
          }}
        />
      )}
    </>
  )

  return {
    onAction,
    moving,
    openMovePicker,
    moveNodes,
    trashNodes,
    commitRename,
    reload,
    fail,
    inboxId,
    dialogs,
  }
}
