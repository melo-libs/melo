import { createElement } from 'react'
import { parseHTML } from 'linkedom'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSetup } from '@shared/types/agent'
import { agentCommand } from '../../store/agent'
import { AgentWelcome } from './AgentWelcome'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../store/agent', () => ({ agentCommand: vi.fn() }))
vi.mock('./agentError', () => ({ agentErrorText: (message: string) => message }))
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

const setup: AgentSetup = {
  configuration: { provider: 'claude', access: 'native', baseUrl: '', model: '', hasApiKey: false },
  connectionProfiles: {
    claude: { access: 'native', apiConfigured: false },
    codex: { access: 'api', apiConfigured: true },
  },
  runtimeAvailable: true,
  installing: false,
}

it.each([true, false])(
  'chooses an API profile independently of native auth errors, configured=%s',
  async (configured) => {
    const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', window.document)
    const { createRoot } = await import('react-dom/client')
    const { flushSync } = await import('react-dom')
    const root = createRoot(window.document.getElementById('root')!)
    const onProvider = vi.fn().mockResolvedValue(true)
    const onSettings = vi.fn()
    const config = {
      provider: 'codex' as const,
      access: 'api' as const,
      baseUrl: 'https://api.example.com/v1',
      model: 'saved-model',
      apiService: 'custom' as const,
      hasApiKey: true,
    }
    vi.mocked(agentCommand).mockResolvedValue({ setup: { ...setup, configuration: config } })
    try {
      flushSync(() =>
        root.render(
          createElement(AgentWelcome, {
            setup: {
              ...setup,
              connectionProfiles: {
                ...setup.connectionProfiles!,
                codex: { access: 'api', apiConfigured: configured },
              },
            },
            accounts: {
              claude: { status: 'signed-out' },
              codex: configured
                ? { status: 'error', message: 'native auth unavailable' }
                : { status: 'signed-out' },
            },
            busy: false,
            onProvider,
            onSettings,
          }),
        ),
      )
      const button = window.document.querySelectorAll<HTMLButtonElement>(
        '.agent-connect-option button',
      )[1]
      expect(button.textContent).toBe(
        configured ? 'agent.welcomeUseConnection' : 'agent.setupConnection',
      )
      button.click()
      if (configured) {
        await vi.waitFor(() => expect(onProvider).toHaveBeenCalledWith('codex'))
        expect(onSettings).not.toHaveBeenCalled()
      } else {
        expect(onSettings).toHaveBeenCalledWith('codex', 'api')
        expect(onProvider).not.toHaveBeenCalled()
      }
      expect(agentCommand).not.toHaveBeenCalled()
    } finally {
      flushSync(() => root.unmount())
    }
  },
)

it('keeps initial checks neutral and only adds a hint when they take longer', async () => {
  const { window } = parseHTML('<html><body><div id="root"></div></body></html>')
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', window.document)
  const { createRoot } = await import('react-dom/client')
  const { flushSync } = await import('react-dom')
  const root = createRoot(window.document.getElementById('root')!)
  const props = {
    setup: null,
    checking: true,
    accounts: { claude: { status: 'unknown' as const }, codex: { status: 'unknown' as const } },
    busy: false,
    onProvider: vi.fn(),
    onSettings: vi.fn(),
  }
  vi.useFakeTimers()
  try {
    flushSync(() => root.render(createElement(AgentWelcome, props)))
    expect(window.document.querySelector('.agent-welcome-logo')).not.toBeNull()
    expect(window.document.querySelector('.agent-connect-options')).toBeNull()
    expect(window.document.querySelector('button')).toBeNull()
    expect(window.document.querySelector('p')?.style.visibility).toBe('hidden')
    flushSync(() => vi.advanceTimersByTime(1000))
    expect(window.document.querySelector('p')?.textContent).toBe('agent.preparingConnection')
    expect(window.document.querySelector('p')?.style.visibility).toBe('visible')
    flushSync(() => root.render(createElement(AgentWelcome, { ...props, setup, checking: false })))
    expect(window.document.querySelector('.agent-connect-options')).not.toBeNull()
    expect(
      window.document.querySelector('[role="status"][aria-label="agent.preparingConnection"]'),
    ).toBeNull()
    expect(agentCommand).not.toHaveBeenCalled()
  } finally {
    flushSync(() => root.unmount())
    vi.useRealTimers()
  }
})
