import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentService } from './agentService'
import { ConversationStore } from './storage/conversationStore'
import { MemoryService } from './storage/memory'
import type { RuntimeFactory, RuntimeRequest } from './agentTypes'
import { APPROVAL_TIMEOUT_MS } from './approval'

let root: string
let store: ConversationStore
let memory: MemoryService
let service: AgentService
let request: RuntimeRequest
let prompt: ReturnType<typeof vi.fn>
let factory: ReturnType<typeof vi.fn<RuntimeFactory>>
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'melo-agent-service-')))
  await mkdir(path.join(root, 'user'))
  store = new ConversationStore(path.join(root, 'conversations.db'))
  memory = new MemoryService(path.join(root, 'user'))
  prompt = vi.fn(async () => {
    request.onEvent({ type: 'text', text: 'Answer' })
  })
  factory = vi.fn(async (value) => {
    request = value
    return { prompt, close: vi.fn(async () => {}), closed: false }
  })
  service = new AgentService(store, memory, factory, () => {})
})
afterEach(async () => {
  await service.suspend()
  store.close()
  await rm(root, { recursive: true, force: true })
})

describe('AgentService lifecycle', () => {
  it('refuses image/history cleanup during a task and holds off new turns until cleanup completes', async () => {
    let finish!: () => void
    prompt.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Generate an image', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
    const clear = vi.fn(async () => {})
    await expect(service.maintainHistory(clear)).rejects.toThrow('AGENT_HISTORY_BUSY')
    expect(clear).not.toHaveBeenCalled()
    finish()
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    let release!: () => void
    const cleaning = service.maintainHistory(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(() => service.send(view.conversation.id, 'Another image', {})).toThrow(
      'AGENT_HISTORY_CLEANING',
    )
    await expect(service.maintainHistory(clear)).rejects.toThrow('AGENT_HISTORY_BUSY')
    release()
    await cleaning
    service.send(view.conversation.id, 'Continue', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
    expect(
      store
        .messages(view.conversation.id)
        .some((message) => message.content === 'Generate an image'),
    ).toBe(true)
  })
  it('announces idle only after the last concurrent turn finishes', async () => {
    const notify = vi.fn()
    service = new AgentService(
      store,
      memory,
      factory,
      () => {},
      new Set(),
      undefined,
      undefined,
      notify,
    )
    let finish!: () => void
    prompt.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    const a = service.create(root, 'claude')
    const b = service.create(root, 'codex')
    service.send(a.conversation.id, 'long', {})
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    service.send(b.conversation.id, 'short', {})
    try {
      await vi.waitFor(() => expect(b.status).toBe('idle'))
      expect(notify.mock.calls).toEqual([[true]])
    } finally {
      finish()
    }
    await vi.waitFor(() => expect(notify.mock.calls).toEqual([[true], [false]]))
  })

  it('publishes a fresh completion identity only for successful turns', async () => {
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Hello', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    const first = view.completedTurn
    expect(first).toBeTruthy()
    service.send(view.conversation.id, 'Again', {})
    expect(view.completedTurn).toBeUndefined()
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    expect(view.completedTurn).toBeTruthy()
    expect(view.completedTurn).not.toBe(first)
  })
  it('retains structured tool activity across partial updates and persisted history', async () => {
    prompt.mockImplementationOnce(async () => {
      request.onEvent({
        type: 'tool',
        id: 'read',
        title: 'Read report.pdf',
        status: 'pending',
        activity: { kind: 'read', target: 'Inbox/report.pdf' },
      })
      request.onEvent({
        type: 'tool',
        id: 'read',
        title: 'Read report.pdf',
        status: 'completed',
        activity: { kind: 'read' },
      })
      request.onEvent({ type: 'text', text: 'The file is ready to organize.' })
    })
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Read this file', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    const expected = {
      toolStatus: 'completed',
      toolActivity: { kind: 'read', target: 'Inbox/report.pdf' },
    }
    expect(view.messages.find((message) => message.role === 'tool')).toMatchObject(expected)
    expect(
      store.messages(view.conversation.id).find((message) => message.role === 'tool'),
    ).toMatchObject(expected)
    expect(store.history().messages.find((message) => message.role === 'tool')).toMatchObject(
      expected,
    )
  })
  it('keeps reasoning with the reply it leads to and persists it', async () => {
    prompt.mockImplementationOnce(async () => {
      request.onEvent({ type: 'thought', text: 'Check the ' })
      request.onEvent({ type: 'thought', text: 'Inbox first.' })
      request.onEvent({ type: 'text', text: 'Reading it now.' })
      request.onEvent({ type: 'thought', text: 'Two notes match.' })
      request.onEvent({ type: 'text', text: 'Found two notes.' })
    })
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Find the notes', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    const replies = (messages: { role: string; content: string; thought?: unknown }[]) =>
      messages
        .filter((message) => message.role === 'assistant')
        .map(({ content, thought }) => ({ content, thought }))
    const expected = [
      { content: 'Reading it now.', thought: { text: 'Check the Inbox first.' } },
      { content: 'Found two notes.', thought: { text: 'Two notes match.' } },
    ]
    expect(replies(view.messages)).toMatchObject(expected)
    expect(replies(store.messages(view.conversation.id))).toMatchObject(expected)
    expect(
      store.messages(view.conversation.id).find((message) => message.thought)?.thought?.durationMs,
    ).toBeGreaterThanOrEqual(0)
  })
  it('leaves reasoning-only replies out of history search', async () => {
    prompt.mockImplementationOnce(async () => {
      request.onEvent({ type: 'thought', text: 'Nothing to say yet.' })
    })
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Think about it', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    expect(store.searchHistory('').messages.map((message) => message.role)).toEqual(['user'])
  })
  it('finishes Inbox receipt before starting the Harness and never publishes imports as AI changes', async () => {
    let release!: () => void
    const receiving = new Promise<void>((resolve) => {
      release = resolve
    })
    service = new AgentService(
      store,
      memory,
      factory,
      () => {},
      new Set(),
      undefined,
      async (_conversation, id) => {
        await receiving
        return { id, name: 'booking.pdf', size: 10, path: 'Inbox/booking.pdf' }
      },
    )
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Organize this file', {
      activeFilePath: 'Inbox/The CODE Idea in Melo.md',
      attachments: [{ id: '00000000-0000-4000-8000-000000000001', name: 'booking.pdf', size: 10 }],
    })
    expect(factory).not.toHaveBeenCalled()
    expect(view.messages.find((message) => message.receipt)?.receipt?.files[0].status).toBe(
      'pending',
    )
    release()
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    expect(factory).toHaveBeenCalledOnce()
    expect(view.messages.filter((message) => message.change)).toEqual([])
    expect(
      store.messages(view.conversation.id).find((message) => message.receipt)?.receipt?.files[0],
    ).toMatchObject({ status: 'stored', path: 'Inbox/booking.pdf' })
    expect(prompt.mock.calls[0][0]).toContain('Inbox/booking.pdf')
    expect(prompt.mock.calls[0][0]).toContain(
      'Files attached to THIS message (default request targets',
    )
    expect(prompt.mock.calls[0][0]).toContain(
      'Background editor file at send time (not an attached-file target), relative to workspace: Inbox/The CODE Idea in Melo.md',
    )
    expect(prompt.mock.calls[0][0]).not.toContain(
      'File open in the editor at send time, relative to workspace: Inbox/The CODE Idea in Melo.md',
    )
  })

  it('preserves failed receipt state without handing an unreceived file to the Harness', async () => {
    service = new AgentService(
      store,
      memory,
      factory,
      () => {},
      new Set(),
      undefined,
      async () => {
        throw new Error('AGENT_ATTACHMENT_CAPTURE_FAILED')
      },
    )
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Organize', {
      attachments: [{ id: '00000000-0000-4000-8000-000000000001', name: 'booking.pdf', size: 10 }],
    })
    await vi.waitFor(() => expect(view.status).toBe('error'))
    expect(factory).not.toHaveBeenCalled()
    expect(view.messages.find((message) => message.receipt)?.receipt?.files[0].status).toBe(
      'failed',
    )
  })
  it('keeps a filing discussion across turns without pending approval or an executed change', async () => {
    const view = service.create(root, 'claude')
    prompt.mockImplementationOnce(async () => {
      request.onEvent({
        type: 'text',
        text: 'I suggest Reference/report.pdf because it is reference material. Shall I move it?',
      })
    })
    service.send(view.conversation.id, 'Organize this file', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    expect(view.permission).toBeNull()
    prompt.mockImplementationOnce(async (text) => {
      // The kept session already holds the suggestion; only the new question travels.
      expect(text).not.toContain('I suggest Reference/report.pdf')
      expect(text).toContain('Why Reference?')
      request.onEvent({
        type: 'text',
        text: 'It matches the existing reference documents. This remains a suggestion.',
      })
    })
    service.send(view.conversation.id, 'Why Reference?', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    expect(
      view.messages.some((message) => message.approval || message.change || message.filing),
    ).toBe(false)
    expect(
      store.messages(view.conversation.id).filter((message) => message.role === 'assistant'),
    ).toHaveLength(2)
    expect(factory).toHaveBeenCalledOnce()
  })
  it('keeps window suspension when a workspace refresh resumes its own scope', async () => {
    const view = service.create(root, 'codex')
    await service.suspend('window')
    service.resume('workspace')
    expect(() => service.send(view.conversation.id, 'Should not start', {})).toThrow('closing')
    service.resume('window')
    service.send(view.conversation.id, 'Allowed now', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  })

  it('keeps the previous API model for the next turn when saving a selection fails', async () => {
    const publish = vi.fn()
    service = new AgentService(store, memory, factory, publish)
    const { id } = service.create(root, 'claude').conversation
    service.setApiModel(id, 'connection-a', 'model-a')
    publish.mockClear()
    vi.spyOn(store, 'save').mockImplementationOnce(() => {
      throw new Error('disk full')
    })

    expect(() => service.setApiModel(id, 'connection-b', 'model-b')).toThrow('disk full')
    expect(publish).not.toHaveBeenCalled()
    const previous = { apiModelConnection: 'connection-a', apiModel: 'model-a' }
    expect(store.get(id)).toMatchObject(previous)
    service.send(id, 'Continue', {})
    await vi.waitFor(() => expect(service.open(id).status).toBe('idle'))
    expect(request.conversation).toMatchObject(previous)

    const next = { apiModelConnection: 'connection-b', apiModel: 'model-b' }
    service.setApiModel(id, 'connection-b', 'model-b')
    expect(store.get(id)).toMatchObject(next)
    expect(publish.mock.lastCall![0].conversation).toMatchObject(next)
  })

  it('switches harnesses within a conversation without replacing its history or memory', async () => {
    await memory.write(root, 'user', 'Prefer short answers.')
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'First question', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    await service.setProvider(view.conversation.id, 'codex')
    service.send(view.conversation.id, 'Continue', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
    expect(prompt.mock.calls[1][0]).toContain('First question')
    expect(prompt.mock.calls[1][0]).toContain('Prefer short answers.')
    expect(view.conversation.provider).toBe('codex')
  })
  it('persists one timeline while keeping one harness session between turns', async () => {
    const view = service.create(root, 'codex')
    service.send(view.conversation.id, 'First', {})
    await vi.waitFor(() => expect(service.open(view.conversation.id).status).toBe('idle'))
    service.send(view.conversation.id, 'Second', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
    expect(factory).toHaveBeenCalledOnce()
    expect(prompt.mock.calls[1][0]).not.toContain('Previous conversation')
    await service.suspend()
    expect(store.messages(view.conversation.id).map((message) => message.content)).toEqual([
      'First',
      'Answer',
      'Second',
      'Answer',
    ])
  })
  it('uses the same memory for different harnesses and restores history after disposal', async () => {
    await memory.write(root, 'user', 'Prefer concise responses.')
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Hello', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
    expect(prompt.mock.calls[0][0]).toContain('Prefer concise responses.')
    await service.suspend()
    service.resume()
    service.send(view.conversation.id, 'Continue', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
    expect(prompt.mock.calls[1][0]).toContain('Previous conversation')
    const other = service.create(root, 'codex')
    service.send(other.conversation.id, 'Hello', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(3))
    expect(prompt.mock.calls[2][0]).toContain('Prefer concise responses.')
  })
  it('cancels permission waits and does not delete the conversation', async () => {
    prompt.mockImplementationOnce(async () => {
      request.onEvent({ type: 'tool', id: 'read', title: 'Read note.md', status: 'pending' })
      const allowed = await request.authorize({
        kind: 'native',
        title: 'Edit note',
        detail: 'note.md',
      })
      expect(allowed).toBe(false)
    })
    const view = service.create(root, 'codex')
    service.send(view.conversation.id, 'Edit', {})
    await vi.waitFor(() => expect(service.open(view.conversation.id).permission).not.toBeNull())
    await service.cancel(view.conversation.id)
    expect(service.open(view.conversation.id).status).toBe('idle')
    expect(service.open(view.conversation.id).completedTurn).toBeUndefined()
    expect(store.list(root)).toHaveLength(1)
    expect(store.messages(view.conversation.id).filter((message) => message.stopped)).toHaveLength(
      1,
    )
    const status = () =>
      store.messages(view.conversation.id).find((message) => message.content === 'Read note.md')
        ?.toolStatus
    // A step cut off by the stop did not fail.
    expect(status()).toBe('cancelled')
  })
  it('records no stop when a turn fails on its own', async () => {
    prompt.mockImplementationOnce(async () => {
      request.onEvent({ type: 'tool', id: 'read', title: 'Read note.md', status: 'pending' })
      throw new Error('Harness failed')
    })
    const view = service.create(root, 'codex')
    service.send(view.conversation.id, 'Edit', {})
    await vi.waitFor(() => expect(view.status).toBe('error'))
    expect(store.messages(view.conversation.id).some((message) => message.stopped)).toBe(false)
    const status = () =>
      store.messages(view.conversation.id).find((message) => message.content === 'Read note.md')
        ?.toolStatus
    expect(status()).toBe('failed')
  })
  it('refuses overlapping turns and reports harness failures without losing messages', async () => {
    prompt.mockImplementationOnce(async () => {
      await request.authorize({ kind: 'edit', path: 'note.md', diff: '' })
      throw new Error('Harness failed')
    })
    const view = service.create(root, 'codex')
    service.send(view.conversation.id, 'Edit', {})
    expect(() => service.send(view.conversation.id, 'Again', {})).toThrow('already running')
    await vi.waitFor(() => expect(view.permission).not.toBeNull())
    service.respond(view.conversation.id, view.permission!.id, true)
    await vi.waitFor(() => expect(view.status).toBe('error'))
    expect(view.error).toBe('Harness failed')
    expect(store.messages(view.conversation.id)[0].content).toBe('Edit')
  })
})

it('limits run approval to workspace changes and expires it at completion', async () => {
  prompt.mockImplementationOnce(async () => {
    expect(await request.authorize({ kind: 'create-folder', path: 'Reference' })).toBe(true)
    expect(
      await request.authorize({
        kind: 'move',
        source: 'note.md',
        destination: 'Reference/note.md',
      }),
    ).toBe(true)
    expect(await request.authorize({ kind: 'memory', scope: 'user', content: 'Preference' })).toBe(
      false,
    )
    expect(
      await request.authorize({ kind: 'native', title: 'Create folder', detail: 'Reference' }),
    ).toBe(false)
  })
  const view = service.create(root, 'claude')
  service.send(view.conversation.id, 'Organize', {})
  await vi.waitFor(() => expect(view.permission?.operation.kind).toBe('create-folder'))
  service.respond(view.conversation.id, view.permission!.id, true, true)
  await vi.waitFor(() => expect(view.permission?.operation.kind).toBe('memory'))
  expect(view.allowChanges).toBe(true)
  service.respond(view.conversation.id, view.permission!.id, false)
  await vi.waitFor(() => expect(view.permission?.operation.kind).toBe('native'))
  service.respond(view.conversation.id, view.permission!.id, false)
  await vi.waitFor(() => expect(view.status).toBe('idle'))
  expect(view.allowChanges).toBe(false)
  await service.suspend()
  service.resume()
  expect(service.open(view.conversation.id).allowChanges).toBe(false)
})

it.each([
  { kind: 'memory' as const, scope: 'user' as const, content: 'Preference' },
  { kind: 'native' as const, title: 'Additional access', detail: 'Read outside workspace' },
])('keeps run-approved edits available after a $kind confirmation expires', async (operation) => {
  const applied = vi.fn()
  prompt.mockImplementationOnce(async () => {
    expect(await request.authorize({ kind: 'edit', path: 'note.md', diff: '-old\n+first' })).toBe(
      true,
    )
    applied('first')
    await expect(request.authorize(operation)).rejects.toThrow('User confirmation timed out')
    expect(
      await request.authorize({ kind: 'edit', path: 'note.md', diff: '-first\n+second' }),
    ).toBe(true)
    applied('second')
    await expect(request.authorize(operation)).rejects.toThrow('Do not retry')
  })
  const view = service.create(root, 'claude')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    service.send(view.conversation.id, 'Edit notes', {})
    await vi.waitFor(() => expect(view.permission?.operation.kind).toBe('edit'))
    service.respond(view.conversation.id, view.permission!.id, true, true)
    await vi.waitFor(() => expect(view.permission?.operation.kind).toBe(operation.kind))
    await vi.advanceTimersByTimeAsync(APPROVAL_TIMEOUT_MS)
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    expect(applied.mock.calls).toEqual([['first'], ['second']])
    expect(
      store
        .messages(view.conversation.id)
        .flatMap((message) => (message.approval ? [message.approval.status] : [])),
    ).toEqual(['allowed', 'timed-out'])
    expect(view.allowChanges).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it.each(['workspace', 'window', 'configuration'])(
  'records %s suspension as an interruption rather than a user stop',
  async (reason) => {
    prompt.mockImplementationOnce(async () => {
      expect(await request.authorize({ kind: 'edit', path: 'note.md', diff: '-old\n+new' })).toBe(
        false,
      )
    })
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Edit this', {})
    await vi.waitFor(() => expect(view.permission).not.toBeNull())
    await service.suspend(reason)
    expect(
      store.messages(view.conversation.id).find((message) => message.approval)?.approval?.status,
    ).toBe('expired')
    expect(view.permission).toBeNull()
  },
)

it('records approved changes that finish during cancellation', async () => {
  prompt.mockImplementationOnce(async (_text: string, signal: AbortSignal) => {
    await new Promise<void>((resolve) =>
      signal.addEventListener(
        'abort',
        () => {
          request.onEvent({
            type: 'change',
            change: { id: 'finished', kind: 'create-folder', path: 'Reference', undone: false },
          })
          resolve()
        },
        { once: true },
      ),
    )
  })
  const view = service.create(root, 'claude')
  service.send(view.conversation.id, 'Organize', {})
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  await service.cancel(view.conversation.id)
  expect(view.messages.some((message) => message.change?.id === 'finished')).toBe(true)
})

it('serializes undo with turns and waits for it before suspending the workspace', async () => {
  let finish: () => void = () => {}
  const undo = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      }),
  )
  service = new AgentService(store, memory, factory, () => {}, new Set(), undo)
  prompt.mockImplementationOnce(async () => {
    request.onEvent({
      type: 'change',
      change: {
        id: 'change',
        kind: 'move',
        source: 'note.md',
        path: 'Reference/note.md',
        undone: false,
      },
    })
  })
  const view = service.create(root, 'claude')
  service.send(view.conversation.id, 'Move', {})
  await vi.waitFor(() => expect(view.status).toBe('idle'))
  const undoing = service.undo(view.conversation.id, ['change'])
  await vi.waitFor(() => expect(undo).toHaveBeenCalledOnce())
  await expect(service.maintainHistory(vi.fn())).rejects.toThrow('AGENT_HISTORY_BUSY')
  expect(() => service.send(view.conversation.id, 'Other', {})).toThrow('already running')
  await expect(service.undo(view.conversation.id, ['change'])).rejects.toThrow('current turn')
  let suspended = false
  const suspending = service.suspend().then(() => {
    suspended = true
  })
  await Promise.resolve()
  expect(suspended).toBe(false)
  finish()
  await Promise.all([undoing, suspending])
  expect(view.messages.find((message) => message.change)?.change?.undone).toBe(true)
})

it('releases pending approvals before draining a failed harness', async () => {
  let permission: Promise<boolean>
  factory.mockImplementationOnce(async (value) => {
    request = value
    return {
      prompt: async () => {
        permission = request.authorize({ kind: 'create-folder', path: 'Reference' })
        await Promise.resolve()
        throw new Error('Agent disconnected')
      },
      close: async () => {
        await permission
      },
      closed: false,
    }
  })
  const view = service.create(root, 'claude')
  service.send(view.conversation.id, 'Create folder', {})
  await vi.waitFor(() => {
    expect(view.status).toBe('error')
    expect(view.permission).toBeNull()
  })
  await expect(service.cancel(view.conversation.id)).resolves.toBeUndefined()
})

it('keeps quotes in history without overriding the active file on follow-ups', async () => {
  const view = service.create(root, 'claude')
  service.send(view.conversation.id, 'Explain this', {
    filePath: 'Travel.md',
    selection: 'A passage',
  })
  await vi.waitFor(() => expect(view.status).toBe('idle'))
  // Replay happens when a new session starts, here after the workspace is reopened.
  await service.suspend()
  service.resume()
  const reopened = service.open(view.conversation.id)
  service.send(view.conversation.id, 'What am I viewing now?', {
    activeFilePath: 'Inbox/report.pdf',
  })
  await vi.waitFor(() => expect(reopened.status).toBe('idle'))
  expect(prompt.mock.calls[1][0]).toContain('Explain this')
  expect(prompt.mock.calls[1][0]).toContain('Answer')
  expect(prompt.mock.calls[1][0]).toContain('Referenced document: Travel.md')
  expect(prompt.mock.calls[1][0]).toContain('Quoted text (context only): A passage')
  expect(prompt.mock.calls[1][0]).toContain(
    'editor at send time, relative to workspace: Inbox/report.pdf',
  )
  expect(reopened.messages.filter((message) => message.role === 'user').at(-1)?.context).toEqual({
    activeFilePath: 'Inbox/report.pdf',
  })
  service.send(view.conversation.id, 'And now?', { activeFilePath: null })
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(3))
  await vi.waitFor(() => expect(reopened.status).toBe('idle'))
  expect(prompt.mock.calls[2][0]).toContain('Editor at send time: no saved workspace file is open.')
  expect(
    store
      .messages(view.conversation.id)
      .filter((message) => message.role === 'user')
      .at(-1)?.context,
  ).toEqual({ activeFilePath: null })
})

it('persists a burst before trimming the live message buffer', async () => {
  prompt.mockImplementationOnce(async () => {
    for (let i = 0; i < 130; i++) {
      request.onEvent({ type: 'text', text: `Answer ${i}` })
      request.onEvent({ type: 'tool', id: `tool-${i}`, title: 'Read', status: 'completed' })
    }
  })
  const view = service.create(root, 'claude')
  service.send(view.conversation.id, 'Long task', {})
  await vi.waitFor(() => expect(view.status).toBe('idle'))
  expect(store.messages(view.conversation.id)).toHaveLength(261)
  expect(view.messages).toHaveLength(100)
})

it('undoes a persisted change outside the live message window', async () => {
  const undo = vi.fn(async () => {})
  service = new AgentService(store, memory, factory, () => {}, new Set(), undo)
  const conversation = store.create(root, 'claude')
  store.save(conversation, [
    {
      id: 'change:older',
      role: 'tool',
      content: '',
      createdAt: 1,
      change: { id: 'older', kind: 'create-folder', path: 'Reference', undone: false },
    },
    ...Array.from({ length: 70 }, (_, index) => ({
      id: `later-${index}`,
      role: 'user' as const,
      content: 'Later question',
      createdAt: index + 2,
    })),
  ])
  expect(service.open(conversation.id).messages.some((message) => message.change)).toBe(false)
  const view = await service.undo(conversation.id, ['older'])
  expect(undo).toHaveBeenCalledWith('older', conversation.id, root)
  expect(view.messages.find((message) => message.change)?.change?.undone).toBe(true)
  expect(store.changeMessages(conversation.id, ['older'])[0].change?.undone).toBe(true)
})

it('keeps a stopped confirmation in history instead of silently removing it', async () => {
  prompt.mockImplementationOnce(async () => {
    expect(await request.authorize({ kind: 'edit', path: 'Note.md', diff: '-old\n+new' })).toBe(
      false,
    )
  })
  const view = service.create(root, 'claude')
  service.send(view.conversation.id, 'Edit this', {})
  await vi.waitFor(() => expect(view.permission).not.toBeNull())
  const approvalId = view.permission!.id
  expect(view.messages.find((message) => message.approval)?.approval).toMatchObject({
    id: approvalId,
    status: 'pending',
    operation: { kind: 'edit', path: 'Note.md', diff: '-old\n+new' },
  })
  await service.cancel(view.conversation.id)
  expect(view.permission).toBeNull()
  expect(
    store.messages(view.conversation.id).find((message) => message.approval)?.approval,
  ).toMatchObject({ id: approvalId, status: 'cancelled' })
  await service.suspend()
  service.resume()
  expect(
    service.current(root, 'claude').messages.find((message) => message.approval)?.approval?.status,
  ).toBe('cancelled')
})

it('expires unanswered confirmation once, blocks retries in the turn, and allows a new user turn', async () => {
  prompt.mockImplementationOnce(async () => {
    await expect(
      request.authorize({ kind: 'edit', path: 'note.md', diff: '-before\n+after' }),
    ).rejects.toThrow('User confirmation timed out')
    for (const operation of [
      { kind: 'edit' as const, path: 'note.md', diff: '-before\n+revised attempt' },
      { kind: 'create-note' as const, path: 'copy.md', content: 'after' },
    ])
      await expect(request.authorize(operation)).rejects.toThrow('Do not retry')
    request.onEvent({ type: 'text', text: 'Confirmation expired; the change was not applied.' })
  })
  const view = service.create(root, 'claude')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    service.send(view.conversation.id, 'Edit this', {})
    await vi.waitFor(() => expect(view.permission).not.toBeNull())
    await vi.advanceTimersByTimeAsync(APPROVAL_TIMEOUT_MS)
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    expect(view.permission).toBeNull()
    expect(view.messages.filter((message) => message.approval)).toHaveLength(1)
    expect(view.messages.find((message) => message.approval)?.approval?.status).toBe('timed-out')
    expect(view.messages.some((message) => message.change)).toBe(false)
    expect(view.messages.at(-1)?.content).toContain('Confirmation expired')
    expect(
      store.messages(view.conversation.id).find((message) => message.approval)?.approval,
    ).toMatchObject({ status: 'timed-out' })
  } finally {
    vi.useRealTimers()
  }
  prompt.mockImplementationOnce(async () => {
    expect(
      await request.authorize({ kind: 'edit', path: 'note.md', diff: '-before\n+after' }),
    ).toBe(true)
  })
  service.send(view.conversation.id, 'Please try again', {})
  await vi.waitFor(() => expect(view.permission).not.toBeNull())
  service.respond(view.conversation.id, view.permission!.id, true)
  await vi.waitFor(() => expect(view.status).toBe('idle'))
  expect(
    view.messages.flatMap((message) => (message.approval ? [message.approval.status] : [])),
  ).toEqual(['timed-out', 'allowed'])
})

it('coalesces streaming snapshots and persists only changed messages', async () => {
  const published = vi.fn()
  service = new AgentService(store, memory, factory, published)
  const save = vi.spyOn(store, 'save')
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  prompt.mockImplementationOnce(async () => {
    for (let i = 0; i < 100; i++) request.onEvent({ type: 'text', text: 'x' })
    await waiting
  })
  const view = service.create(root, 'claude')
  service.send(view.conversation.id, 'Stream', {})
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
  await new Promise((resolve) => setTimeout(resolve, 45))
  expect(published.mock.calls.length).toBeLessThan(5)
  release()
  await vi.waitFor(() => expect(view.status).toBe('idle'))
  expect(published.mock.calls.at(-1)![0].messages.at(-1).content).toBe('x'.repeat(100))
  const question = view.messages[0].id
  expect(
    save.mock.calls
      .slice(1)
      .flatMap((call) => call[1])
      .some((message) => message.id === question),
  ).toBe(false)
  expect(store.messages(view.conversation.id).at(-1)!.content).toBe('x'.repeat(100))
  const count = published.mock.calls.length
  await new Promise((resolve) => setTimeout(resolve, 45))
  expect(published).toHaveBeenCalledTimes(count)
})

it('recovers the confirmation queue after a failed approval checkpoint', async () => {
  const persist = store.save.bind(store)
  let fail = true
  const save = vi.spyOn(store, 'save').mockImplementation((conversation, messages) => {
    if (fail && messages.some((message) => message.approval)) {
      fail = false
      throw new Error('Checkpoint unavailable')
    }
    persist(conversation, messages)
  })
  prompt.mockImplementationOnce(async () => {
    await expect(request.authorize({ kind: 'edit', path: 'note.md', diff: '' })).rejects.toThrow(
      'Checkpoint unavailable',
    )
  })
  const view = service.create(root, 'claude')
  service.send(view.conversation.id, 'First', {})
  await vi.waitFor(() => expect(view.status).toBe('idle'))
  expect(view.permission).toBeNull()
  expect(view.messages.find((message) => message.approval)?.approval?.status).toBe('expired')
  prompt.mockImplementationOnce(async () => {
    expect(await request.authorize({ kind: 'edit', path: 'note.md', diff: '' })).toBe(true)
  })
  service.send(view.conversation.id, 'Try again', {})
  await vi.waitFor(() => expect(view.permission).not.toBeNull())
  service.respond(view.conversation.id, view.permission!.id, true)
  await vi.waitFor(() => expect(view.status).toBe('idle'))
  expect(
    store
      .messages(view.conversation.id)
      .filter((message) => message.approval)
      .map((message) => message.approval!.status),
  ).toEqual(['expired', 'allowed'])
  save.mockRestore()
})

it('keeps plan ordering stable while updates are streamed and after history reload', async () => {
  let tick = 100
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => tick++)
  try {
    prompt.mockImplementationOnce(async () => {
      request.onEvent({ type: 'plan', entries: [{ content: 'Summarize', status: 'in_progress' }] })
      request.onEvent({ type: 'text', text: 'Summary' })
      request.onEvent({ type: 'plan', entries: [{ content: 'Summarize', status: 'completed' }] })
    })
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Summarize', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    const ordered = (messages: typeof view.messages) =>
      [...messages].sort((a, b) => a.createdAt - b.createdAt).map((message) => message.id)
    expect(ordered(view.messages)).toEqual(ordered(store.messages(view.conversation.id)))
    expect(view.messages.find((message) => message.plan)!.createdAt).toBeLessThan(
      view.messages.find((message) => message.role === 'assistant')!.createdAt,
    )
  } finally {
    clock.mockRestore()
  }
})

