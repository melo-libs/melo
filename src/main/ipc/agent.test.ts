import { beforeEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { AgentConfiguration, AgentCommand } from '../../shared/types/agent'
import { ipcMain } from 'electron'
import { resumeAgent, setupAgentIPC, suspendAgent } from './agent'
import type { createRuntimeFactory } from '../agent/runtime/runtime'
import { testAgentApi } from '../agent/runtime/apiConnection'
import { checkNativeAuthentication } from '../agent/runtime/nativeAuthentication'
import { readAgentImage } from '../libs/agentImage'

const {
  profiles,
  sender,
  settingsSender,
  activity,
  select,
  save,
  reconcile,
  cancel,
  respond,
  invalidate,
  runtimeOptions,
  suspend,
  resume,
  imageRead,
  imageClear,
  imageSize,
  historyMaintenance,
  cleanup,
  nativeLoad,
  refreshSessions,
} = vi.hoisted(() => ({
  profiles: {
    claude: { provider: 'claude', access: 'native', baseUrl: '', model: '', hasApiKey: false },
    codex: { provider: 'codex', access: 'native', baseUrl: '', model: '', hasApiKey: false },
  } as Record<'claude' | 'codex', AgentConfiguration>,
  sender: { mainFrame: {}, send: vi.fn() },
  settingsSender: { mainFrame: {}, send: vi.fn() },
  activity: { running: false, suspensions: new Set<string>() },
  nativeLoad: vi.fn(async () => {}),
  refreshSessions: vi.fn(),
  invalidate: vi.fn(),
  runtimeOptions: {
    current: undefined as Parameters<typeof createRuntimeFactory>[0] | undefined,
  },
  suspend: vi.fn(async () => {}),
  resume: vi.fn(),
  select: vi.fn(),
  save: vi.fn(),
  reconcile: vi.fn(),
  cancel: vi.fn().mockResolvedValue(undefined),
  respond: vi.fn(),
  imageRead: vi.fn(async () => 'data:image/png;base64,aW1hZ2U='),
  imageClear: vi.fn(async () => {}),
  imageSize: vi.fn(async () => 42),
  cleanup: {
    pending: false,
    clearHistory: vi.fn(),
    clearBackups: vi.fn<(owners: Set<string>) => Promise<void>>().mockResolvedValue(undefined),
    owners: { images: new Set<string>(), backups: new Set<string>() },
  },
  historyMaintenance: vi.fn(async (work: () => Promise<void>) => work()),
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/fixture', getAppPath: () => '/fixture', on: vi.fn() },
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  powerMonitor: { on: vi.fn() },
  Notification: { isSupported: () => false },
}))
vi.mock('node:fs', () => ({ mkdirSync: vi.fn() }))
vi.mock('../libs/agentImage', () => ({
  readAgentImage: vi.fn(async () => 'data:image/png;base64,Zml4dHVyZQ=='),
  readAgentImageFile: vi.fn(),
}))
vi.mock('../agent/storage/imageArtifacts', () => ({
  ImageArtifacts: class {
    read = imageRead
    clear = imageClear
    size = imageSize
    prepare = vi.fn()
  },
}))
vi.mock('../windows', () => ({ getMainWindow: () => ({ webContents: sender }) }))
vi.mock('../settingsWindow', () => ({ getSettingsWindow: () => ({ webContents: settingsSender }) }))
vi.mock('../api/indexer', () => ({ activeWorkspaceRoot: () => '/notes' }))
vi.mock('../agent/storage/agentSettings', () => ({
  AgentSettings: class {
    get(provider = 'codex') {
      return profiles[provider as keyof typeof profiles]
    }
    key = vi.fn(() => 'fixture-saved-key')
    select = select
    invalidateApiVerification = invalidate
    setAccess = save
    saveVerifiedApi = save
    removeApiKey = save
    keyHint = vi.fn(() => 'sk-••••••••abcd')
  },
}))
vi.mock('../agent/runtime/runtimeEnvironment', () => ({
  RuntimeEnvironment: class {
    installing = false
    async inspect() {
      const ready = {
        status: 'ready',
        source: 'managed',
        transferred: 0,
        total: 0,
      }
      return { claude: ready, codex: ready }
    }
    async requireProvider() {
      return '/fixture/cli'
    }
    async findNode() {
      return '/fixture/node'
    }
    async requireNode() {
      return '/fixture/node'
    }
  },
}))
vi.mock('../agent/runtime/nativeModels', () => ({
  NativeModels: class {
    load = nativeLoad
    cancel = vi.fn()
    cached() {
      return undefined
    }
  },
}))
vi.mock('../agent/runtime/apiConnection', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agent/runtime/apiConnection')>()),
  testAgentApi: vi.fn(),
}))
vi.mock('../agent/runtime/nativeAuthentication', () => ({ checkNativeAuthentication: vi.fn() }))
vi.mock('../agent/storage/conversationStore', () => ({
  ConversationStore: class {
    get = vi.fn()
    history = vi.fn(() => ({ messages: [] }))
    clearHistory = () => {
      cleanup.clearHistory()
      cleanup.pending = true
    }
    historyCleanupPending = () => cleanup.pending
    historyFileOwners = () => cleanup.owners
    finishHistoryCleanup = () => {
      cleanup.pending = false
    }
  },
}))
vi.mock('../agent/storage/fileIntake', () => ({ FileIntake: class {} }))
vi.mock('../agent/storage/scheduledTaskStore', () => ({
  ScheduledTaskStore: class {
    list = vi.fn(() => [])
    get = vi.fn(() => null)
    save = vi.fn()
    setEnabled = vi.fn()
    delete = vi.fn(() => true)
    close = vi.fn()
  },
}))
vi.mock('../agent/storage/memory', () => ({ MemoryService: class {} }))
vi.mock('../agent/workspace/documentAccess', () => ({ DocumentAccess: class {} }))
vi.mock('../agent/workspace/changeJournal', () => ({
  ChangeJournal: class {
    clearBackups = cleanup.clearBackups
    reconcileAttachments = reconcile
  },
}))
vi.mock('../agent/workspace/workspaceAccess', () => ({ WorkspaceAccess: class {} }))
vi.mock('../agent/mcp/workspaceTools', () => ({ startWorkspaceTools: vi.fn() }))
vi.mock('../agent/runtime/runtime', () => ({
  createRuntimeFactory: vi.fn((options) => {
    runtimeOptions.current = options
  }),
}))
vi.mock('../agent/agentService', () => ({
  AgentService: class {
    constructor(
      ...args: ConstructorParameters<typeof import('../agent/agentService').AgentService>
    ) {
      activity.suspensions = args[4]!
    }
    get running() {
      return activity.running
    }
    open() {
      return { conversation: { workspaceRoot: '/notes' } }
    }
    cancel = cancel
    respond = respond
    suspend(reason = 'workspace') {
      this.pause(reason)
      return suspend()
    }
    assertAvailable() {
      if (activity.suspensions.size) throw new Error('Agent workspace is closing')
    }
    pause(reason: string) {
      activity.suspensions.add(reason)
    }
    resume(reason = 'workspace') {
      activity.suspensions.delete(reason)
      resume()
    }
    current = vi.fn(() => ({ conversation: { workspaceRoot: '/notes' } }))
    refreshSessions = refreshSessions
    maintainHistory = historyMaintenance
  },
}))

