import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { AgentFiling, AgentHistoryMessage, AgentMessage } from '@shared/types/agent'
import { agentOperationSchema } from '@shared/agentCapabilities'
import { AgentChanges } from './AgentChanges'
import { AgentFilingResult } from './AgentFilingResult'
import { AgentTranscript } from './AgentTranscript'
import { AgentReceipt } from './AgentReceipt'
import { AgentPermission } from './AgentPermission'
import { AgentActivity, liveActivityStatus } from './AgentActivity'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en', exists: () => false },
  }),
}))

it('passes the message workspace through to local image previews', () => {
  const html = renderToStaticMarkup(
    createElement(AgentTranscript, {
      messages: [
        {
          id: 'image',
          conversationId: 'conversation',
          workspaceRoot: '/notes',
          sequence: 1,
          role: 'assistant',
          content: '![Reference](.assets/reference.png)',
          createdAt: 1,
        },
      ],
      running: false,
      busy: false,
      activeWorkspace: '/notes',
      highlight: null,
      onOpenFile: () => {},
      onOpenMessage: () => {},
      onRespond: () => {},
      onUndo: () => {},
      onUndoFiling: () => {},
      onDelete: () => {},
    }),
  )
  expect(html).toContain('agent.loadingImage')
  expect(html).not.toContain('agent.imageUnavailable')
})

it('keeps native activity and resolved permissions compact while retaining command details', () => {
  const command = 'pdftotext "Inbox/statement.pdf" - | head -60'
  const activity = renderToStaticMarkup(
    createElement(AgentActivity, {
      active: true,
      messages: [
        { id: 'read', role: 'tool', content: command, toolStatus: 'pending', createdAt: 1 },
      ],
    }),
  )
  const head = activity.slice(0, activity.indexOf('</button>'))
  expect(head).toContain('agent.activityStepCount')
  expect(head).not.toContain('agent-shimmer')
  expect(head).not.toContain('pdftotext')
  expect(activity).toContain('pdftotext')
  for (const status of ['pending', 'allowed', 'declined', 'expired'] as const) {
    const permission = {
      id: 'native',
      status,
      operation: {
        kind: 'native' as const,
        title: command,
        detail: JSON.stringify({
          command,
          description: 'Inspect the attachment',
          dangerouslyDisableSandbox: true,
        }),
      },
    }
    const html = renderToStaticMarkup(
      status === 'pending'
        ? createElement(AgentPermission, {
            permission,
            active: true,
            busy: false,
            workspaceName: 'notes',
            onRespond: () => {},
          })
        : createElement(AgentActivity, {
            active: false,
            messages: [
              { id: 'native', role: 'tool', content: '', createdAt: 1, approval: permission },
            ],
          }),
    )
    expect(html).toContain('pdftotext')
    expect(html).toContain('dangerouslyDisableSandbox')
    if (status === 'pending') {
      expect(html).toContain('data-pending')
      expect(html).toContain('Inspect the attachment')
      expect(html).not.toContain('class="agent-native-parameters" open')
    } else {
      expect(html).toContain('agent.activityDetails')
      expect(html).toContain(`agent.nativeApproval.${status}`)
      expect(html).not.toContain('class="agent-permission')
      expect(html).not.toContain('<details class="agent-activity" open')
      expect(html.slice(0, html.indexOf('</summary>'))).not.toContain('pdftotext')
    }
  }
})

it('keeps a failed attempt in details without presenting it as the task result', () => {
  const render = (active: boolean) =>
    renderToStaticMarkup(
      createElement(AgentActivity, {
        active,
        messages: [
          {
            id: 'attempt',
            role: 'tool',
            content: 'mdls Inbox/report.pdf',
            toolStatus: 'failed',
            toolActivity: { kind: 'execute' },
            createdAt: 1,
          },
          {
            id: 'read',
            role: 'tool',
            content: 'Read /notes/Inbox/report.pdf',
            toolStatus: 'completed',
            toolActivity: { kind: 'read', target: '/notes/Inbox/report.pdf' },
            createdAt: 2,
          },
          {
            id: 'pending',
            role: 'tool',
            content: 'Older unfinished call',
            toolStatus: 'pending',
            createdAt: 3,
          },
        ],
      }),
    )
  const html = render(true)
  const summary = html.slice(0, html.indexOf('</button>'))
  expect(summary).toContain('agent.activityStepCount')
  expect(summary).not.toContain('agent-shimmer')
  expect(summary).not.toContain('Failed')
  expect(summary).not.toContain('completed')
  expect(html).toContain('agent.activityAttemptFailed')
  expect(html).toContain('agent.activityVerbs.read')
  expect(html).toContain('report.pdf')
  expect(html).toContain('data-current="true"')
  expect(render(false)).not.toContain('data-current')
  expect(render(false).slice(0, render(false).indexOf('</button>'))).toContain(
    'agent.activitySummary.read',
  )
  expect(render(false)).toContain('agent.activityEnded')
})

