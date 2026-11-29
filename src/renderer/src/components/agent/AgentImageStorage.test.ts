import { createElement, Fragment, type ReactNode } from 'react'
import { Provider, atom, createStore } from 'jotai'
import { parseHTML } from 'linkedom'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentCommandResult } from '@shared/types/agent'
import { agentCommand, agentRunningAtom } from '../../store/agent'
import { AgentImageStorage } from './AgentImageStorage'

vi.mock('../../store/agent', () => ({
  agentCommand: vi.fn(),
  agentRunningAtom: atom(false),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, values?: { size: string }) => values?.size ?? key }),
}))
vi.mock('../Toaster', () => ({ toast: vi.fn() }))
vi.mock('./agentError', () => ({ agentErrorText: (code: string) => code }))
vi.mock('@radix-ui/react-popover', () => ({
  Root: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
  Trigger: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
  Portal: () => null,
  Content: () => null,
}))

let cleanup: (() => void) | undefined
afterEach(() => {
  cleanup?.()
  cleanup = undefined
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

async function render() {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', window.document)
  const { createRoot } = await import('react-dom/client')
  const { flushSync } = await import('react-dom')
  const root = createRoot(window.document.getElementById('root')!)
  const store = createStore()
  flushSync(() =>
    root.render(
      createElement(
        Provider,
        { store },
        createElement(AgentImageStorage, {
          disabled: false,
          onClear: vi.fn(async () => true),
        }),
      ),
    ),
  )
  cleanup = () => flushSync(() => root.unmount())
  const button = () => window.document.querySelector('button')!
  const size = () => window.document.querySelector('p')!.textContent
  return { window, store, flushSync, button, size }
}

it('enables image cleanup after a running task adds images without remounting settings', async () => {
  vi.mocked(agentCommand).mockResolvedValue({ imageStorage: { bytes: 0 } })
  const { store, flushSync, button, size } = await render()
  await vi.waitFor(() => expect(size()).toBe('0 B'))
  expect(button().disabled).toBe(true)
  flushSync(() => store.set(agentRunningAtom, true))
  vi.mocked(agentCommand).mockResolvedValue({ imageStorage: { bytes: 2048 } })
  expect(agentCommand).toHaveBeenCalledTimes(1)
  flushSync(() => store.set(agentRunningAtom, false))
  await vi.waitFor(() => expect(size()).toBe('2.0 KB'))
  expect(button().disabled).toBe(false)
})

it('refreshes on window focus and ignores older storage responses', async () => {
  vi.mocked(agentCommand).mockResolvedValueOnce({ imageStorage: { bytes: 0 } })
  const { window, size, button } = await render()
  await vi.waitFor(() => expect(size()).toBe('0 B'))
  let finishOlder!: (value: AgentCommandResult) => void
  vi.mocked(agentCommand).mockImplementationOnce(
    () => new Promise((resolve) => (finishOlder = resolve)),
  )
  window.dispatchEvent(new window.Event('focus'))
  vi.mocked(agentCommand).mockResolvedValueOnce({ imageStorage: { bytes: 4096 } })
  window.dispatchEvent(new window.Event('focus'))
  await vi.waitFor(() => expect(size()).toBe('4.0 KB'))
  finishOlder({ imageStorage: { bytes: 0 } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(size()).toBe('4.0 KB')
  expect(button().disabled).toBe(false)
  cleanup!()
  cleanup = undefined
  window.dispatchEvent(new window.Event('focus'))
  expect(agentCommand).toHaveBeenCalledTimes(3)
})

it('discards a pre-task storage read after a newer task completes', async () => {
  let finishOlder!: (value: AgentCommandResult) => void
  vi.mocked(agentCommand).mockImplementationOnce(
    () => new Promise((resolve) => (finishOlder = resolve)),
  )
  const { store, flushSync, size } = await render()
  flushSync(() => store.set(agentRunningAtom, true))
  vi.mocked(agentCommand).mockResolvedValueOnce({ imageStorage: { bytes: 2048 } })
  flushSync(() => store.set(agentRunningAtom, false))
  await vi.waitFor(() => expect(size()).toBe('2.0 KB'))
  finishOlder({ imageStorage: { bytes: 0 } })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(size()).toBe('2.0 KB')
})