beforeEach(() => {
  activity.running = false
  cleanup.pending = false
  activity.suspensions.clear()
  vi.clearAllMocks()
  suspend.mockReset().mockResolvedValue(undefined)
  nativeLoad.mockReset().mockResolvedValue(undefined)
  reconcile.mockReset()
  invalidate.mockReset().mockReturnValue(false)
  for (const provider of ['claude', 'codex'] as const)
    profiles[provider] = { provider, access: 'native', baseUrl: '', model: '', hasApiKey: false }
  vi.mocked(testAgentApi).mockReset()
  vi.mocked(checkNativeAuthentication).mockResolvedValue({ status: 'signed-in' })
  setupAgentIPC()
})

it('loads conversation images without treating them as workspace paths and clears only their storage', async () => {
  const source = 'melo-image:00000000-0000-4000-8000-000000000001/图片.png'
  expect((await invoke({ action: 'image-storage' })).data).toEqual({ imageStorage: { bytes: 42 } })
  expect((await invoke({ action: 'conversation-image-preview', source })).data?.imagePreview).toBe(
    'data:image/png;base64,aW1hZ2U=',
  )
  expect(imageRead).toHaveBeenCalledWith(source)
  expect(
    (await invoke({ action: 'conversation-image-preview', source: 'file:///private/image.png' }))
      .success,
  ).toBe(false)
  expect(imageRead).toHaveBeenCalledTimes(1)
  expect((await invoke({ action: 'clear-images' })).data).toEqual({
    imageStorage: { bytes: 0 },
    imagesCleared: true,
  })
  expect(historyMaintenance).toHaveBeenCalledOnce()
  expect(imageClear).toHaveBeenCalledOnce()
  historyMaintenance.mockRejectedValueOnce(new Error('AGENT_HISTORY_BUSY'))
  expect((await invoke({ action: 'clear-images' })).success).toBe(false)
  expect(imageClear).toHaveBeenCalledOnce()
})