const message = (id: string, selection?: string): AgentHistoryMessage => ({
  id,
  sequence: Number(id),
  conversationId: 'conversation',
  workspaceRoot: '/notes',
  role: 'user',
  content: 'Explain this',
  context: { filePath: 'Ideas.md', ...(selection ? { selection } : {}) },
  createdAt: Number(id),
})

it('groups resolved access requests with tool details and keeps the current approval actionable', () => {
  const messages: AgentHistoryMessage[] = [
    message('1'),
    { ...message('2'), role: 'tool', content: 'pdftotext report.pdf -', toolStatus: 'failed' },
    ...(['allowed', 'pending'] as const).map((status, index) => ({
      ...message(String(index + 3)),
      role: 'tool' as const,
      content: '',
      approval: {
        id: status,
        status,
        operation: {
          kind: 'native' as const,
          title: 'Extra operation',
          detail: JSON.stringify({
            command: 'read report.pdf',
            description: 'Read the file with another reader',
          }),
        },
      },
    })),
  ]
  const render = (activePermission?: string) =>
    renderToStaticMarkup(
      createElement(AgentTranscript, {
        messages,
        running: !!activePermission,
        busy: false,
        activeConversation: 'conversation',
        activeWorkspace: '/notes',
        activePermission,
        highlight: null,
        onOpenFile: () => {},
        onOpenMessage: () => {},
        onUndo: () => {},
        onUndoFiling: () => {},
        onDelete: () => {},
      }),
    )
  const active = render('pending')
  expect(active.match(/class="agent-activity"/g)).toHaveLength(1)
  expect(active.match(/data-pending="true"/g)).toHaveLength(1)
  expect(active).toContain('agent.nativeApproval.allowed')
  const ended = render()
  expect(ended.match(/class="agent-activity"/g)).toHaveLength(1)
  expect(ended).not.toContain('data-pending')
  expect(ended).not.toContain('class="agent-permission')
  expect(ended).toContain('agent.nativeApproval.expired')
})

it('renders historical organization proposals read-only even when marked pending', () => {
  const html = renderToStaticMarkup(
    createElement(AgentPermission, {
      permission: {
        id: 'legacy',
        status: 'pending',
        operation: agentOperationSchema.parse({
          kind: 'organize',
          files: [
            {
              id: '00000000-0000-4000-8000-000000000001',
              name: 'Original.pdf',
              size: 1,
              source: 'Inbox/Original.pdf',
              destination: 'Reference/Original.pdf',
              detail: 'Historical suggestion',
              readable: true,
            },
          ],
          folders: [],
          locations: [],
          includeNote: false,
        }),
      },
      active: true,
      busy: false,
      workspaceName: 'notes',
      onRespond: () => {},
    }),
  )
  expect(html).toContain('Reference/Original.pdf')
  expect(html).toContain('Historical suggestion')
  expect(html).not.toContain('data-pending')
  expect(html).not.toContain('<button')
  expect(html).not.toContain('<input')
})

it('does not reopen a superseded confirmation when the user asks to revise the plan', () => {
  const html = renderToStaticMarkup(
    createElement(AgentPermission, {
      permission: {
        id: 'old',
        status: 'pending',
        operation: { kind: 'create-folder', path: 'Travel' },
      },
      active: false,
      busy: false,
      workspaceName: 'notes',
      onRespond: () => {},
    }),
  )
  expect(html).toContain('agent.approvalLabel.expired')
  expect(html).not.toContain('agent-approval-record" open')
  expect(html).not.toContain('data-pending')
})

