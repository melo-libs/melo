import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { parseHTML } from 'linkedom'
import { afterEach, expect, it, vi } from 'vitest'
import { NameInput } from './NameInput'

afterEach(() => vi.unstubAllGlobals())

it.each(['', 'old.md'])(
  'keeps the inline editor open during composition (%j)',
  async (defaultValue) => {
    const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', document)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('requestAnimationFrame', vi.fn())
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    window.HTMLInputElement.prototype.setSelectionRange = vi.fn()
    const root = createRoot(document.getElementById('root')!)
    const onCommit = vi.fn()
    try {
      await act(() => root.render(createElement(NameInput, { defaultValue, onCommit })))
      const input = document.querySelector('input')!
      const press = (key: string, composing: boolean, keyCode: number) =>
        input.dispatchEvent(
          Object.assign(new window.Event('keydown', { bubbles: true }), {
            key,
            isComposing: composing,
            keyCode,
          }),
        )
      input.value = '项目'
      press('Enter', true, 13)
      press('Escape', true, 27)
      press('Enter', false, 229)
      expect(onCommit).not.toHaveBeenCalled()
      input.value = '项目计划'
      press('Enter', false, 13)
      expect(onCommit.mock.calls).toEqual([['项目计划']])
    } finally {
      await act(() => root.unmount())
    }
  },
)