it('publishes cleared history after partial cleanup and retries only files outside current history', async () => {
  cleanup.clearBackups.mockRejectedValueOnce(new Error('locked'))
  const first = await invoke({ action: 'clear-history' }, settingsSender)
  expect(first).toMatchObject({
    success: true,
    data: { history: { messages: [] }, historyCleanupPending: true },
  })
  expect(imageClear).toHaveBeenCalledOnce()
  expect(sender.send).toHaveBeenCalledWith(expect.anything(), {
    kind: 'history',
    historyCleanupPending: true,
  })
  expect((await invoke({ action: 'setup' }, settingsSender)).data.setup.historyCleanupPending).toBe(
    true,
  )
  cleanup.owners = { images: new Set(['new-chat']), backups: new Set(['new-edit']) }
  const retry = await invoke({ action: 'retry-history-cleanup' }, settingsSender)
  expect(retry).toMatchObject({ success: true, data: { historyCleanupPending: false } })
  expect(retry.data.history).toBeUndefined()
  expect(imageClear).toHaveBeenLastCalledWith(new Set(['new-chat']))
  expect(cleanup.clearBackups).toHaveBeenLastCalledWith(new Set(['new-edit']))
  expect(cleanup.clearHistory).toHaveBeenCalledOnce()
})

it('keeps stop and permission denial available when attachment reconciliation fails', async () => {
  const conversationId = '00000000-0000-4000-8000-000000000001'
  const permissionId = '00000000-0000-4000-8000-000000000002'
  reconcile.mockImplementation(() => {
    throw new Error('registry sync failed')
  })
  expect((await invoke({ action: 'draft-attachments', workspaceRoot: '/notes' })).success).toBe(
    false,
  )
  reconcile.mockClear()
  expect((await invoke({ action: 'cancel', conversationId })).success).toBe(true)
  expect(
    (
      await invoke({
        action: 'permission',
        conversationId,
        permissionId,
        allow: false,
      })
    ).success,
  ).toBe(true)
  expect(cancel).toHaveBeenCalledWith(conversationId)
  expect(respond).toHaveBeenCalledWith(conversationId, permissionId, false, undefined)
  expect(reconcile).not.toHaveBeenCalled()
})

function invoke(command: AgentCommand, source = sender) {
  const handler = vi.mocked(ipcMain.handle).mock.calls[0][1]
  return handler(
    { sender: source, senderFrame: source.mainFrame } as unknown as IpcMainInvokeEvent,
    command,
  )
}

it('allows settings to manage profiles and conversation data without access to editor commands', async () => {
  expect((await invoke({ action: 'setup', provider: 'claude' }, settingsSender)).success).toBe(true)
  expect(select).not.toHaveBeenCalled()
  for (const command of [
    { action: 'current', workspaceRoot: '/notes' },
    { action: 'history' },
    { action: 'select-provider', provider: 'claude' },
    { action: 'image-preview', workspaceRoot: '/notes', source: '.assets/a.png' },
  ] as const)
    expect((await invoke(command, settingsSender)).error).toBe('Invalid agent sender')
  const response = await invoke({ action: 'clear-images' }, settingsSender)
  expect(response.success).toBe(true)
  expect(sender.send).toHaveBeenCalledWith('on-agent-settings-changed', { kind: 'images' })
})