it('keeps file changes and explicit sources in their messages without splitting the conversation', () => {
  const html = renderToStaticMarkup(
    createElement(AgentTranscript, {
      messages: [
        { ...message('1'), context: { activeFilePath: 'Ideas.md' } },
        {
          ...message('2'),
          context: { activeFilePath: 'Ideas.md', filePath: 'Ideas.md', selection: 'First quote' },
        },
        {
          ...message('3'),
          content: '好了',
          context: { activeFilePath: 'Projects/game.html' },
        },
        { ...message('4'), context: { activeFilePath: null } },
        {
          ...message('5'),
          context: {
            activeFilePath: 'Inbox/report.pdf',
            filePath: 'Ideas.md',
            selection: 'A different passage',
          },
        },
        {
          ...message('6'),
          context: {
            activeFilePath: 'Inbox/report.pdf',
            filePath: 'Other.md',
            selection: 'New source',
          },
        },
        {
          ...message('7'),
          conversationId: 'another-conversation',
          context: { activeFilePath: 'Background.md' },
        },
        {
          ...message('8'),
          context: { filePath: 'Other.md', selection: 'Back to quote' },
        },
      ],
      running: false,
      activeWorkspace: '/notes',
      busy: false,
      highlight: null,
      onOpenFile: () => {},
      onOpenMessage: () => {},
      onUndo: () => {},
      onUndoFiling: () => {},
      onDelete: () => {},
    }),
  )
  expect(html.match(/class="agent-date-divider"/g)).toHaveLength(1)
  expect(html).not.toContain('agent-source-divider')
  expect(html).toContain('Other.md')
  expect(html).toContain('Back to quote')
  expect(html).not.toContain('Projects/game.html')
  expect(html).not.toContain('report.pdf')
})

it.each([
  { activeFilePath: 'Guide.md' },
  { activeFilePath: null },
  { activeFilePath: undefined },
  { activeFilePath: 'Guide.md', filePath: 'Quotes.md', selection: 'Quoted passage' },
])(
  'keeps attachments and quotes with their message, without an editor heading ($activeFilePath)',
  (source) => {
    const html = renderToStaticMarkup(
      createElement(AgentTranscript, {
        messages: [
          {
            ...message('1'),
            content: '整理这个文件',
            context: {
              ...source,
              attachments: [{ id: 'csv', name: 'report.csv', size: 42, path: 'Inbox/report.csv' }],
            },
          },
          {
            ...message('2'),
            content: '现在读编辑器里的文章',
            context: { activeFilePath: 'Ideas.md' },
          },
        ],
        running: false,
        activeWorkspace: '/notes',
        busy: false,
        highlight: null,
        onOpenFile: () => {},
        onOpenMessage: () => {},
        onUndo: () => {},
        onUndoFiling: () => {},
        onDelete: () => {},
      }),
    )
    expect(html.match(/class="agent-date-divider"/g)).toHaveLength(1)
    expect(html).not.toContain('agent-source-divider')
    expect(html).toContain('report.csv')
    expect(html).not.toContain('Guide.md')
    expect(html).not.toContain('<strong>Ideas</strong>')
  },
)

it('shows Inbox receipt separately from changes and never offers import undo while reviewing a plan', () => {
  const html = renderToStaticMarkup(
    createElement(AgentReceipt, {
      receipt: {
        files: [{ id: 'file', name: 'booking.pdf', path: 'Inbox/booking.pdf', status: 'stored' }],
      },
      onOpen: () => {},
    }),
  )
  expect(html).toContain('agent-receipt')
  expect(html).toContain('booking.pdf')
  expect(html).not.toContain('agent.undo')
  expect(html).not.toContain('agent-changes')
  const imports = renderToStaticMarkup(
    createElement(AgentChanges, {
      messages: [
        {
          id: 'import',
          role: 'tool',
          content: '',
          createdAt: 1,
          change: { id: 'file', kind: 'import', path: 'Inbox/booking.pdf', undone: false },
        },
      ],
      disabled: false,
      onUndo: () => {},
      onOpenFile: () => {},
    }),
  )
  expect(imports).toBe('')
})

it('shows a single trash result as one card row with one restore action, then records restoration', () => {
  const messages: AgentMessage[] = [
    {
      id: 'trash-result',
      role: 'tool',
      content: '',
      createdAt: 1,
      change: { id: 'trash', kind: 'trash', path: 'Inbox/report.pdf', undone: false },
    },
  ]
  const render = (disabled = false) =>
    renderToStaticMarkup(
      createElement(AgentChanges, {
        messages,
        disabled,
        onUndo: () => {},
        onOpenFile: () => {},
      }),
    )
  const html = render()
  expect(html).toContain('agent-filing-row')
  expect(html).not.toContain('agent-filing-head')
  expect(html).not.toContain('<details')
  expect(html).toContain('agent.changeStatus.trash')
  expect(html).toContain('report.pdf')
  expect(html.match(/<button/g)).toHaveLength(1)
  expect(html).toContain('agent.restore')
  expect(render(true)).toContain('disabled=""')
  messages[0].change!.undone = true
  const restored = render()
  expect(restored).toContain('agent.restored')
  expect(restored).not.toContain('<button')
})

