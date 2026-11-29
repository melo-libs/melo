import { useMemo, useRef, useState } from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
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
import { closeSession, flush, reviveFromDisk } from '../../store/documentSession'
import { appStore } from '../../store/appStore'
import { PropertiesCard } from './PropertiesCard'
import { MoveDestinationDialog } from './MoveDestinationDialog'
import { findNode, flattenFolders } from './treeOps'
import { canMoveToFolder, isInsidePath } from './moveDestination'
import type { ContextAction } from './FileContextMenu'
import type { FileNode } from './types'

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
  const closeTab = useSetAtom(closeTabAtom)
  const [propsNode, setPropsNode] = useState<FileNode | null>(null)
  const [moveRequest, setMoveRequest] = useState<{ workspace: string; nodes: FileNode[] } | null>(
    null,
  )
  const moving = useRef(false)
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

  const moveNodes = async (nodes: FileNode[], destination: string) => {
    const candidates = nodes.filter((node) => canMoveToFolder(node, destination))
    if (moving.current || !candidates.length) return
    moving.current = true
    const moved = new Map<string, string>()
    const failed: string[] = []
    const renamed: string[] = []
    try {
      for (const node of candidates) {
        if (appStore.get(workspacePathAtom) !== workspacePath) break
        const openTabs = appStore
          .get(tabsAtom)
          .filter(
            (tab) =>
              tab.id === node.id || (node.kind === 'folder' && isInsidePath(tab.id, node.id)),
          )
        let saved = true
        for (const tab of openTabs) {
          if (!(await flush(tab.id))) {
            saved = false
            break
          }
        }
        if (!saved) {
          failed.push(node.id)
          continue
        }
        if (appStore.get(workspacePathAtom) !== workspacePath) return
        const res = await window.api.invoke(IpcChannels.InvokeMoveFile, {
          sourcePath: node.id,
          targetPath: destination,
        })
        if (!res.success || !res.data) {
          failed.push(res.error ? node.id + ' — ' + res.error : node.id)
          continue
        }
        if (appStore.get(workspacePathAtom) !== workspacePath) return
        const newPath = res.data.newPath
        moved.set(node.id, newPath)
        const name = newPath.split(/[\\/]/).pop()
        if (name && name !== node.name) renamed.push(node.name + ' → ' + name)
        for (const tab of openTabs) await closeSession(tab.id, { discard: true })
        const remap = remapTabs(node.id, newPath, new Set(openTabs.map((tab) => tab.id)))
        onPathChanged?.(node.id, newPath)
        setPropsNode((value) => (value ? { ...value, id: remap(value.id) } : value))
      }
      if (appStore.get(workspacePathAtom) !== workspacePath) return
      const next = await reload()
      if (appStore.get(workspacePathAtom) !== workspacePath) return
      if (moved.size) {
        appStore.set(treeRowsAtom, (selection) => ({
          ids: new Set(Array.from(selection.ids, (id) => moved.get(id) ?? id)),
          anchor: selection.anchor ? (moved.get(selection.anchor) ?? selection.anchor) : null,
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
      moving.current = false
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
      // Cancel pending saves before trashing so a timer cannot resurrect the file.
      await closeSession(node.id, { discard: true })
      const res = await window.api.invoke(IpcChannels.InvokeDeleteFile, { path: node.id })
      if (!res.success) {
        if (appStore.get(tabsAtom).some((tab) => tab.id === node.id)) void reviveFromDisk(node.id)
        return fail(res.error, t('sidebar.couldNotTrash'))
      }
      closeTab(node.id)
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
    openMovePicker,
    moveNodes,
    commitRename,
    reload,
    fail,
    reconcile,
    inboxId,
    dialogs,
  }
}