it('holds a single cross-window configuration mutation and releases it after validation fails', async () => {
  activity.running = true
  expect(
    (await invoke({ action: 'set-access', provider: 'codex', access: 'native' }, settingsSender))
      .error,
  ).toBe('AGENT_CONFIGURATION_BUSY')
  expect(save).not.toHaveBeenCalled()
  activity.running = false
  let reject!: (error: Error) => void
  vi.mocked(testAgentApi).mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail
      }),
  )
  const first = invoke(
    {
      action: 'configure',
      provider: 'claude',
      access: 'api',
      baseUrl: 'https://api.deepseek.com/anthropic',
      apiService: 'deepseek',
      apiKey: 'fixture-key',
      model: 'deepseek-flash',
    },
    settingsSender,
  )
  await vi.waitFor(() => expect(reject).toBeTypeOf('function'))
  expect(activity.suspensions.size).toBe(0)
  expect((await invoke({ action: 'set-access', provider: 'codex', access: 'native' })).error).toBe(
    'AGENT_CONFIGURATION_BUSY',
  )
  reject(new Error('AGENT_API_AUTH_FAILED'))
  expect((await first).success).toBe(false)
  expect(
    (await invoke({ action: 'set-access', provider: 'codex', access: 'native' })).success,
  ).toBe(true)
})