it('keeps change ownership across a deleted question and disables undo in other workspaces', () => {
  const onUndo = vi.fn(),
    onOpenFile = vi.fn()
  const change = (
    id: string,
    conversationId: string,
    workspaceRoot: string,
  ): AgentHistoryMessage => ({
    ...message(id),
    role: 'tool',
    conversationId,
    workspaceRoot,
    change: { id, kind: 'create-note', path: `${id}.md`, undone: false },
  })
  const output = AgentTranscript({
    messages: [message('1'), change('2', 'conversation', '/notes'), change('3', 'other', '/other')],
    running: false,
    busy: false,
    highlight: null,
    activeWorkspace: '/notes',
    onOpenFile,
    onOpenMessage: () => {},
    onUndo,
    onUndoFiling: () => {},
    onDelete: () => {},
  })
  const groups = output.props.children as ReactElement<{ children: ReactElement[] }>[]
  const cards = groups.flatMap((group) =>
    group.props.children.flat(Infinity).filter((child) => child?.type === AgentChanges),
  ) as ReactElement<Parameters<typeof AgentChanges>[0]>[]
  expect(cards).toHaveLength(2)
  expect(cards[0].props.disabled).toBe(false)
  expect(cards[1].props.disabled).toBe(true)
  cards[1].props.onUndo(['3'])
  expect(onUndo).toHaveBeenCalledWith('other', ['3'])
  cards[1].props.onOpenFile('3.md')
  expect(onOpenFile).toHaveBeenCalledWith('3.md', '/other')
})

it('keeps filing completion to one collapsed receipt and undoes the remaining filing together', () => {
  const changes: AgentMessage[] = [
    {
      id: 'import',
      role: 'tool',
      content: '',
      createdAt: 1,
      change: { id: 'import', kind: 'import', path: 'Inbox/report.pdf', undone: false },
    },
    {
      id: 'folder',
      role: 'tool',
      content: '',
      createdAt: 2,
      change: { id: 'folder', kind: 'create-folder', path: 'Reports', undone: false },
    },
    {
      id: 'move',
      role: 'tool',
      content: '',
      createdAt: 3,
      change: {
        id: 'move',
        kind: 'move',
        source: 'Inbox/report.pdf',
        path: 'Reports/report.pdf',
        undone: false,
      },
    },
    {
      id: 'note',
      role: 'tool',
      content: '',
      createdAt: 4,
      change: { id: 'note', kind: 'edit', path: 'index.md', undone: true },
    },
  ]
  const onUndo = vi.fn()
  const props = {
    filing: {
      id: 'batch',
      version: 1,
      state: 'completed' as const,
      unresolved: [],
      fileCount: 1,
      createdAt: 1,
      changes: changes.flatMap((item) =>
        item.change && item.change.kind !== 'import' ? [item.change] : [],
      ),
    },
    disabled: false,
    onUndo,
    onOpenFile: () => {},
  }
  const html = renderToStaticMarkup(createElement(AgentFilingResult, props))
  expect(html).toContain('agent-filing-result')
  expect(html).toContain('agent.organization.partiallyUndone')
  expect(html).not.toContain('class="agent-changes"')
  expect(html).not.toContain('agent-card-heading')
  expect(html).not.toContain('<time>')
  expect(html).not.toContain('<details class="agent-filing-details" open')
  expect(html).not.toContain('class="agent-quiet"')
  expect(html.match(/class="[^"]*agent-filing-undo/g)).toHaveLength(1)
  const findUndo = (node: unknown): ReactElement<{ onClick(): void }> | undefined => {
    if (!node || typeof node !== 'object') return undefined
    if (Array.isArray(node)) return node.map(findUndo).find(Boolean)
    const element = node as ReactElement<{ className?: string; children?: unknown }>
    return element.props?.className?.split(' ').includes('agent-filing-undo')
      ? (element as ReactElement<{ onClick(): void }>)
      : findUndo(element.props?.children)
  }
  findUndo(AgentFilingResult(props))!.props.onClick()
  expect(onUndo).toHaveBeenCalledOnce()
  expect(
    renderToStaticMarkup(createElement(AgentFilingResult, { ...props, disabled: true })),
  ).toContain('disabled=""')
  const undone = renderToStaticMarkup(
    createElement(AgentFilingResult, {
      ...props,
      filing: {
        ...props.filing,
        changes: props.filing.changes.map((change) => ({ ...change, undone: true })),
      },
    }),
  )
  expect(undone).toContain('agent.organization.undone')
  expect(undone).not.toContain('agent-filing-undo')
})

