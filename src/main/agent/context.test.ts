import { expect, it } from 'vitest'
import { assembleContext, MAX_CONTEXT_CHARS } from './context'
import { executionInstructions } from './runtime/executionInstructions'

const system = executionInstructions('/workspace', '/tmp/melo-x')

it('makes newly attached files the default targets and labels the open editor file as background', () => {
  const attachments = [
    { id: 'csv', name: '客户问题.csv', size: 42, path: 'Inbox/客户问题.csv' },
    { id: 'pdf', name: 'Report.pdf', size: 123, path: 'Inbox/Report.pdf' },
  ]
  const prompt = assembleContext({
    text: '帮我整理这个文件',
    context: { activeFilePath: 'Inbox/The CODE Idea in Melo.md', attachments },
    memory: { user: '', workspace: '' },
    history: [],
  })
  const current = prompt.slice(
    prompt.indexOf('Files attached to THIS message (default request targets'),
  )
  expect(current).toContain(
    JSON.stringify(attachments.map(({ id, name, path }) => ({ id, name, path }))),
  )
  expect(current).toContain(
    'Background editor file at send time (not an attached-file target), relative to workspace: Inbox/The CODE Idea in Melo.md',
  )
  expect(current).not.toContain('File open in the editor at send time')
  expect(system).toContain(
    'A user request explicitly naming another file or referring to a quoted passage or the open editor file overrides that default.',
  )
  expect(system).toContain(
    'If several sources are plausible and the request does not distinguish them, ask which one before changing files.',
  )
  expect(system).toContain('Never edit an unrelated editor file just because it is open.')
  expect(current).toContain('User request:\n帮我整理这个文件')
})

it('keeps attachment references in follow-ups without turning the current editor into the ongoing task', () => {
  const prompt = assembleContext({
    text: '为什么放到那个目录？',
    context: { activeFilePath: 'Ideas.md' },
    memory: { user: '', workspace: '' },
    history: [
      {
        id: 'request',
        role: 'user',
        content: '整理这个文件',
        createdAt: 1,
        context: {
          activeFilePath: 'Guide.md',
          attachments: [{ id: 'csv', name: 'report.csv', size: 42, path: 'Inbox/report.csv' }],
        },
      },
    ],
  })
  expect(system).toContain('Without new attachments, continue the subject of an ongoing task')
  expect(prompt).toContain('csv: Inbox/report.csv')
  expect(prompt).toContain('File open in the editor at send time, relative to workspace: Ideas.md')
})

it('carries real filing and undo outcomes alongside a discussion, without raw command output', () => {
  const prompt = assembleContext({
    text: 'Why did you suggest that folder?',
    context: {},
    memory: { user: '', workspace: '' },
    history: [
      {
        id: 'proposal',
        role: 'assistant',
        content:
          'I suggest Reference/report.pdf because it is background research. Shall I move it?',
        createdAt: 1,
      },
      {
        id: 'filing',
        role: 'tool',
        content: '',
        createdAt: 2,
        filing: {
          id: 'batch',
          version: 1,
          state: 'completed',
          fileCount: 1,
          createdAt: 2,
          changes: [
            {
              id: 'move',
              kind: 'move',
              source: 'Inbox/report.pdf',
              path: 'Reference/report.pdf',
              undone: true,
            },
          ],
          unresolved: [],
        },
      },
      { id: 'raw', role: 'tool', content: 'private raw shell output', createdAt: 3 },
    ],
  })
  expect(prompt).toContain('I suggest Reference/report.pdf because it is background research.')
  expect(prompt).toContain('"type":"filing-result"')
  expect(prompt).toContain('"source":"Inbox/report.pdf"')
  expect(prompt).toContain('"undone":true')
  expect(prompt).not.toContain('private raw shell output')
})

