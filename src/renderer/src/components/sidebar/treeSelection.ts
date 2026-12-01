import type { FileNode } from './types'
import { sortNodes, type TreeSortRule } from './treeOps'
import { parentFolderId } from './moveDestination'

export interface TreeSelection {
  ids: ReadonlySet<string>
  anchor: string | null
}

/** Rows that can join a multi-selection, in the order the user sees them
 *  (range order must follow the active sort). The system Inbox is pinned in
 *  place, so it cannot be selected for moving or trashing, but its contents can. */
export function visibleRows(
  tree: FileNode[],
  expanded: Record<string, boolean>,
  sort: TreeSortRule,
) {
  const rows: FileNode[] = []
  function visit(nodes: FileNode[]) {
    for (const node of sortNodes(nodes, sort)) {
      if (node.system !== 'inbox') rows.push(node)
      if (node.kind === 'folder' && (expanded[node.id] ?? node.open)) visit(node.children ?? [])
    }
  }
  visit(tree)
  return rows
}

export function selectRows(
  selection: TreeSelection,
  rows: FileNode[],
  id: string,
  range: boolean,
): TreeSelection {
  if (range) {
    const anchor = selection.anchor ?? selection.ids.values().next().value
    const anchorIndex = rows.findIndex((row) => row.id === anchor)
    const index = rows.findIndex((row) => row.id === id)
    const start = anchorIndex < 0 ? index : anchorIndex
    return {
      ids: new Set(
        rows.slice(Math.min(start, index), Math.max(start, index) + 1).map((row) => row.id),
      ),
      anchor: rows[start].id,
    }
  }
  const ids = new Set(rows.filter((row) => selection.ids.has(row.id)).map((row) => row.id))
  if (ids.has(id)) ids.delete(id)
  else ids.add(id)
  return { ids, anchor: ids.size ? id : null }
}

/** Drop rows inside a selected folder: acting on the folder already covers
 *  them, and moving or trashing them separately would fail once it is gone. */
export function outermostNodes(nodes: FileNode[]): FileNode[] {
  // Walk each node's ancestors (O(n·depth)) rather than testing every pair.
  const folders = new Set(nodes.filter((node) => node.kind === 'folder').map((node) => node.id))
  const insideSelectedFolder = (id: string) => {
    // parentFolderId returns the root itself at the top, which ends the walk.
    for (let child = id, parent = parentFolderId(id); parent && parent !== child; ) {
      if (folders.has(parent)) return true
      child = parent
      parent = parentFolderId(parent)
    }
    return false
  }
  return nodes.filter((node) => !insideSelectedFolder(node.id))
}