it('keeps two filing batches separate from unrelated edits after their question is deleted', () => {
  const filing = (id: string): AgentFiling => ({
    id,
    version: 1,
    state: 'completed',
    unresolved: [],
    createdAt: 2,
    fileCount: 1,
    changes: [
      {
        id: `${id}-move`,
        batchId: id,
        kind: 'move',
        source: 'Inbox/report.pdf',
        path: `${id}/report.pdf`,
        undone: false,
      },
    ],
  })
  const first = filing('first'),
    second = filing('second')
  const onUndoFiling = vi.fn()
  const props = {
    messages: [
      message('1'),
      {
        ...message('2'),
        role: 'tool' as const,
        change: { id: 'unrelated', kind: 'edit' as const, path: 'note.md', undone: false },
      },
      { ...message('3'), role: 'tool' as const, filing: first, change: first.changes[0] },
      { ...message('4'), role: 'tool' as const, filing: second, change: second.changes[0] },
    ],
    running: false,
    busy: false,
    activeWorkspace: '/notes',
    highlight: null,
    onOpenFile: () => {},
    onOpenMessage: () => {},
    onDelete: () => {},
    onUndo: () => {},
    onUndoFiling,
  }
  const output = AgentTranscript(props)
  const groups = output.props.children as ReactElement<{ children: ReactElement[] }>[]
  const children = groups.flatMap((group) => group.props.children.flat(Infinity))
  const batches = children.filter((child) => child?.type === AgentFilingResult) as ReactElement<
    Parameters<typeof AgentFilingResult>[0]
  >[]
  expect(batches).toHaveLength(2)
  batches[0].props.onUndo()
  batches[1].props.onUndo()
  expect(onUndoFiling.mock.calls).toEqual([
    ['conversation', 'first'],
    ['conversation', 'second'],
  ])
  const [ordinary] = children.filter((child) => child?.type === AgentChanges) as ReactElement<
    Parameters<typeof AgentChanges>[0]
  >[]
  expect(ordinary.props.messages.map((item) => item.change?.id)).toEqual(['unrelated'])
  const clipped = renderToStaticMarkup(
    createElement(AgentTranscript, { ...props, messages: [props.messages[2]] }),
  )
  expect(clipped).toContain('agent-filing-result')
  expect(clipped).not.toContain('class="agent-changes"')
  expect(clipped).not.toContain('class="agent-quiet"')
})

it('keeps unresolved operations visible after all confirmed changes have been undone', () => {
  const filing: AgentFiling = {
    id: 'batch',
    version: 1,
    state: 'failed',
    createdAt: 1,
    fileCount: 2,
    changes: [{ id: 'a', kind: 'move', source: 'Inbox/a.pdf', path: 'Filed/a.pdf', undone: true }],
    unresolved: [
      { id: 'b', kind: 'move', source: 'Inbox/b.pdf', path: 'Filed/b.pdf', undone: false },
    ],
  }
  const props = { filing, disabled: false, onUndo: () => {}, onOpenFile: () => {} }
  const html = renderToStaticMarkup(createElement(AgentFilingResult, props))
  expect(html).toContain('agent.organization.unresolved')
  expect(html).toContain('agent.organization.unresolvedHelp')
  expect(html).toContain('Inbox/b.pdf → Filed/b.pdf')
  expect(html).not.toContain('agent.organization.undone')
  expect(html).not.toContain('data-undone="true"><details')
  expect(html).not.toContain('agent-filing-undo')
  const partial = renderToStaticMarkup(
    createElement(AgentFilingResult, {
      ...props,
      filing: {
        ...filing,
        changes: filing.changes.map((change) => ({ ...change, undone: false })),
      },
    }),
  )
  expect(partial).toContain('agent.organization.undoConfirmed')
  expect(partial.match(/class="[^"]*agent-filing-undo/g)).toHaveLength(1)
  expect(partial).not.toContain('class="agent-quiet"')
})

