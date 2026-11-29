import { createElement, type ComponentProps } from 'react'
import { Provider, atom, createStore } from 'jotai'
import { parseHTML } from 'linkedom'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSetup, AgentCommandResult } from '@shared/types/agent'
import type { SettingsTarget } from '@shared/types/settings'
import { agentCommand, agentSettingsProviderAtom, agentSetupAtom } from '../../store/agent'
import { settingsTargetAtom } from '../../store/settings'
import { AgentSettings } from '../agent/AgentSettings'
import { AIPane } from './AIPane'

vi.mock('../../store/agent', () => ({
  agentCommand: vi.fn(),
  agentSetupAtom: atom<AgentSetup | null>(null),
  agentSettingsProviderAtom: atom<'claude' | 'codex' | null>(null),
  agentConfigurationBusyAtom: atom(false),
  agentRunningAtom: atom(false),
  agentSettingsErrorAtom: atom(''),
}))
vi.mock('../../store/settings', () => ({ settingsTargetAtom: atom<SettingsTarget | null>(null) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../agent/agentError', () => ({ agentErrorText: (code: string) => code }))
vi.mock('../agent/useAgentAccounts', () => ({
  useAgentAccounts: () => ({ accounts: {}, check: vi.fn(), login: vi.fn() }),
}))
vi.mock('../agent/AgentSettings', () => ({
  AgentSettings: (props: ComponentProps<typeof AgentSettings>) =>
    createElement(
      'form',
      { 'data-access': props.accessRequest?.access },
      createElement('input', { defaultValue: 'draft' }),
      ...(['claude', 'codex'] as const).map((provider) =>
        createElement(
          'button',
          {
            key: provider,
            type: 'button',
            disabled: props.disabled,
            'aria-pressed': provider === propsProvider(),
            onClick: () => props.onProviderChange(provider),
          },
          provider,
        ),
      ),
    ),
}))

let dispose: (() => void) | undefined
let propsProvider: () => 'claude' | 'codex'
afterEach(() => {
  dispose?.()
  dispose = undefined
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})
const setup = (provider: 'claude' | 'codex'): AgentSetup => ({
  configuration: { provider, access: 'native', baseUrl: '', model: '', hasApiKey: false },
  runtimeAvailable: true,
  installing: false,
})
async function render() {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', window.document)
  const store = createStore()
  store.set(agentSetupAtom, setup('claude'))
  store.set(agentSettingsProviderAtom, 'claude')
  propsProvider = () => store.get(agentSetupAtom)!.configuration.provider
  vi.mocked(agentCommand).mockResolvedValue({ setup: setup('claude') })
  const { createRoot } = await import('react-dom/client')
  const { flushSync } = await import('react-dom')
  const root = createRoot(window.document.getElementById('root')!)
  flushSync(() => root.render(createElement(Provider, { store }, createElement(AIPane))))
  dispose = () => flushSync(() => root.unmount())
  await vi.waitFor(() =>
    expect(window.document.querySelector('.prefs-ai')?.getAttribute('aria-busy')).toBe('false'),
  )
  const choose = (provider: string) =>
    flushSync(() =>
      [...window.document.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === provider)!
        .click(),
    )
  return { window, store, flushSync, choose }
}

it('keeps the current form mounted while the next harness loads, then switches once ready', async () => {
  const { window, store, choose } = await render()
  const original = window.document.querySelector('form')
  let finish!: (result: AgentCommandResult) => void
  vi.mocked(agentCommand).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  choose('codex')
  expect(window.document.querySelector('form')).toBe(original)
  expect(original!.parentElement!.inert).toBe(true)
  expect(window.document.querySelector('[role="status"]')).toBeNull()
  expect(window.document.querySelector('.prefs-ai')?.getAttribute('aria-busy')).toBe('true')
  expect(store.get(agentSettingsProviderAtom)).toBe('codex')
  store.set(agentSetupAtom, setup('codex'))
  finish({ setup: setup('codex') })
  await vi.waitFor(() =>
    expect(window.document.querySelector('.prefs-ai')?.getAttribute('aria-busy')).toBe('false'),
  )
  expect(window.document.querySelector('button[aria-pressed="true"]')?.textContent).toBe('codex')
})

it('keeps the previous profile usable after a failure and lets the same selection be retried', async () => {
  const { window, store, choose } = await render()
  const original = window.document.querySelector('form')
  vi.mocked(agentCommand).mockRejectedValueOnce(new Error('setup failed'))
  choose('codex')
  await vi.waitFor(() =>
    expect(window.document.querySelector('[role="alert"]')?.textContent).toBe('setup failed'),
  )
  expect(window.document.querySelector('form')).toBe(original)
  expect(store.get(agentSettingsProviderAtom)).toBe('claude')
  expect(window.document.querySelector<HTMLButtonElement>('button')!.disabled).toBe(false)
  vi.mocked(agentCommand).mockImplementationOnce(async () => {
    store.set(agentSetupAtom, setup('codex'))
    return { setup: setup('codex') }
  })
  choose('codex')
  await vi.waitFor(() =>
    expect(window.document.querySelector('.prefs-ai')?.getAttribute('aria-busy')).toBe('false'),
  )
  expect(window.document.querySelector('[role="alert"]')).toBeNull()
})

it('refreshes the requested profile if its setup response was superseded in the shared store', async () => {
  const { window, store, choose } = await render()
  vi.mocked(agentCommand)
    .mockResolvedValueOnce({ setup: setup('codex') })
    .mockImplementationOnce(async () => {
      store.set(agentSetupAtom, setup('codex'))
      return { setup: setup('codex') }
    })
  choose('codex')
  await vi.waitFor(() =>
    expect(window.document.querySelector('.prefs-ai')?.getAttribute('aria-busy')).toBe('false'),
  )
  expect(window.document.querySelector('button[aria-pressed="true"]')?.textContent).toBe('codex')
  expect(store.get(agentSettingsProviderAtom)).toBe('codex')
  expect(
    vi
      .mocked(agentCommand)
      .mock.calls.slice(1)
      .map(([command]) => command),
  ).toEqual([
    { action: 'setup', provider: 'codex' },
    { action: 'setup', provider: 'codex' },
  ])
})

it('ignores a completed switch superseded by a newer Settings destination', async () => {
  const { window, store, flushSync, choose } = await render()
  let finish!: (result: AgentCommandResult) => void
  vi.mocked(agentCommand).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  choose('codex')
  vi.mocked(agentCommand).mockResolvedValueOnce({ setup: setup('claude') })
  flushSync(() =>
    store.set(settingsTargetAtom, { section: 'ai', provider: 'claude', access: 'api' }),
  )
  await vi.waitFor(() =>
    expect(window.document.querySelector('form')?.getAttribute('data-access')).toBe('api'),
  )
  finish({ setup: setup('codex') })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(store.get(agentSettingsProviderAtom)).toBe('claude')
  expect(window.document.querySelector('form')?.getAttribute('data-access')).toBe('api')
})

it('does not pass the previous profile API request into a newly loaded harness', async () => {
  const { window, store, flushSync, choose } = await render()
  vi.mocked(agentCommand).mockResolvedValueOnce({ setup: setup('claude') })
  flushSync(() =>
    store.set(settingsTargetAtom, { section: 'ai', provider: 'claude', access: 'api' }),
  )
  await vi.waitFor(() =>
    expect(window.document.querySelector('form')?.getAttribute('data-access')).toBe('api'),
  )
  let finish!: (result: AgentCommandResult) => void
  vi.mocked(agentCommand).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  choose('codex')
  // A configuration notification can finish before the original switch request.
  flushSync(() => store.set(agentSetupAtom, setup('codex')))
  expect(window.document.querySelector('form')?.getAttribute('data-access')).toBeNull()
  finish({ setup: setup('codex') })
  await vi.waitFor(() =>
    expect(window.document.querySelector('.prefs-ai')?.getAttribute('aria-busy')).toBe('false'),
  )
  expect(window.document.querySelector('form')?.getAttribute('data-access')).toBeNull()
})
