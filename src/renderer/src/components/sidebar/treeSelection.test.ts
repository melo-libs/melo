import { createStore } from 'jotai'
import { describe, expect, it } from 'vitest'
import { treeRowsAtom, treeSelectionAtom } from '../../store/workspace'
import { selectFiles, visibleFiles } from './treeSelection'
import type { FileNode } from './types'

const file = (id: string): FileNode => ({ id, name: id, kind: 'md' })

describe('workspace file selection', () => {
  const files = ['a', 'b', 'c', 'd'].map(file)
  const single = { ids: new Set(['c']), anchor: 'c' }

  it('extends in both directions from a stable anchor', () => {
    const left = selectFiles(single, files, 'a', true)
    expect([...left.ids]).toEqual(['a', 'b', 'c'])
    expect([...selectFiles(left, files, 'd', true).ids]).toEqual(['c', 'd'])
  })

  it('toggles files individually and excludes a previously selected folder', () => {
    const first = selectFiles({ ids: new Set(['folder']), anchor: 'folder' }, files, 'a', false)
    const group = selectFiles(first, files, 'd', false)
    expect([...group.ids]).toEqual(['a', 'd'])
    expect([...selectFiles(group, files, 'a', false).ids]).toEqual(['d'])
  })

  it('releases the range anchor when the last selected file is deselected', () => {
    expect(selectFiles(single, files, 'c', false)).toEqual({ ids: new Set(), anchor: null })
  })

  it('visits only expanded folders in displayed sort order', () => {
    const folder: FileNode = { id: 'dir', name: 'dir', kind: 'folder', children: files, open: true }
    expect(visibleFiles([file('z'), folder], {}, 'name-desc').map((f) => f.id)).toEqual([
      'd',
      'c',
      'b',
      'a',
      'z',
    ])
    expect(visibleFiles([folder], { dir: false }, 'name-asc')).toEqual([])
  })

  it('keeps single-file shortcuts inactive for a group and resets on explicit navigation', () => {
    const store = createStore()
    store.set(treeRowsAtom, selectFiles(single, files, 'a', false))
    expect(store.get(treeSelectionAtom)).toBeNull()
    store.set(treeSelectionAtom, 'b')
    expect([...store.get(treeRowsAtom).ids]).toEqual(['b'])
  })
})