it('separates an overnight reply by its actual local date, without splitting again for files or conversations', () => {
  const sent = new Date(2026, 10, 10, 23, 59).getTime()
  const replied = new Date(2026, 10, 11, 0, 1).getTime()
  const render = (messages: AgentHistoryMessage[], running = false) =>
    renderToStaticMarkup(
      createElement(AgentTranscript, {
        messages,
        running,
        activeConversation: 'conversation',
        activePermission: 'permission',
        busy: false,
        activeWorkspace: '/notes',
        highlight: null,
        onOpenFile: () => {},
        onOpenMessage: () => {},
        onUndo: () => {},
        onUndoFiling: () => {},
        onDelete: () => {},
      }),
    )
  const messages: AgentHistoryMessage[] = [
    { ...message('1'), createdAt: sent },
    { ...message('2'), role: 'assistant', content: 'Overnight reply', createdAt: replied },
    {
      ...message('3'),
      context: { activeFilePath: 'Projects/game.html' },
      createdAt: replied + 1000,
    },
    { ...message('4'), conversationId: 'another', createdAt: replied + 2000 },
  ]
  const html = render(messages)
  expect(html.match(/class="agent-date-divider"/g)).toHaveLength(2)
  expect(html.indexOf(new Date(replied).toISOString())).toBeLessThan(
    html.indexOf('Overnight reply'),
  )
  const partial = render(messages.slice(1))
  expect(partial.match(/class="agent-date-divider"/g)).toHaveLength(1)
  expect(partial).not.toContain(new Date(sent).toISOString())
  const pending = render(
    [
      { ...message('1'), createdAt: sent },
      {
        ...message('2'),
        role: 'tool',
        content: 'Reading report',
        createdAt: sent + 1,
        toolStatus: 'pending',
        toolActivity: { kind: 'read' },
      },
      {
        ...message('3'),
        role: 'tool',
        createdAt: replied,
        approval: {
          id: 'permission',
          status: 'pending',
          operation: { kind: 'native', title: 'Read report', detail: '{}' },
        },
      },
    ],
    true,
  )
  expect(pending.match(/class="agent-date-divider"/g)).toHaveLength(2)
  expect(pending).toContain('data-current="true"')
  expect(pending).not.toContain('agent.activityEnded')
  expect(pending).toContain('data-pending')
})

it('describes steps by what they acted on and merges back-to-back browsing', () => {
  const step = (id: string, content: string, toolActivity: AgentMessage['toolActivity']) => ({
    id,
    role: 'tool' as const,
    content,
    toolStatus: 'completed' as const,
    toolActivity,
    createdAt: 1,
  })
  const html = renderToStaticMarkup(
    createElement(AgentActivity, {
      active: false,
      messages: [
        step('run', 'pdftotext a.pdf -', { kind: 'execute', detail: 'Extract PDF text' }),
        step('raw', 'ls -la Projects\nmore', { kind: 'execute' }),
        step('root', 'melo_list_files', { kind: 'other', target: '.' }),
        step('projects', 'melo_list_files', { kind: 'other', target: 'Projects/融资' }),
        step('search', 'melo_search', { kind: 'other', detail: 'BP' }),
      ],
    }),
  )
  const summary = html.slice(0, html.indexOf('</button>'))
  expect(summary).toContain('agent.activitySummary.browse')
  expect(summary).toContain('agent.activitySummary.command')
  expect(summary).not.toContain('agent.activitySummary.read')
  expect(html).toContain('Extract PDF text')
  expect(html).toContain('ls -la Projects')
  expect(html).not.toContain('ls -la Projects\nmore</span>')
  expect(html).toContain('“BP”')
  // The two folder steps read as one row.
  expect(html.match(/agent\.activityVerbs\.browse/g)).toHaveLength(1)
  expect(html).toContain('agent.workspaceRoot')
  expect(html).toContain('Projects/融资')
})

