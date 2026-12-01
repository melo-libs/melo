import { createStore } from 'jotai'
import { describe, expect, it } from 'vitest'
import { treeRowsAtom, treeSelectionAtom } from '../../store/workspace'
import { countFiles, outermostNodes, selectRows, visibleRows } from './treeSelection'
import type { FileNode } from './types'

const file = (id: string): FileNode => ({ id, name: id, kind: 'md' })

describe('workspace row selection', () => {
  const files = ['a', 'b', 'c', 'd'].map(file)
  const single = { ids: new Set(['c']), anchor: 'c' }

  it('extends in both directions from a stable anchor', () => {
    const left = selectRows(single, files, 'a', true)
    expect([...left.ids]).toEqual(['a', 'b', 'c'])
    expect([...selectRows(left, files, 'd', true).ids]).toEqual(['c', 'd'])
  })

  it('toggles rows individually and drops a selected row that is no longer visible', () => {
    const first = selectRows({ ids: new Set(['hidden']), anchor: 'hidden' }, files, 'a', false)
    const group = selectRows(first, files, 'd', false)
    expect([...group.ids]).toEqual(['a', 'd'])
    expect([...selectRows(group, files, 'a', false).ids]).toEqual(['d'])
  })

  it('releases the range anchor when the last selected file is deselected', () => {
    expect(selectRows(single, files, 'c', false)).toEqual({ ids: new Set(), anchor: null })
  })

  it('lists folders and the files of expanded folders in displayed sort order', () => {
    const folder: FileNode = { id: 'dir', name: 'dir', kind: 'folder', children: files, open: true }
    expect(visibleRows([file('z'), folder], {}, 'name-desc').map((f) => f.id)).toEqual([
      'dir',
      'd',
      'c',
      'b',
      'a',
      'z',
    ])
    expect(visibleRows([folder], { dir: false }, 'name-asc').map((f) => f.id)).toEqual(['dir'])
  })

  it('lets a range run across folders but never selects the pinned Inbox itself', () => {
    const inbox: FileNode = {
      id: 'inbox',
      name: 'Inbox',
      kind: 'folder',
      system: 'inbox',
      open: true,
      children: [file('i')],
    }
    const dir: FileNode = { id: 'dir', name: 'dir', kind: 'folder', children: [file('x')] }
    const rows = visibleRows([inbox, dir, file('z')], {}, 'name-asc')
    expect(rows.map((row) => row.id)).toEqual(['i', 'dir', 'z'])
    const range = selectRows({ ids: new Set(['i']), anchor: 'i' }, rows, 'z', true)
    expect([...range.ids]).toEqual(['i', 'dir', 'z'])
  })

  it('acts on a folder once instead of on the folder and its own contents', () => {
    const dir: FileNode = {
      id: '/w/dir',
      name: 'dir',
      kind: 'folder',
      children: [{ id: '/w/dir/a.md', name: 'a.md', kind: 'md' }],
    }
    const inner = dir.children![0]
    const sibling: FileNode = { id: '/w/dir2/b.md', name: 'b.md', kind: 'md' }
    expect(outermostNodes([inner, dir, sibling])).toEqual([dir, sibling])
  })

  it('counts every file a selection would take with it', () => {
    const nested: FileNode = {
      id: 'outer',
      name: 'outer',
      kind: 'folder',
      children: [
        file('a'),
        { id: 'inner', name: 'inner', kind: 'folder', children: [file('b'), file('c')] },
        { id: 'empty', name: 'empty', kind: 'folder', children: [] },
      ],
    }
    expect(countFiles([nested, file('z')])).toBe(4)
  })

  it('keeps single-file shortcuts inactive for a group and resets on explicit navigation', () => {
    const store = createStore()
    store.set(treeRowsAtom, selectRows(single, files, 'a', false))
    expect(store.get(treeSelectionAtom)).toBeNull()
    store.set(treeSelectionAtom, 'b')
    expect([...store.get(treeRowsAtom).ids]).toEqual(['b'])
  })
})
