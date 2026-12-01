import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Provider } from 'jotai'
import { parseHTML } from 'linkedom'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IpcChannels } from '@shared/types/ipc'
import { en } from '@shared/locales/en'
import { appStore } from '../../store/appStore'
import { activeTabIdAtom, tabsAtom } from '../../store/editor'
import { treeRowsAtom, workspacePathAtom, workspaceTreeAtom } from '../../store/workspace'
import { Sidebar } from './Sidebar'
import type { FileNode } from './types'

vi.mock('../Toaster', () => ({ toast: vi.fn() }))
vi.mock('../../lib/workspace', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/workspace')>()),
  loadTree: vi.fn(async () => tree),
}))

const tree: FileNode[] = [
  {
    id: '/ws/dir',
    name: 'dir',
    kind: 'folder',
    open: true,
    children: [
      { id: '/ws/dir/x.md', name: 'x.md', kind: 'md' },
      { id: '/ws/dir/y.md', name: 'y.md', kind: 'md' },
    ],
  },
  { id: '/ws/a.md', name: 'a.md', kind: 'md' },
  { id: '/ws/b.md', name: 'b.md', kind: 'md' },
  { id: '/ws/c.md', name: 'c.md', kind: 'md' },
  { id: '/ws/other', name: 'other', kind: 'folder', children: [] },
]