it('folds live activity by default and merges repeated native searches and fetches', () => {
  const html = renderToStaticMarkup(
    createElement(AgentActivity, {
      active: true,
      messages: [
        {
          id: 's1',
          role: 'tool',
          content: 'Search: multica',
          toolStatus: 'completed',
          toolActivity: { kind: 'search', detail: 'multica' },
          createdAt: 1,
        },
        {
          id: 's2',
          role: 'tool',
          content: 'Search: multica',
          toolStatus: 'completed',
          toolActivity: { kind: 'search', detail: 'multica' },
          createdAt: 2,
        },
        {
          id: 's3',
          role: 'tool',
          content: 'Search: multica pricing',
          toolStatus: 'completed',
          toolActivity: { kind: 'search', detail: 'multica pricing' },
          createdAt: 3,
        },
        {
          id: 'f1',
          role: 'tool',
          content: 'Fetch https://multica.ai/pricing',
          toolStatus: 'completed',
          toolActivity: { kind: 'fetch', detail: 'multica.ai/pricing' },
          createdAt: 4,
        },
        {
          id: 's4',
          role: 'tool',
          content: 'Search: multica competitors',
          toolStatus: 'pending',
          toolActivity: { kind: 'search', detail: 'multica competitors' },
          createdAt: 5,
        },
      ],
    }),
  )
  const head = html.slice(0, html.indexOf('</button>'))
  const trace = html.slice(html.indexOf('agent-activity-trace'))
  // Default collapsed while active; header stays a quiet step counter while the bottom bar owns live status.
  expect(head).toContain('aria-expanded="false"')
  expect(html).toContain('class="agent-activity-trace" hidden=""')
  expect(head).toContain('agent.activityStepCount')
  expect(head).not.toContain('agent-shimmer')
  // Live status for the bottom bar tracks the active search, thinking, or clears once tools finish.
  const identity = ((key: string) => key) as Parameters<typeof liveActivityStatus>[1]
  expect(
    liveActivityStatus(
      [
        {
          id: 's4',
          role: 'tool',
          content: 'Search: multica competitors',
          toolStatus: 'pending',
          toolActivity: { kind: 'search', detail: 'multica competitors' },
          createdAt: 5,
        },
      ],
      identity,
    ),
  ).toBe('agent.activityVerbs.search “multica competitors”')
  expect(
    liveActivityStatus(
      [
        {
          id: 't1',
          role: 'assistant',
          content: '',
          thought: { text: 'Checking pricing', durationMs: 100 },
          createdAt: 6,
        },
        {
          id: 'p1',
          role: 'tool',
          content: '',
          plan: [{ content: 'Check pricing', status: 'in_progress' }],
          createdAt: 7,
        },
      ],
      identity,
    ),
  ).toBe('agent.thinking')
  expect(
    liveActivityStatus(
      [
        {
          id: 's1',
          role: 'tool',
          content: 'Search: multica',
          toolStatus: 'completed',
          toolActivity: { kind: 'search', detail: 'multica' },
          createdAt: 1,
        },
        { id: 'reply', role: 'assistant', content: 'Multica pricing...', createdAt: 2 },
      ],
      identity,
    ),
  ).toBeUndefined()
  // Completed searches merge into one row with deduplicated queries and a repeat count.
  expect(trace.match(/agent\.activityVerbs\.search/g)).toHaveLength(2)
  expect(trace).toContain('agent.activityRepeatCount')
  expect(trace).toContain('>“multica”agent.activitySummary.separator“multica pricing”</span>')
  expect(trace).toContain('agent.activityVerbs.fetch')
  expect(trace).toContain('multica.ai/pricing')

  // Bare native searches without extracted queries still merge into one counted row.
  const bare = renderToStaticMarkup(
    createElement(AgentActivity, {
      active: false,
      messages: [1, 2, 3, 4].map((index) => ({
        id: `bare-${index}`,
        role: 'tool' as const,
        content: 'Search',
        toolStatus: 'completed' as const,
        toolActivity: { kind: 'search' as const },
        createdAt: index,
      })),
    }),
  )
  const bareTrace = bare.slice(bare.indexOf('agent-activity-trace'))
  expect(bareTrace.match(/agent\.activityKinds\.search/g)).toHaveLength(1)
  expect(bareTrace).toContain('agent.activityRepeatCount')

  // Reading multiple distinct files does not append "N times", and a group uses the verb of its described items.
  const mixed = renderToStaticMarkup(
    createElement(AgentActivity, {
      active: false,
      messages: [
        {
          id: 'r1',
          role: 'tool',
          content: 'Read a.md',
          toolStatus: 'completed',
          toolActivity: { kind: 'read', target: '/notes/a.md' },
          createdAt: 1,
        },
        {
          id: 'r2',
          role: 'tool',
          content: 'Read b.md',
          toolStatus: 'completed',
          toolActivity: { kind: 'read', target: '/notes/b.md' },
          createdAt: 2,
        },
        {
          id: 'r3',
          role: 'tool',
          content: 'Read c.md',
          toolStatus: 'completed',
          toolActivity: { kind: 'read', target: '/notes/c.md' },
          createdAt: 3,
        },
        {
          id: 'f-bare',
          role: 'tool',
          content: 'Fetch',
          toolStatus: 'completed',
          toolActivity: { kind: 'fetch' },
          createdAt: 4,
        },
        {
          id: 'f-url',
          role: 'tool',
          content: 'Fetch https://multica.ai',
          toolStatus: 'completed',
          toolActivity: { kind: 'fetch', detail: 'multica.ai' },
          createdAt: 5,
        },
      ],
    }),
  )
  const mixedTrace = mixed.slice(mixed.indexOf('agent-activity-trace'))
  expect(mixedTrace).not.toContain('agent.activityRepeatCount')
  expect(mixedTrace).toContain('agent.activityVerbs.fetch')
  expect(mixedTrace).not.toContain('agent.activityKinds.fetch')
  expect(mixedTrace).toContain('title="multica.ai"')
})

const transcript = (messages: AgentHistoryMessage[]) =>
  renderToStaticMarkup(
    createElement(AgentTranscript, {
      messages,
      running: false,
      busy: false,
      activeWorkspace: '/notes',
      highlight: null,
      onOpenFile: () => {},
      onOpenMessage: () => {},
      onRespond: () => {},
      onUndo: () => {},
      onUndoFiling: () => {},
      onDelete: () => {},
    }),
  )
