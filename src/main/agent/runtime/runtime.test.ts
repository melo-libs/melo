import { mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { RequestError } from '@agentclientprotocol/sdk'
import { expect, it, vi } from 'vitest'
import { apiModelConnection } from '../../../shared/agentApi'
import { createRuntimeFactory, toolSubject } from './runtime'
import { AcpConnection } from './acpConnection'
import type { AcpConnectionOptions } from './acpConnection'
import { RuntimeEnvironment } from './runtimeEnvironment'
import { startWorkspaceTools } from '../mcp/workspaceTools'
import { ApprovalUnavailableError } from '../approval'

it.each([
  { kind: 'execute', allow: true, cancel: false, unavailable: false },
  { kind: 'execute', allow: false, cancel: false, unavailable: false },
  { kind: 'execute', allow: true, cancel: true, unavailable: false },
  { kind: 'edit', allow: true, cancel: false, unavailable: false },
  { kind: 'delete', allow: false, cancel: false, unavailable: false },
  { kind: 'read', allow: true, cancel: false, unavailable: false },
  { kind: 'execute', allow: false, cancel: false, unavailable: 'timed-out' },
  { kind: 'execute', allow: false, cancel: false, unavailable: 'expired' },
] as const)(
  'routes native $kind permission through Melo (allow=$allow, cancel=$cancel, unavailable=$unavailable)',
  async ({ kind, allow, cancel, unavailable }) => {
    const environment = new RuntimeEnvironment('unused')
    vi.spyOn(environment, 'requireNode').mockResolvedValue(process.execPath)
    vi.spyOn(environment, 'requireProvider').mockResolvedValue('/fixture/cli')
    let handlers!: AcpConnectionOptions
    vi.spyOn(AcpConnection, 'start').mockImplementation(async (options) => {
      handlers = options
      return {
        createSession: async () => ({ sessionId: 'fixture' }),
        setConfigOption: async () => [],
        closeSession: async () => {},
        close: async () => {},
      } as unknown as AcpConnection
    })
    const controller = new AbortController()
    const authorize = vi.fn(async () => {
      if (unavailable) throw new ApprovalUnavailableError(unavailable)
      if (cancel) controller.abort()
      return allow
    })
    const onEvent = vi.fn()
    const factory = createRuntimeFactory({
      environment,
      codexLauncher: '',
      configuration: () => ({
        provider: 'claude',
        access: 'native',
        baseUrl: '',
        model: '',
        hasApiKey: false,
      }),
      apiKey: () => undefined,
      tools: async () => ({
        config: { type: 'http', name: 'fixture', url: 'http://127.0.0.1:1234', headers: [] },
        busy: false,
        close: async () => {},
      }),
    })
    try {
      const runtime = await factory({
        conversation: {
          id: 'fixture',
          workspaceRoot: process.cwd(),
          provider: 'claude',
          title: '',
          updatedAt: 1,
        },
        signal: controller.signal,
        isActive: () => true,
        authorize,
        onEvent,
      })
      handlers.onUpdate({
        sessionId: 'fixture',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'native',
          title: 'Native action',
          kind,
          locations: [{ path: '/fixture/report.pdf' }],
          status: 'pending',
        },
      })
      expect(onEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'tool',
          activity: { kind, target: '/fixture/report.pdf' },
        }),
      )
      handlers.onUpdate({
        sessionId: 'fixture',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'native',
          rawInput: { file_path: '/fixture/final.pdf' },
          status: 'completed',
        },
      })
      expect(onEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({
          activity: { kind, target: '/fixture/final.pdf' },
          status: 'completed',
        }),
      )
      const decision = handlers.onPermission!({
        sessionId: 'fixture',
        toolCall: {
          toolCallId: 'native',
          kind,
          title: 'Native action',
          rawInput: { command: 'fixture command' },
        },
        options: [
          { optionId: 'always', kind: 'allow_always', name: 'Always' },
          { optionId: 'once', kind: 'allow_once', name: 'Once' },
          { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
        ],
      })
      expect(authorize).toHaveBeenCalledWith({
        kind: 'native',
        title: 'Native action',
        detail: JSON.stringify({ command: 'fixture command' }),
      })
      if (unavailable) {
        await expect(decision).rejects.toMatchObject({
          code: RequestError.requestCancelled().code,
          message: expect.stringContaining(new ApprovalUnavailableError(unavailable).message),
        })
      } else {
        await expect(decision).resolves.toEqual({
          outcome:
            allow && !cancel ? { outcome: 'selected', optionId: 'once' } : { outcome: 'cancelled' },
        })
      }
      await runtime.close()
    } finally {
      await factory.close!()
      vi.restoreAllMocks()
    }
  },
)