describe('sidebar multi-selection', () => {
  let root: Root
  let doc: Document
  let win: Window & typeof globalThis
  // File actions check the workspace through the app-wide store, so the sidebar must render with it.
  const store = appStore
  const invoke = vi.fn<(channel: unknown, payload?: unknown) => Promise<unknown>>(async () => ({
    success: true,
  }))
  const confirm = vi.fn(() => true)

  beforeEach(async () => {
    const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
    doc = document
    win = window as unknown as Window & typeof globalThis
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', document)
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
    })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        invoke,
        on: vi.fn(() => vi.fn()),
        send: vi.fn(),
        channels: {},
      },
    })
    Object.defineProperty(window, 'confirm', { configurable: true, value: confirm })
    invoke.mockReset()
    invoke.mockImplementation(async () => ({ success: true }))
    confirm.mockClear()
    store.set(treeRowsAtom, { ids: new Set<string>(), anchor: null })
    store.set(workspacePathAtom, '/ws')
    store.set(workspaceTreeAtom, tree)
    store.set(activeTabIdAtom, '/ws/a.md')
    store.set(tabsAtom, [])
    const translation = createInstance()
    await translation.init({
      lng: 'en',
      resources: { en: { translation: en } },
      interpolation: { escapeValue: false },
    })
    root = createRoot(document.getElementById('root')!)
    await act(async () =>
      root.render(
        createElement(
          Provider,
          { store },
          createElement(
            I18nextProvider,
            { i18n: translation },
            createElement(Sidebar, { onResizeStart: vi.fn(), onResetWidth: vi.fn() }),
          ),
        ),
      ),
    )
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })

  // linkedom has no MouseEvent/KeyboardEvent; React reads the modifier fields off a plain Event.
  const event = (type: string, fields: Record<string, unknown> = {}) =>
    Object.assign(new win.Event(type, { bubbles: true }), fields)
  // Rows show file names without the extension.
  const row = (name: string) =>
    [...doc.querySelectorAll<HTMLElement>('.tree-row')].find(
      (el) => el.querySelector('.tree-name')?.textContent === name.replace(/\.md$/, ''),
    )!
  const cmdClick = (name: string) =>
    act(async () => {
      row(name).dispatchEvent(event('click', { metaKey: true }))
    })
  const selected = () => [...store.get(treeRowsAtom).ids].sort()
  const trashed = () =>
    invoke.mock.calls
      .filter(([channel]) => channel === IpcChannels.InvokeDeleteFile)
      .map(([, payload]) => (payload as { path: string }).path)
      .sort()
  const moved = () =>
    invoke.mock.calls
      .filter(([channel]) => channel === IpcChannels.InvokeMoveFile)
      .map(([, payload]) => (payload as { sourcePath: string }).sourcePath)
      .sort()
  const drop = (source: string, target: string) =>
    act(async () => {
      const dataTransfer = { types: ['application/x-melo-node'], getData: () => source }
      row(target).dispatchEvent(event('drop', { dataTransfer }))
    })
  const pressBackspace = () =>
    act(async () => {
      doc.body.dispatchEvent(event('keydown', { key: 'Backspace' }))
    })
  const selectTwo = async () => {
    await cmdClick('b.md')
    await cmdClick('c.md')
    expect(selected()).toEqual(['/ws/b.md', '/ws/c.md'])
    expect(doc.querySelector('.sb-tree.file-selection')).not.toBeNull()
  }

  it('Escape clears a multi-selection back to the open document', async () => {
    await selectTwo()
    await act(async () => {
      doc.body.dispatchEvent(event('keydown', { key: 'Escape' }))
    })
    expect(selected()).toEqual(['/ws/a.md'])
    expect(store.get(treeRowsAtom).anchor).toBeNull()
    expect(doc.querySelector('.sb-tree.file-selection')).toBeNull()
  })

  it('Escape inside the editor or a text field leaves the selection alone', async () => {
    await selectTwo()
    const editor = doc.createElement('div')
    editor.setAttribute('contenteditable', 'true')
    doc.body.appendChild(editor)
    await act(async () => {
      editor.dispatchEvent(event('keydown', { key: 'Escape' }))
    })
    expect(selected()).toEqual(['/ws/b.md', '/ws/c.md'])
  })

  it('clicking the blank tree area clears it, clicking inside a row does not', async () => {
    await selectTwo()
    await act(async () => {
      row('a.md')
        .querySelector('.tree-chev')!
        .dispatchEvent(event('click', { metaKey: true }))
    })
    expect(selected()).toEqual(['/ws/a.md', '/ws/b.md', '/ws/c.md'])
    await act(async () => {
      doc.querySelector('.sb-tree')!.dispatchEvent(event('click'))
    })
    expect(selected()).toEqual(['/ws/a.md'])
  })

  it('selects folders together with files and trashes each item once', async () => {
    await cmdClick('dir')
    await cmdClick('x.md')
    await cmdClick('c.md')
    expect(selected()).toEqual(['/ws/c.md', '/ws/dir', '/ws/dir/x.md'])
    expect(store.get(treeRowsAtom).ids.size).toBe(3)
    await act(async () => {
      doc.body.dispatchEvent(event('keydown', { key: 'Backspace' }))
    })
    expect(confirm).toHaveBeenCalledWith('Move the 2 selected items to Trash?')
    await vi.waitFor(() => expect(trashed()).toEqual(['/ws/c.md', '/ws/dir']))
  })

  it('keeps a plain folder click as expand or collapse', async () => {
    await act(async () => {
      row('dir').dispatchEvent(event('click'))
    })
    expect(selected()).toEqual(['/ws/dir'])
    expect(store.get(treeRowsAtom).anchor).toBeNull()
    expect(doc.body.textContent).not.toContain('x.md')
  })

  it('moves a group into a folder, but refuses to drop it onto one of its own folders', async () => {
    await cmdClick('dir')
    await cmdClick('c.md')
    await drop('/ws/c.md', 'dir')
    expect(moved()).toEqual([])

    await cmdClick('dir')
    await cmdClick('a.md')
    expect(selected()).toEqual(['/ws/a.md', '/ws/c.md'])
    invoke.mockImplementation(async (channel: unknown, payload: unknown) =>
      channel === IpcChannels.InvokeMoveFile
        ? {
            success: true,
            data: { newPath: '/ws/dir/' + (payload as { sourcePath: string }).sourcePath.slice(4) },
          }
        : { success: true },
    )
    await drop('/ws/c.md', 'dir')
    await vi.waitFor(() => expect(moved()).toEqual(['/ws/a.md', '/ws/c.md']))
  })

  it('treats a folder selected with its own files as that one folder', async () => {
    await cmdClick('dir')
    await cmdClick('x.md')
    await act(async () => {
      doc.body.dispatchEvent(event('keydown', { key: 'Backspace' }))
    })
    expect(confirm).toHaveBeenCalledWith('Move "dir" to Trash?')
  })

  it('does not pull in a folder highlighted by a plain click when ⌘-selecting inside it', async () => {
    // A plain click on a folder only expands or collapses it, but highlights it too.
    await act(async () => {
      row('dir').dispatchEvent(event('click'))
    })
    await act(async () => {
      row('dir').dispatchEvent(event('click'))
    })
    expect(selected()).toEqual(['/ws/dir'])
    await cmdClick('x.md')
    await cmdClick('y.md')
    expect(selected()).toEqual(['/ws/dir/x.md', '/ws/dir/y.md'])
    await pressBackspace()
    expect(confirm).toHaveBeenCalledWith('Move the 2 selected items to Trash?')
    await vi.waitFor(() => expect(trashed()).toEqual(['/ws/dir/x.md', '/ws/dir/y.md']))
  })

  it('does not pull a folder highlighted by a plain click into a selection elsewhere', async () => {
    await act(async () => {
      row('other').dispatchEvent(event('click'))
    })
    expect(selected()).toEqual(['/ws/other'])
    await cmdClick('b.md')
    await cmdClick('c.md')
    expect(selected()).toEqual(['/ws/b.md', '/ws/c.md'])
    await pressBackspace()
    await vi.waitFor(() => expect(trashed()).toEqual(['/ws/b.md', '/ws/c.md']))
  })

  it('refuses, without a highlight, dragging a group over one of its own folders', async () => {
    await cmdClick('dir')
    await cmdClick('c.md')
    const dataTransfer = {
      types: ['application/x-melo-node'],
      setData: vi.fn(),
      getData: () => '/ws/c.md',
      dropEffect: '',
      effectAllowed: '',
    }
    await act(async () => {
      row('c.md').dispatchEvent(event('dragstart', { dataTransfer }))
    })
    const dragOver = (name: string) =>
      act(async () => {
        row(name).dispatchEvent(event('dragover', { dataTransfer }))
      })
    await dragOver('dir')
    expect(dataTransfer.dropEffect).toBe('none')
    expect(row('dir').classList.contains('drop-inside')).toBe(false)
    // The tree container must not take over as a workspace-top target either.
    expect(doc.querySelector('.sb-tree.drop-root')).toBeNull()
    await dragOver('other')
    expect(dataTransfer.dropEffect).toBe('move')
    expect(row('other').classList.contains('drop-inside')).toBe(true)
  })

  it('dragging a file inside a selected folder moves that folder', async () => {
    await cmdClick('dir')
    await cmdClick('x.md')
    await drop('/ws/dir/x.md', 'other')
    await vi.waitFor(() => expect(moved()).toEqual(['/ws/dir']))
  })

  it('closes open notes inside a trashed folder, and keeps them when the trash fails', async () => {
    const tab = (id: string) => ({
      id,
      title: id,
      path: id,
      dirty: false,
      saveStatus: 'saved' as const,
      lastSavedAt: null,
    })
    const openIds = () => store.get(tabsAtom).map((t) => t.id)
    store.set(tabsAtom, [tab('/ws/dir/x.md'), tab('/ws/a.md')])
    invoke.mockImplementation(async (channel: unknown) =>
      channel === IpcChannels.InvokeDeleteFile
        ? { success: false, error: 'denied' }
        : { success: true },
    )
    await cmdClick('dir')
    await cmdClick('c.md')
    await pressBackspace()
    await vi.waitFor(() => expect(trashed()).toEqual(['/ws/c.md', '/ws/dir']))
    expect(openIds()).toEqual(['/ws/dir/x.md', '/ws/a.md'])

    invoke.mockImplementation(async () => ({ success: true }))
    store.set(treeRowsAtom, { ids: new Set(['/ws/dir', '/ws/c.md']), anchor: '/ws/c.md' })
    await pressBackspace()
    await vi.waitFor(() => expect(openIds()).toEqual(['/ws/a.md']))
  })
})
