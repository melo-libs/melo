import type { FileNode } from './types'
import { sortNodes, type TreeSortRule } from './treeOps'

export interface TreeSelection {
  ids: ReadonlySet<string>
  anchor: string | null
}

/** Range order must match the rows the user can see, including the active sort. */
export function visibleFiles(
  tree: FileNode[],
  expanded: Record<string, boolean>,
  sort: TreeSortRule,
) {
  const files: FileNode[] = []
  function visit(nodes: FileNode[]) {
    for (const node of sortNodes(nodes, sort)) {
      if (node.kind !== 'folder') files.push(node)
      else if (expanded[node.id] ?? node.open) visit(node.children ?? [])
    }
  }
  visit(tree)
  return files
}

export function selectFiles(
  selection: TreeSelection,
  files: FileNode[],
  id: string,
  range: boolean,
): TreeSelection {
  if (range) {
    const anchor = selection.anchor ?? selection.ids.values().next().value
    const anchorIndex = files.findIndex((file) => file.id === anchor)
    const index = files.findIndex((file) => file.id === id)
    const start = anchorIndex < 0 ? index : anchorIndex
    return {
      ids: new Set(
        files.slice(Math.min(start, index), Math.max(start, index) + 1).map((file) => file.id),
      ),
      anchor: files[start].id,
    }
  }
  const ids = new Set(files.filter((file) => selection.ids.has(file.id)).map((file) => file.id))
  if (ids.has(id)) ids.delete(id)
  else ids.add(id)
  return { ids, anchor: ids.size ? id : null }
}