it('reuses the prepared adapter while giving each turn fresh tools, callbacks and session context', async () => {
  const environment = new RuntimeEnvironment('unused')
  vi.spyOn(environment, 'requireNode').mockResolvedValue(process.execPath)
  vi.spyOn(environment, 'requireProvider').mockResolvedValue('/fixture/cli')
  let handlers!: AcpConnectionOptions
  let sequence = 0
  const createSession = vi.fn(async () => ({ sessionId: String(++sequence) }))
  const closeSession = vi.fn(async () => {})
  const close = vi.fn(async () => {})
  const start = vi.spyOn(AcpConnection, 'start').mockImplementation(async (options) => {
    handlers = options
    return {
      createSession,
      setConfigOption: async () => [],
      closeSession,
      close,
      prompt: async (prompt: { text: string }[]) => {
        handlers.onUpdate({
          sessionId: String(sequence),
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: `about ${prompt[0].text}` },
          },
        })
        handlers.onUpdate({
          sessionId: String(sequence),
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: prompt[0].text },
          },
        })
        return { stopReason: 'end_turn' }
      },
    } as unknown as AcpConnection
  })
  const toolClosures: ReturnType<typeof vi.fn>[] = []
  const factory = createRuntimeFactory({
    environment,
    codexLauncher: '',
    configuration: () => ({
      provider: 'claude',
      access: 'native',
      baseUrl: '',
      model: '',
      hasApiKey: false,
    }),
    apiKey: () => undefined,
    tools: async () => {
      const close = vi.fn(async () => {})
      toolClosures.push(close)
      return {
        config: {
          type: 'http',
          name: `turn-${toolClosures.length}`,
          url: `http://127.0.0.1:${1234 + toolClosures.length}`,
          headers: [],
        },
        busy: false,
        close,
      }
    },
  })
  const conversation = {
    id: 'test',
    workspaceRoot: process.cwd(),
    provider: 'claude' as const,
    title: '',
    updatedAt: 1,
  }
  const firstEvents = vi.fn(),
    secondEvents = vi.fn()
  try {
    await factory.prepare!(conversation)
    expect(createSession).not.toHaveBeenCalled()
    for (const [text, onEvent] of [
      ['first', firstEvents],
      ['second', secondEvents],
    ] as const) {
      const runtime = await factory({
        conversation,
        signal: new AbortController().signal,
        isActive: () => true,
        authorize: async () => false,
        onEvent,
      })
      await runtime.prompt(text, new AbortController().signal)
      await runtime.close()
    }
    expect(start).toHaveBeenCalledTimes(1)
    expect(createSession).toHaveBeenCalledTimes(2)
    expect(closeSession).toHaveBeenCalledTimes(2)
    expect(firstEvents.mock.calls).toEqual([
      [{ type: 'thought', text: 'about first' }],
      [{ type: 'text', text: 'first' }],
    ])
    expect(secondEvents.mock.calls).toEqual([
      [{ type: 'thought', text: 'about second' }],
      [{ type: 'text', text: 'second' }],
    ])
    expect(toolClosures.every((close) => close.mock.calls.length === 1)).toBe(true)
    expect(close).not.toHaveBeenCalled()
  } finally {
    await factory.close!()
    vi.restoreAllMocks()
  }
})

it.each(['native', 'api'] as const)(
  'maps late ACP authentication failures for %s access',
  async (access) => {
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'melo-runtime-auth-')))
    const environment = new RuntimeEnvironment(path.join(root, 'runtime'))
    vi.spyOn(environment, 'requireNode').mockResolvedValue(process.execPath)
    vi.spyOn(environment, 'requireProvider').mockResolvedValue('/fixture/cli')
    const close = vi.fn(async () => {})
    const onApiAuthenticationFailed = vi.fn()
    const start = vi.spyOn(AcpConnection, 'start').mockResolvedValue({
      createSession: async () => ({ sessionId: 'fixture' }),
      setConfigOption: async () => [],
      prompt: async () => {
        await Promise.resolve()
        throw RequestError.authRequired()
      },
      close,
      cancel: async () => {},
    } as unknown as AcpConnection)
    let runtime: Awaited<ReturnType<ReturnType<typeof createRuntimeFactory>>> | undefined
    try {
      const factory = createRuntimeFactory({
        onApiAuthenticationFailed,
        environment,
        codexLauncher: '',
        configuration: () => ({
          provider: 'claude',
          access,
          baseUrl: 'https://api.deepseek.com/anthropic',
          model: 'deepseek-flash',
          hasApiKey: access === 'api',
        }),
        apiKey: () => 'fixture-key',
        tools: () =>
          startWorkspaceTools(() => ({
            documents: {
              read: async () => {
                throw new Error('No reads expected')
              },
              edit: async () => {
                throw new Error('No edits expected')
              },
            },
          })),
      })
      runtime = await factory({
        signal: new AbortController().signal,
        isActive: () => true,
        conversation: {
          id: 'fixture',
          workspaceRoot: root,
          provider: 'claude',
          title: '',
          updatedAt: Date.now(),
        },
        onEvent: () => {},
        authorize: async () => false,
      })
      await expect(runtime.prompt('Hello', new AbortController().signal)).rejects.toThrow(
        access === 'native' ? 'AGENT_SIGN_IN_REQUIRED' : 'AGENT_API_AUTH_FAILED',
      )
      if (access === 'api')
        expect(onApiAuthenticationFailed).toHaveBeenCalledWith(
          expect.objectContaining({
            provider: 'claude',
            access: 'api',
            baseUrl: 'https://api.deepseek.com/anthropic',
            model: 'deepseek-flash',
          }),
          'fixture-key',
        )
      else expect(onApiAuthenticationFailed).not.toHaveBeenCalled()
    } finally {
      await runtime?.close()
      start.mockRestore()
      await rm(root, { recursive: true, force: true })
    }
  },
)