it('keeps recent exchanges across notes with explicit source labels and historical retrieval', () => {
  const prompt = assembleContext({
    text: 'Explain this',
    context: { filePath: 'Travel.md' },
    history: [
      {
        id: 'a',
        role: 'user',
        content: 'Unrelated project instructions',
        context: { filePath: 'Work.md' },
        createdAt: 1,
      },
      {
        id: 'b',
        role: 'assistant',
        content: 'Earlier travel explanation',
        context: { filePath: 'Travel.md' },
        createdAt: 2,
      },
    ],
    memory: { user: 'Prefer concise replies.', workspace: '' },
  })
  expect(prompt).toContain('Unrelated project instructions')
  expect(prompt).toContain('Referenced document: Work.md')
  expect(prompt).toContain('Earlier travel explanation')
  expect(prompt).toContain('Prefer concise replies.')
  expect(system).toContain('melo_search_history')
})

it('keeps reasoning-only assistant messages out of the recent window', () => {
  // Thinking before each tool call leaves an assistant message with no words.
  const thoughts = Array.from({ length: 8 }, (_, index) => ({
    id: `t${index}`,
    role: 'assistant' as const,
    content: '',
    thought: { text: 'Looking around', durationMs: 1 },
    context: { activeFilePath: 'Inbox/a.pdf' },
    createdAt: 10 + index,
  }))
  const prompt = assembleContext({
    text: 'Do the same for the other file',
    context: {},
    history: [
      { id: 'u', role: 'user', content: 'Rename a.pdf by its date', context: {}, createdAt: 1 },
      ...thoughts,
    ],
    memory: { user: '', workspace: '' },
  })
  expect(prompt).toContain('Rename a.pdf by its date')
  expect(prompt).not.toContain('Editor file at that earlier message: Inbox/a.pdf')
})

it('prioritizes the current request and selection within a total context budget', () => {
  const request = 'Q'.repeat(32000),
    selection = 'S'.repeat(24000)
  const prompt = assembleContext({
    text: request,
    context: { filePath: 'B.md', selection },
    memory: { user: 'U'.repeat(16000), workspace: 'W'.repeat(16000) },
    history: [
      {
        id: 'reply',
        role: 'assistant',
        content: 'Latest useful answer ' + 'A'.repeat(8000),
        context: { filePath: 'A.md' },
        createdAt: 1,
      },
    ],
  })
  expect(prompt.length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS)
  expect(prompt).toContain(request)
  expect(prompt).toContain(selection)
  expect(prompt).toContain('Referenced document: A.md')
  expect(prompt).toContain('Latest useful answer')
  expect(prompt).toContain('[Truncated to fit the context budget.]')
})

it('limits recent exchanges and omits raw tool messages', () => {
  const prompt = assembleContext({
    text: 'Continue',
    context: {},
    memory: { user: '', workspace: '' },
    history: [
      { id: 'old', role: 'user', content: 'Older exchange outside the window', createdAt: 0 },
      ...Array.from({ length: 8 }, (_, index) => ({
        id: String(index),
        role: 'assistant' as const,
        content: `Recent ${index}`,
        createdAt: index + 1,
      })),
      { id: 'tool', role: 'tool', content: 'Raw tool output', createdAt: 10 },
    ],
  })
  expect(prompt).not.toContain('Older exchange outside the window')
  expect(prompt).not.toContain('Raw tool output')
  expect(prompt).toContain('Recent 0')
  expect(prompt).toContain('Recent 7')
})

it('keeps both file paths, the request and a large selection within the budget', () => {
  const path = 'folder/'.repeat(128) + 'report.md'
  const request = 'Q'.repeat(32000)
  const prompt = assembleContext({
    text: request,
    context: { activeFilePath: path, filePath: path, selection: 'S'.repeat(24000) },
    history: [],
    memory: { user: '', workspace: '' },
  })
  expect(prompt.length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS)
  expect(prompt).toContain(`editor at send time, relative to workspace: ${path}`)
  expect(prompt).toContain(
    `Referenced document (may differ from the open editor file), relative to workspace: ${path}`,
  )
  expect(prompt).toContain(request)
  expect(prompt).toContain('Selected text (context only):\nSSSS')
  expect(prompt).toContain('S'.repeat(24000))
})

it('puts the standing rules in the system instructions, not in each turn', () => {
  expect(system).toContain('You are Melo, an assistant for this local knowledge workspace.')
  expect(system).toContain('/tmp/melo-x')
  const prompt = assembleContext({
    text: 'Hi',
    context: {},
    history: [],
    memory: { user: '', workspace: '' },
  })
  expect(prompt).toBe('User request:\nHi')
})