const base = { conversationId: 'c', workspaceRoot: '/notes', createdAt: 1 }

it('folds a finished plan into the process summary instead of a row of its own', () => {
  const plan = [
    { content: 'Read notes', status: 'completed' as const },
    { content: 'File them', status: 'completed' as const },
  ]
  const ask = { ...base, id: 'ask', sequence: 1, role: 'user' as const, content: 'File my notes' }
  const done = { ...base, id: 'plan', sequence: 2, role: 'tool' as const, content: '', plan }
  const read = {
    ...base,
    id: 'read',
    sequence: 3,
    role: 'tool' as const,
    content: 'melo_read_document',
    toolStatus: 'completed' as const,
    toolActivity: { kind: 'read' as const, target: 'Inbox/a.md' },
  }
  const withProcess = transcript([ask, done, read])
  expect(withProcess).toContain('agent.activitySummary.steps')
  expect(withProcess).not.toContain('agent-plan-complete')
  // Without a process block there is nowhere else to say it.
  expect(transcript([ask, done])).toContain('agent-plan-complete')
})

it('notes where each sent attachment was saved in its size line, without a separate receipt row', () => {
  const ask = {
    ...base,
    id: 'ask',
    sequence: 1,
    role: 'user' as const,
    content: 'File this',
    context: { attachments: [{ id: 'a', name: 'budget.xlsx', size: 10 }] },
  }
  const receipt = {
    ...base,
    id: 'receipt',
    sequence: 2,
    role: 'tool' as const,
    content: '',
    receipt: {
      files: [
        { id: 'a', name: 'budget.xlsx', path: 'Inbox/budget.xlsx', status: 'stored' as const },
      ],
    },
  }
  const html = transcript([ask, receipt] as AgentHistoryMessage[])
  expect(html).toMatch(/<small>[^<]*agent\.receipt\.saved<\/small>/)
  expect(html).not.toContain('agent-attachments-receipt')
  expect(html).not.toContain('class="agent-receipt"')
})

it('opens the answer with the process line instead of splitting the reply around it', () => {
  const ask = { ...base, id: 'ask', sequence: 1, role: 'user' as const, content: 'Move it' }
  const intro = { ...base, id: 'intro', sequence: 2, role: 'assistant' as const, content: 'INTRO' }
  const step = {
    ...base,
    id: 'step',
    sequence: 3,
    role: 'tool' as const,
    content: 'melo_list_files',
    toolStatus: 'completed' as const,
    toolActivity: { kind: 'read' as const, target: 'Projects' },
  }
  const done = { ...base, id: 'done', sequence: 4, role: 'assistant' as const, content: 'DONE' }
  const html = transcript([ask, intro, step, done])
  expect(html.indexOf('agent-activity-head')).toBeLessThan(html.indexOf('INTRO'))
  expect(html.indexOf('INTRO')).toBeLessThan(html.indexOf('DONE'))
})

it('renders scheduled task trigger messages as a quiet collapsible header and supports scheduled task approvals', () => {
  const scheduled = {
    ...base,
    id: 'sched-1',
    sequence: 1,
    role: 'user' as const,
    content: 'Organize Inbox notes every night',
    scheduled: {
      taskId: '11111111-1111-4111-8111-111111111111',
      taskName: 'Daily Inbox Cleanup',
      trigger: 'scheduled' as const,
    },
  }
  const reply = {
    ...base,
    id: 'reply-1',
    sequence: 2,
    role: 'assistant' as const,
    content: 'All sorted.',
  }
  const html = transcript([scheduled, reply])
  expect(html).toContain('agent-scheduled')
  expect(html).toContain('Daily Inbox Cleanup')
  expect(html).toContain('agent.schedules.trigger.scheduled')
  expect(html).not.toContain('agent-user-text')

  const approvalHtml = renderToStaticMarkup(
    createElement(AgentPermission, {
      active: true,
      busy: false,
      workspaceName: 'notes',
      onRespond: () => {},
      permission: {
        id: 'perm-sched',
        status: 'pending',
        operation: {
          kind: 'scheduled-task-save',
          task: {
            name: 'Weekly Digest',
            prompt: 'Summarize recent notes',
            schedule: { kind: 'weekly', weekdays: [5], hour: 17, minute: 0 },
            missedPolicy: 'run_once',
            enabled: true,
          },
        },
      },
    }),
  )
  expect(approvalHtml).toContain('agent.actions.saveScheduledTask')
  expect(approvalHtml).toContain('Weekly Digest')
  expect(approvalHtml).toContain('Summarize recent notes')
})