it('redacts credentials and maps authentication errors during background preparation', async () => {
  const environment = new RuntimeEnvironment('unused')
  vi.spyOn(environment, 'requireNode').mockResolvedValue(process.execPath)
  vi.spyOn(environment, 'requireProvider').mockResolvedValue('/fixture/cli')
  const onApiAuthenticationFailed = vi.fn()
  const start = vi
    .spyOn(AcpConnection, 'start')
    .mockRejectedValueOnce(new Error('Invalid fixture-key credential'))
    .mockRejectedValueOnce(new Error('AGENT_API_NETWORK_ERROR'))
    .mockRejectedValueOnce(new Error('AGENT_API_PAYMENT_REQUIRED'))
    .mockRejectedValueOnce(RequestError.authRequired())
  const factory = createRuntimeFactory({
    onApiAuthenticationFailed,
    environment,
    codexLauncher: '',
    configuration: () => ({
      provider: 'claude',
      access: 'api',
      baseUrl: 'http://127.0.0.1',
      model: 'fixture',
      hasApiKey: true,
    }),
    apiKey: () => 'fixture-key',
    tools: vi.fn(),
  })
  const conversation = {
    id: 'test',
    workspaceRoot: process.cwd(),
    provider: 'claude' as const,
    title: '',
    updatedAt: 1,
  }
  try {
    await expect(factory.prepare!(conversation)).rejects.toThrow('Invalid [redacted] credential')
    await expect(factory.prepare!(conversation)).rejects.toThrow('AGENT_API_NETWORK_ERROR')
    await expect(factory.prepare!(conversation)).rejects.toThrow('AGENT_API_PAYMENT_REQUIRED')
    expect(onApiAuthenticationFailed).not.toHaveBeenCalled()
    await expect(factory.prepare!(conversation)).rejects.toThrow('AGENT_API_AUTH_FAILED')
    expect(onApiAuthenticationFailed).toHaveBeenCalledTimes(1)
    expect(onApiAuthenticationFailed).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'fixture', baseUrl: 'http://127.0.0.1' }),
      'fixture-key',
    )
  } finally {
    await factory.close!()
    start.mockRestore()
    vi.restoreAllMocks()
  }
})

it('uses the conversation API model for both warmup and the next session, scoped to its connection', async () => {
  const environment = new RuntimeEnvironment('unused')
  vi.spyOn(environment, 'requireNode').mockResolvedValue(process.execPath)
  vi.spyOn(environment, 'requireProvider').mockResolvedValue('/fixture/cli')
  const start = vi.spyOn(AcpConnection, 'start').mockImplementation(
    async () =>
      ({
        createSession: async () => ({ sessionId: 'fixture' }),
        setConfigOption: async () => [],
        closeSession: async () => {},
        close: async () => {},
      }) as unknown as AcpConnection,
  )
  const configuration = {
    provider: 'claude',
    access: 'api',
    apiService: 'deepseek',
    baseUrl: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-flash',
    hasApiKey: true,
  } as const
  const factory = createRuntimeFactory({
    environment,
    codexLauncher: '',
    configuration: () => configuration,
    apiKey: () => 'fixture-key',
    tools: async () => ({
      config: { type: 'http', name: 'fixture', url: 'http://127.0.0.1:1234', headers: [] },
      busy: false,
      close: async () => {},
    }),
  })
  const conversation = {
    id: 'fixture',
    workspaceRoot: process.cwd(),
    title: '',
    updatedAt: 1,
    provider: configuration.provider,
    apiModelConnection: apiModelConnection(configuration),
    apiModel: 'deepseek-v4-pro',
  }
  try {
    await factory.prepare!(conversation)
    const runtime = await factory({
      conversation,
      signal: new AbortController().signal,
      isActive: () => true,
      authorize: async () => false,
      onEvent: () => {},
    })
    expect(start).toHaveBeenCalledTimes(1)
    expect(start.mock.calls[0][0].launch.env?.ANTHROPIC_MODEL).toBe(conversation.apiModel)
    await runtime.close()
    await factory.prepare!({ ...conversation, apiModelConnection: 'different endpoint' })
    expect(start.mock.lastCall![0].launch.env?.ANTHROPIC_MODEL).toBe(configuration.model)
  } finally {
    await factory.close!()
    vi.restoreAllMocks()
  }
})