it('preserves a turn that starts during API verification and leaves the saved connection intact', async () => {
  vi.mocked(testAgentApi).mockImplementationOnce(async () => {
    expect(activity.suspensions.size).toBe(0)
    activity.running = true
  })
  const result = await invoke(
    {
      action: 'configure',
      provider: 'claude',
      access: 'api',
      apiService: 'deepseek',
      baseUrl: 'https://api.deepseek.com/anthropic',
      model: 'deepseek-flash',
      apiKey: 'test-fixture',
    },
    settingsSender,
  )
  expect(result.error).toBe('AGENT_CONFIGURATION_BUSY')
  expect(suspend).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('lets settings remove a key only while idle and publishes the changed profile', async () => {
  activity.running = true
  expect(
    (await invoke({ action: 'remove-api-key', provider: 'claude' }, settingsSender)).error,
  ).toBe('AGENT_CONFIGURATION_BUSY')
  expect(save).not.toHaveBeenCalled()
  activity.running = false
  const result = await invoke({ action: 'remove-api-key', provider: 'claude' }, settingsSender)
  expect(result.success).toBe(true)
  expect(save).toHaveBeenCalledWith('claude')
  expect(sender.send).toHaveBeenCalledWith('on-agent-settings-changed', {
    kind: 'configuration',
    provider: 'claude',
  })
  expect(activity.suspensions.size).toBe(0)
})

it('returns only the display hint when Settings asks to identify a saved key', async () => {
  expect(await invoke({ action: 'api-key-hint', provider: 'claude' }, settingsSender)).toEqual({
    success: true,
    data: { apiKeyHint: 'sk-••••••••abcd' },
  })
})

it('rejects unsupported commands without exposing the validation schema', async () => {
  expect(
    await invoke({ action: 'unsupported-action' } as unknown as AgentCommand, settingsSender),
  ).toEqual({ success: false, error: 'AGENT_INVALID_COMMAND' })
})

it.each(['model', 'thought_level'] as const)(
  'changes native %s for future turns while another conversation is running',
  async (category) => {
    activity.running = true
    const result = await invoke({
      action: 'native-option',
      provider: 'codex',
      category,
      value: 'fixture-option',
    })
    expect(result.success).toBe(true)
    expect(nativeLoad).toHaveBeenCalledWith('codex', { category, value: 'fixture-option' })
    expect(refreshSessions).toHaveBeenCalledOnce()
    expect(suspend).not.toHaveBeenCalled()
    expect(activity.suspensions.size).toBe(0)
  },
)

it.each(['workspace', 'window'])(
  'keeps the %s suspension effective during a native option change',
  async (reason) => {
    await suspendAgent(reason)
    expect(
      (
        await invoke({
          action: 'native-option',
          provider: 'codex',
          category: 'model',
          value: 'fixture-model',
        })
      ).error,
    ).toBe('Agent workspace is closing')
    expect(nativeLoad).not.toHaveBeenCalled()
    expect(activity.suspensions).toEqual(new Set([reason]))
    expect((await invoke({ action: 'native-options', provider: 'codex' })).success).toBe(false)
    resumeAgent(reason)
    expect((await invoke({ action: 'native-options', provider: 'codex' })).success).toBe(true)
  },
)

it('allows retry after loading a native option fails', async () => {
  nativeLoad.mockRejectedValueOnce(new Error('native option unavailable'))
  const command = {
    action: 'native-option',
    provider: 'codex',
    category: 'model',
    value: 'fixture-model',
  } as const
  expect((await invoke(command)).success).toBe(false)
  expect(activity.suspensions.size).toBe(0)
  expect((await invoke(command)).success).toBe(true)
})

it('serves message images only for the active workspace', async () => {
  const result = await invoke({
    action: 'image-preview',
    workspaceRoot: '/notes',
    source: '.assets/a.png',
  })
  expect(result).toMatchObject({
    success: true,
    data: { imagePreview: 'data:image/png;base64,Zml4dHVyZQ==' },
  })
  expect(readAgentImage).toHaveBeenCalledWith('/notes', '.assets/a.png')
  vi.mocked(readAgentImage).mockClear()
  expect(
    (await invoke({ action: 'image-preview', workspaceRoot: '/other', source: '.assets/a.png' }))
      .success,
  ).toBe(false)
  expect(readAgentImage).not.toHaveBeenCalled()
})

it('switches providers without waiting for a CLI account check', async () => {
  vi.mocked(checkNativeAuthentication).mockImplementation(() => new Promise(() => {}))
  const result = await invoke({ action: 'select-provider', provider: 'claude' })
  expect(select).toHaveBeenCalledWith('claude')
  expect(result.success).toBe(true)
  expect(result.data.setup.configuration.provider).toBe('claude')
  expect(result.data.setup.connectionProfiles).toEqual({
    claude: { access: 'native', apiConfigured: false },
    codex: { access: 'native', apiConfigured: false },
  })
  expect(checkNativeAuthentication).not.toHaveBeenCalled()
})

it('saves an account-mode switch without waiting for a CLI account check', async () => {
  vi.mocked(checkNativeAuthentication).mockImplementation(() => new Promise(() => {}))
  const result = await invoke({
    action: 'set-access',
    provider: 'codex',
    access: 'native',
  })
  expect(result.success).toBe(true)
  expect(save).toHaveBeenCalled()
  expect(checkNativeAuthentication).not.toHaveBeenCalled()
})

it('returns configuration without probing accounts and checks only on the dedicated command', async () => {
  const initial = await invoke({ action: 'setup', provider: 'codex' })
  expect(initial.success).toBe(true)
  expect(checkNativeAuthentication).not.toHaveBeenCalled()
  const refresh = await invoke({ action: 'check-sign-in', provider: 'claude' })
  expect(refresh.data.authentication).toEqual({ status: 'signed-in' })
  expect(checkNativeAuthentication).toHaveBeenCalledTimes(1)
  expect(checkNativeAuthentication).toHaveBeenCalledWith('/fixture/cli', 'claude', '/fixture/node')
})

it.each([true, false])(
  'only persists verified API configuration when the probe succeeds: %s',
  async (success) => {
    vi.mocked(testAgentApi).mockReset()
    if (success) vi.mocked(testAgentApi).mockResolvedValue(undefined)
    else vi.mocked(testAgentApi).mockRejectedValue(new Error('AGENT_API_AUTH_FAILED'))
    const result = await invoke({
      action: 'configure',
      provider: 'codex',
      access: 'api',
      apiService: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'fixture-model',
      apiKey: 'fixture-key',
    })
    expect(result.success).toBe(success)
    expect(testAgentApi).toHaveBeenCalledTimes(1)
    if (success)
      expect(save).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'fixture-model', apiKey: 'fixture-key' }),
      )
    else {
      expect(save).not.toHaveBeenCalled()
      expect(result.error).toBe('AGENT_API_AUTH_FAILED')
    }
  },
)