it('blocks repeated MCP edits after confirmation is interrupted while keeping reads available', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StreamableHTTPClientTransport } = await import(
    '@modelcontextprotocol/sdk/client/streamableHttp.js'
  )
  const { startWorkspaceTools } = await import('./mcp/workspaceTools')
  const applied: string[] = []
  await writeFile(path.join(root, 'note.md'), 'old')
  let timedOut = false
  let proceed!: () => void
  const resume = new Promise<void>((resolve) => {
    proceed = resolve
  })
  factory.mockImplementationOnce(async (request) => {
    const tools = await startWorkspaceTools((signal) => ({
      documents: {
        read: async () => ({
          content: await readFile(path.join(root, 'note.md'), 'utf8'),
          revision: 'r1',
        }),
        edit: async (_path, _revision, content) => {
          if (
            !(await request.authorize(
              { kind: 'edit', path: 'note.md', diff: `-old\n+${content}` },
              signal,
            ))
          )
            throw new Error('Change was not approved')
          signal.throwIfAborted()
          applied.push(content)
          await writeFile(path.join(root, 'note.md'), content)
          return { content, revision: 'r2' }
        },
      },
    }))
    const client = new Client({ name: 'approval-cancel-test', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(tools.config.url), {
        requestInit: {
          headers: Object.fromEntries(tools.config.headers.map(({ name, value }) => [name, value])),
        },
      }),
    )
    return {
      prompt: async (_text: string, signal: AbortSignal) => {
        await client
          .callTool(
            {
              name: 'melo_edit_document',
              arguments: { path: 'note.md', expectedRevision: 'r1', content: 'timed-out' },
            },
            undefined,
            { timeout: 250 },
          )
          .catch(() => {
            timedOut = true
          })
        await resume
        if (signal.aborted) return
        for (const content of ['retry', 'revised retry']) {
          const retry = await client.callTool({
            name: 'melo_edit_document',
            arguments: { path: 'note.md', expectedRevision: 'r1', content },
          })
          expect(retry.isError).toBe(true)
          expect(retry.content).toEqual([
            { type: 'text', text: expect.stringContaining('Do not retry') },
          ])
        }
        const read = await client.callTool({
          name: 'melo_read_document',
          arguments: { path: 'note.md' },
        })
        expect(read.content).toEqual([
          { type: 'text', text: JSON.stringify({ content: 'old', revision: 'r1' }) },
        ])
      },
      close: async () => {
        await client.close()
        await tools.close()
      },
      closed: false,
    }
  })
  const view = service.create(root, 'claude')
  try {
    service.send(view.conversation.id, 'Edit this', {})
    await vi.waitFor(() => expect(view.permission).not.toBeNull())
    const expiredId = view.permission!.id
    await vi.waitFor(() => expect(timedOut).toBe(true))
    await vi.waitFor(() => expect(view.permission).toBeNull())
    expect(view.messages.find((message) => message.approval)?.approval?.status).toBe('expired')
    expect(() => service.respond(view.conversation.id, expiredId, true)).toThrow('no longer active')
    expect(applied).toEqual([])
    proceed()
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    expect(applied).toEqual([])
    expect(await readFile(path.join(root, 'note.md'), 'utf8')).toBe('old')
    expect(
      store
        .messages(view.conversation.id)
        .filter((message) => message.approval)
        .map((message) => message.approval!.status),
    ).toEqual(['expired'])
  } finally {
    proceed()
  }
})