it('names what a step acted on in the user’s terms', () => {
  expect(toolSubject({ directory: '' }, 'claude', 'melo_list_files', 'other')).toEqual({
    target: '.',
  })
  expect(
    toolSubject(
      { server: 'melo', tool: 'melo_list_files', arguments: { directory: 'Projects' } },
      'codex',
      'melo_list_files',
      'other',
    ),
  ).toEqual({ target: 'Projects' })
  expect(toolSubject({ query: '跟进' }, 'claude', 'melo_search', 'search')).toEqual({
    detail: '跟进',
  })
  expect(
    toolSubject(
      { command: 'pdftotext a.pdf -', description: 'Extract PDF text' },
      'claude',
      undefined,
      'execute',
    ),
  ).toEqual({ detail: 'Extract PDF text' })
  expect(
    toolSubject(
      { command: 'ls', command_description: 'List files' },
      'claude',
      undefined,
      'execute',
    ),
  ).toEqual({ detail: 'List files' })
  // Native web/code search and web fetch extract subjects from raw input or title.
  expect(toolSubject({ query: 'multica pricing' }, 'claude', undefined, 'search')).toEqual({
    detail: 'multica pricing',
  })
  expect(toolSubject({ pattern: 'AgentActivity' }, 'claude', undefined, 'search')).toEqual({
    detail: 'AgentActivity',
  })
  expect(
    toolSubject(
      { query: null, action: { type: 'search', query: 'multica', queries: null, url: null } },
      'codex',
      undefined,
      'search',
    ),
  ).toEqual({ detail: 'multica' })
  expect(
    toolSubject({ action: 'search', query: 'multica revenue' }, 'codex', undefined, 'search'),
  ).toEqual({ detail: 'multica revenue' })
  expect(
    toolSubject(
      { action: { type: 'search', queries: ['multica', 'multica pricing'] } },
      'codex',
      undefined,
      'search',
    ),
  ).toEqual({ detail: 'multica, multica pricing' })
  expect(
    toolSubject(
      { action: { type: 'open_page', url: 'https://www.multica.ai/pricing?ref=nav' } },
      'codex',
      undefined,
      'search',
    ),
  ).toEqual({ detail: 'multica.ai/pricing' })
  expect(toolSubject({}, 'codex', undefined, 'search', 'Search: "multica"')).toEqual({
    detail: 'multica',
  })
  expect(toolSubject({}, 'codex', undefined, 'search', 'Search for multica')).toEqual({
    detail: 'multica',
  })
  expect(toolSubject({}, 'codex', undefined, 'search', 'Search')).toEqual({})
  expect(
    toolSubject({ url: 'https://www.multica.ai/docs?tab=api' }, 'claude', undefined, 'fetch'),
  ).toEqual({ detail: 'multica.ai/docs' })
  expect(toolSubject({ url: 'file:///etc/passwd' }, 'claude', undefined, 'fetch')).toEqual({})
  expect(toolSubject({}, 'codex', undefined, 'fetch', 'Fetch https://multica.ai/')).toEqual({
    detail: 'multica.ai',
  })
  // Claude ACP sends WebSearch with kind="fetch" and a query input.
  expect(
    toolSubject(
      { query: 'multica product' },
      'claude',
      undefined,
      'fetch',
      'Search "multica product"',
    ),
  ).toEqual({ kind: 'search', detail: 'multica product' })
  expect(toolSubject({}, 'claude', undefined, 'fetch', 'Web search')).toEqual({ kind: 'search' })
  // A command without a stated purpose and an unrelated tool add nothing.
  expect(toolSubject({ command: 'ls' }, 'codex', undefined, 'execute')).toEqual({})
  expect(toolSubject({ file_path: 'a.md' }, 'claude', undefined, 'read')).toEqual({})
})
