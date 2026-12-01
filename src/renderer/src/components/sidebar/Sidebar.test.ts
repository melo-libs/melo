import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createStore, Provider } from 'jotai'
import { parseHTML } from 'linkedom'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { en } from '@shared/locales/en'
import { activeTabIdAtom } from '../../store/editor'
import { treeRowsAtom, workspacePathAtom, workspaceTreeAtom } from '../../store/workspace'
import { Sidebar } from './Sidebar'
import type { FileNode } from './types'

vi.mock('../Toaster', () => ({ toast: vi.fn() }))

const tree: FileNode[] = [
  { id: '/ws/a.md', name: 'a.md', kind: 'md' },
  { id: '/ws/b.md', name: 'b.md', kind: 'md' },
  { id: '/ws/c.md', name: 'c.md', kind: 'md' },
]

describe('sidebar multi-selection', () => {
  let root: Root
  let doc: Document
  let win: Window & typeof globalThis
  let store: ReturnType<typeof createStore>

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
        invoke: vi.fn(async () => ({ success: true })),
        on: vi.fn(() => vi.fn()),
        send: vi.fn(),
        channels: {},
      },
    })
    store = createStore()
    store.set(workspacePathAtom, '/ws')
    store.set(workspaceTreeAtom, tree)
    store.set(activeTabIdAtom, '/ws/a.md')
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
  const row = (name: string) =>
    [...doc.querySelectorAll<HTMLElement>('.tree-row')].find((el) =>
      el.textContent?.includes(name),
    )!
  const cmdClick = (name: string) =>
    act(async () => {
      row(name).dispatchEvent(event('click', { metaKey: true }))
    })
  const selected = () => [...store.get(treeRowsAtom).ids].sort()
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
})