describe('kept harness sessions', () => {
  it('keeps the session after the user stops a turn', async () => {
    prompt.mockImplementationOnce(
      (_text: string, signal: AbortSignal) =>
        new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve())),
    )
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Long task', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce())
    await service.cancel(view.conversation.id)
    const runtime = await factory.mock.results[0].value
    expect(runtime.close).not.toHaveBeenCalled()
    service.send(view.conversation.id, 'Continue', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
    expect(factory).toHaveBeenCalledOnce()
  })

  it('releases an idle session when another conversation starts one', async () => {
    const first = service.create(root, 'claude')
    service.send(first.conversation.id, 'Hello', {})
    await vi.waitFor(() => expect(first.status).toBe('idle'))
    const kept = await factory.mock.results[0].value
    const second = service.create(root, 'claude')
    service.send(second.conversation.id, 'Hello again', {})
    await vi.waitFor(() => expect(second.status).toBe('idle'))
    expect(kept.close).toHaveBeenCalled()
    expect(factory).toHaveBeenCalledTimes(2)
    // Coming back starts a new session that is told the conversation so far.
    service.send(first.conversation.id, 'Back again', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(3))
    expect(factory).toHaveBeenCalledTimes(3)
    expect(prompt.mock.calls[2][0]).toContain('Previous conversation')
  })

  it('starts a new session after the conversation model changes', async () => {
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Hello', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    service.setApiModel(view.conversation.id, 'connection', 'model-b')
    service.send(view.conversation.id, 'Continue', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
    expect(factory).toHaveBeenCalledTimes(2)
    expect((await factory.mock.results[0].value).close).toHaveBeenCalled()
    expect(prompt.mock.calls[1][0]).toContain('Previous conversation')
  })

  it('sends memory again only when it changed during a kept session', async () => {
    await memory.write(root, 'user', 'Prefer short answers.')
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Hello', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    service.send(view.conversation.id, 'Again', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))
    await memory.write(root, 'user', 'Prefer English.')
    service.send(view.conversation.id, 'Once more', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(3))
    expect(prompt.mock.calls[0][0]).toContain('Prefer short answers.')
    expect(prompt.mock.calls[1][0]).not.toContain('Prefer short answers.')
    expect(prompt.mock.calls[2][0]).toContain('Prefer English.')
    await memory.write(root, 'user', '')
    service.send(view.conversation.id, 'Forget it', {})
    await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(4))
    expect(prompt.mock.calls[3][0]).toContain('(empty: earlier memory was removed)')
  })

  it('runs scheduled tasks in an isolated session, auto-approves managed edits, and declines unmanaged native prompts fast', async () => {
    const decisions: boolean[] = []
    let authorize!: Parameters<typeof factory>[0]['authorize']
    factory.mockImplementation(async (request) => {
      authorize = request.authorize
      return {
        prompt: async (text: string) => {
          prompt(text)
          if (text.includes('Organize Inbox')) {
            decisions.push(
              await authorize({
                kind: 'create-note',
                path: 'Digest.md',
                content: '# Digest',
              }),
            )
            decisions.push(
              await authorize({
                kind: 'native',
                title: 'Run shell command',
                detail: JSON.stringify({ command: 'rm -rf /tmp/foo' }),
              }),
            )
          }
          request.onEvent({ type: 'text', text: 'Done.' })
        },
        close: vi.fn(async () => {}),
        closed: false,
      }
    })
    const view = service.create(root, 'claude')
    service.send(view.conversation.id, 'Casual chat about coffee', {})
    await vi.waitFor(() => expect(view.status).toBe('idle'))

    const outcomes: { status: string; error: string | null }[] = []
    const { triggerMessageId } = service.sendScheduled(
      view.conversation.id,
      'Organize Inbox',
      {
        taskId: '11111111-1111-4111-8111-111111111111',
        taskName: 'Daily Inbox Cleanup',
        trigger: 'scheduled',
      },
      { onFinish: (outcome) => outcomes.push(outcome) },
    )
    await vi.waitFor(() => expect(outcomes).toHaveLength(1))
    expect(outcomes[0]).toEqual({ status: 'succeeded', error: null })
    expect(decisions).toEqual([true, false])
    expect(view.allowChanges).toBe(false)
    expect(view.permission).toBeNull()
    // Scheduled run starts fresh without previous casual chat history.
    expect(prompt.mock.calls[1][0]).not.toContain('Casual chat about coffee')
    expect(
      view.messages.find((message) => message.id === triggerMessageId)?.scheduled?.taskName,
    ).toBe('Daily Inbox Cleanup')
  })

  describe('scheduled run sessions', () => {
    const meta = {
      taskId: '11111111-1111-4111-8111-111111111111',
      taskName: 'Daily Inbox Cleanup',
      trigger: 'scheduled' as const,
    }
    let closeSession: ReturnType<typeof vi.fn>
    let closeTaskSession: ReturnType<typeof vi.fn>
    let taskPrompt: ReturnType<typeof vi.fn>
    let taskFactory: ReturnType<typeof vi.fn<RuntimeFactory>> & { close?: () => Promise<void> }
    beforeEach(() => {
      closeSession = vi.fn(async () => {})
      closeTaskSession = vi.fn(async () => {})
      factory.mockImplementation(async (value) => {
        request = value
        return { prompt, close: closeSession, closed: false }
      })
      taskPrompt = vi.fn(async () => {})
      taskFactory = vi.fn<RuntimeFactory>(async (value) => ({
        prompt: async (text, signal) => {
          await taskPrompt(text, signal)
          value.onEvent({ type: 'text', text: 'Filed 3 notes.' })
        },
        close: closeTaskSession,
        closed: false,
      }))
      taskFactory.close = vi.fn(async () => {})
      service = new AgentService(
        store,
        memory,
        factory,
        () => {},
        new Set(),
        undefined,
        undefined,
        undefined,
        taskFactory,
      )
    })

    it('keeps the conversation session across a scheduled run and tells it the outcome once', async () => {
      const view = service.create(root, 'claude')
      service.send(view.conversation.id, 'Casual chat about coffee', {})
      await vi.waitFor(() => expect(view.status).toBe('idle'))

      const outcomes: string[] = []
      service.sendScheduled(view.conversation.id, 'Organize Inbox', meta, {
        onFinish: (outcome) => outcomes.push(outcome.status),
      })
      await vi.waitFor(() => expect(outcomes).toEqual(['succeeded']))
      expect(taskPrompt.mock.calls[0][0]).not.toContain('Casual chat about coffee')
      expect(closeTaskSession).toHaveBeenCalledOnce()
      expect(taskFactory.close).toHaveBeenCalledOnce()
      expect(closeSession).not.toHaveBeenCalled()

      service.send(view.conversation.id, 'Back to chat', {})
      await vi.waitFor(() => expect(view.status).toBe('idle'))
      expect(factory).toHaveBeenCalledOnce()
      expect(prompt.mock.calls[1][0]).toContain('Daily Inbox Cleanup:\nFiled 3 notes.')
      expect(prompt.mock.calls[1][0]).not.toContain('Previous conversation')

      service.send(view.conversation.id, 'And again', {})
      await vi.waitFor(() => expect(view.status).toBe('idle'))
      expect(prompt.mock.calls[2][0]).not.toContain('Filed 3 notes.')
    })

    it('replays a scheduled run with the conversation when no session was kept', async () => {
      const view = service.create(root, 'claude')
      const outcomes: string[] = []
      service.sendScheduled(view.conversation.id, 'Organize Inbox', meta, {
        onFinish: (outcome) => outcomes.push(outcome.status),
      })
      await vi.waitFor(() => expect(outcomes).toEqual(['succeeded']))
      expect(factory).not.toHaveBeenCalled()

      service.send(view.conversation.id, 'What did the task do?', {})
      await vi.waitFor(() => expect(view.status).toBe('idle'))
      expect(prompt.mock.calls[0][0]).toContain('Previous conversation')
      expect(prompt.mock.calls[0][0]).toContain('Filed 3 notes.')
      expect(prompt.mock.calls[0][0]).not.toContain('in a separate session')
    })

    it('closes only the scheduled session when a scheduled run fails or is stopped', async () => {
      const view = service.create(root, 'claude')
      service.send(view.conversation.id, 'Casual chat about coffee', {})
      await vi.waitFor(() => expect(view.status).toBe('idle'))

      const outcomes: string[] = []
      const onFinish = (outcome: { status: string }) => outcomes.push(outcome.status)
      taskPrompt.mockRejectedValueOnce(new Error('Harness lost'))
      service.sendScheduled(view.conversation.id, 'Organize Inbox', meta, { onFinish })
      await vi.waitFor(() => expect(outcomes).toEqual(['failed']))

      taskPrompt.mockImplementationOnce(
        (_text: string, signal: AbortSignal) =>
          new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve())),
      )
      service.sendScheduled(view.conversation.id, 'Organize Inbox', meta, { onFinish })
      await vi.waitFor(() => expect(taskPrompt).toHaveBeenCalledTimes(2))
      await service.cancel(view.conversation.id)
      expect(outcomes).toEqual(['failed', 'stopped'])
      expect(closeTaskSession).toHaveBeenCalledTimes(2)
      expect(closeSession).not.toHaveBeenCalled()

      service.send(view.conversation.id, 'Back to chat', {})
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
      expect(factory).toHaveBeenCalledOnce()
    })

    it('tells the conversation only about runs that succeeded, and only the latest few', async () => {
      const view = service.create(root, 'claude')
      service.send(view.conversation.id, 'Casual chat about coffee', {})
      await vi.waitFor(() => expect(view.status).toBe('idle'))

      const outcomes: string[] = []
      const onFinish = (outcome: { status: string }) => outcomes.push(outcome.status)
      taskFactory.mockImplementationOnce(async (value) => ({
        prompt: async () => {
          value.onEvent({ type: 'text', text: 'Half a sentence before the' })
          throw new Error('Harness lost')
        },
        close: closeTaskSession,
        closed: false,
      }))
      service.sendScheduled(view.conversation.id, 'Organize Inbox', meta, { onFinish })
      await vi.waitFor(() => expect(outcomes).toEqual(['failed']))
      for (let run = 1; run <= 5; run++) {
        taskFactory.mockImplementationOnce(async (value) => ({
          prompt: async () => value.onEvent({ type: 'text', text: `Run ${run} done.` }),
          close: closeTaskSession,
          closed: false,
        }))
        service.sendScheduled(view.conversation.id, 'Organize Inbox', meta, { onFinish })
        await vi.waitFor(() => expect(outcomes).toHaveLength(run + 1))
      }

      service.send(view.conversation.id, 'Back to chat', {})
      await vi.waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
      const sent = prompt.mock.calls[1][0]
      expect(sent).not.toContain('Half a sentence')
      expect(sent).not.toContain('Run 1 done.')
      expect(sent).toContain('Run 2 done.')
      expect(sent).toContain('Run 5 done.')
    })

    it('leaves the conversation session alone when a scheduled run is stopped while connecting', async () => {
      const view = service.create(root, 'claude')
      service.send(view.conversation.id, 'Casual chat about coffee', {})
      await vi.waitFor(() => expect(view.status).toBe('idle'))

      taskFactory.mockImplementationOnce(
        (value) =>
          new Promise((_resolve, reject) =>
            value.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      )
      service.sendScheduled(view.conversation.id, 'Organize Inbox', meta, {})
      await vi.waitFor(() => expect(taskFactory).toHaveBeenCalledOnce())
      await service.cancel(view.conversation.id, 'expired', false)
      expect(closeSession).not.toHaveBeenCalled()
    })

    it('still stops the task process and reports failure once when closing the task session fails', async () => {
      const view = service.create(root, 'claude')
      closeTaskSession.mockRejectedValueOnce(new Error('close failed'))
      const outcomes: Array<{ status: string; error: string | null }> = []
      service.sendScheduled(view.conversation.id, 'Organize Inbox', meta, {
        onFinish: (outcome) => outcomes.push(outcome),
      })
      await vi.waitFor(() => expect(outcomes).toHaveLength(1))
      await vi.waitFor(() => expect(service.running).toBe(false))
      expect(taskFactory.close).toHaveBeenCalledOnce()
      expect(outcomes).toEqual([{ status: 'failed', error: 'AGENT_STORAGE_OR_CLEANUP_FAILED' }])
    })

    it('stops the task process on suspend', async () => {
      await service.suspend()
      expect(taskFactory.close).toHaveBeenCalledOnce()
    })
  })
})