it.each(['different-endpoint', 'different-product'])(
  'does not reuse saved credentials for %s',
  async (change) => {
    profiles.claude = {
      provider: 'claude',
      access: 'api',
      baseUrl: 'https://open.bigmodel.cn/api/anthropic',
      model: 'glm-5.3',
      hasApiKey: true,
      apiService: 'zhipu',
      apiVerified: true,
    }
    const result = await invoke({
      action: 'configure',
      provider: 'claude',
      access: 'api',
      baseUrl: change === 'different-endpoint' ? 'https://other.example' : profiles.claude.baseUrl,
      model: 'glm-5.3',
      apiService: change === 'different-endpoint' ? 'custom' : 'zhipu-coding',
    })
    expect(result.success).toBe(false)
    expect(result.error).toBe('AGENT_API_KEY_REQUIRED')
    expect(testAgentApi).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  },
)

it.each([true, false])(
  'publishes verification invalidation only when the rejected runtime credentials still match: %s',
  (changed) => {
    invalidate.mockReturnValue(changed)
    const configuration: AgentConfiguration = {
      provider: 'claude',
      access: 'api',
      baseUrl: 'https://api.deepseek.com/anthropic',
      model: 'deepseek-flash',
      apiService: 'deepseek',
      hasApiKey: true,
      apiVerified: true,
    }
    runtimeOptions.current!.onApiAuthenticationFailed!(configuration, 'private-fixture-key')
    expect(invalidate).toHaveBeenCalledWith({ ...configuration, apiKey: 'private-fixture-key' })
    if (changed) {
      expect(sender.send).toHaveBeenCalledWith('on-agent-api-verification-invalidated', {
        provider: 'claude',
        baseUrl: configuration.baseUrl,
        model: configuration.model,
        apiService: 'deepseek',
      })
      expect(JSON.stringify(sender.send.mock.calls)).not.toContain('private-fixture-key')
    } else expect(sender.send).not.toHaveBeenCalled()
  },
)

it.each(['success', 'AGENT_API_AUTH_FAILED', 'AGENT_API_NETWORK_ERROR'] as const)(
  'tests only the saved API profile without reconfiguring the active runtime: %s',
  async (outcome) => {
    profiles.claude = {
      provider: 'claude',
      access: 'api',
      baseUrl: 'https://api.deepseek.com/anthropic',
      model: 'deepseek-flash',
      apiService: 'deepseek',
      hasApiKey: true,
      apiVerified: true,
    }
    const saved = { ...profiles.claude }
    if (outcome === 'success') vi.mocked(testAgentApi).mockResolvedValue(undefined)
    else vi.mocked(testAgentApi).mockRejectedValue(new Error(outcome))
    const result = await invoke({ action: 'test-connection', provider: 'claude' })
    expect(testAgentApi).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'claude',
        baseUrl: saved.baseUrl,
        model: saved.model,
        apiKey: 'fixture-saved-key',
      }),
    )
    expect(result.success).toBe(outcome === 'success')
    expect(save).not.toHaveBeenCalled()
    expect(suspend).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
    expect(profiles.claude).toEqual(saved)
    if (outcome === 'AGENT_API_AUTH_FAILED')
      expect(invalidate).toHaveBeenCalledWith(
        expect.objectContaining({ apiKey: 'fixture-saved-key' }),
      )
    else expect(invalidate).not.toHaveBeenCalled()
  },
)

it('rejects an invalid replacement key before stopping the runtime or overwriting the saved connection', async () => {
  profiles.claude = {
    provider: 'claude',
    access: 'api',
    baseUrl: 'https://api.deepseek.com/anthropic',
    model: 'deepseek-flash',
    apiService: 'deepseek',
    hasApiKey: true,
    apiVerified: true,
  }
  vi.mocked(testAgentApi).mockRejectedValue(new Error('AGENT_API_AUTH_FAILED'))
  const saved = { ...profiles.claude }
  const result = await invoke({
    action: 'configure',
    provider: 'claude',
    access: 'api',
    baseUrl: saved.baseUrl,
    model: saved.model,
    apiService: 'deepseek',
    apiKey: 'wrong-replacement',
  })
  expect(result.success).toBe(false)
  expect(save).not.toHaveBeenCalled()
  expect(suspend).not.toHaveBeenCalled()
  expect(result.data?.setup?.configuration).toEqual(saved)
})
