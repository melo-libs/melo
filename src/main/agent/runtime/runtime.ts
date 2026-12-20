import { RequestError, type McpServer, type SessionNotification } from '@agentclientprotocol/sdk'
import { conversationConfiguration } from '../../../shared/agentApi'
import type { AgentConfiguration, AgentConversation } from '../../../shared/types/agent'
import type { AgentRuntime, RuntimeFactory, RuntimeRequest } from '../agentTypes'
import { RuntimeEnvironment } from './runtimeEnvironment'
import { HarnessProcess } from './harnessProcess'
import { ownedMcpTool } from './toolIdentity'
import { runtimeOutput } from './runtimeOutput'
import { WORKSPACE_ROOT_TARGET, type AgentToolActivity } from '../../../shared/agentActivity'
import { AGENT_TOOLS, type AgentToolName } from '../../../shared/agentCapabilities'
import { z } from 'zod'
import { ApprovalUnavailableError } from '../approval'

function toolFileTarget(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return
  if ('file_path' in input && typeof input.file_path === 'string') return input.file_path
  if ('path' in input && typeof input.path === 'string') return input.path
  return undefined
}

const DETAIL_LIMIT = 200
const URL_DETAIL_LIMIT = 64
const toolArguments = z.object({ arguments: z.record(z.string(), z.unknown()) })
const listFilesInput = z.object({ directory: z.string() })
const searchInput = z.object({ query: z.string() })
// Claude Code asks the model for a one-line purpose with every shell command.
const commandInput = z.union([
  z.object({ description: z.string() }),
  z.object({ command_description: z.string() }).transform((input) => ({
    description: input.command_description,
  })),
])

const GENERIC_SEARCH_TITLE = /^(?:(?:web\s*search|search(?:ing)?)(?:\s+for)?|grep|glob)\b[\s:–—-]*/i
const SURROUNDING_QUOTES = /^[`"“'‘]+|[`"”'’]+$/g
const URL_IN_TEXT = /https?:\/\/\S+/i

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

const asText = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const asTextList = (value: unknown): string | undefined =>
  Array.isArray(value)
    ? value
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean)
        .join(', ') || undefined
    : undefined

function firstText(values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return undefined
}

function formatUrlDetail(raw: string): string | undefined {
  const cleaned = raw.trim().replace(/[),.;]+$/, '')
  if (!cleaned) return undefined
  try {
    const parsed = new URL(cleaned)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
    const host = parsed.hostname.replace(/^www\./i, '')
    if (!host) return undefined
    const path =
      parsed.pathname && parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : ''
    const display = `${host}${path}`
    return display.slice(0, URL_DETAIL_LIMIT)
  } catch {
    return undefined
  }
}

function searchDetailFromTitle(title?: string): string | undefined {
  const trimmed = title?.trim()
  if (!trimmed) return undefined
  const stripped = trimmed.replace(GENERIC_SEARCH_TITLE, '').replace(SURROUNDING_QUOTES, '').trim()
  if (!stripped || stripped === '…' || stripped === '...' || stripped.toLowerCase() === 'tool')
    return undefined
  return formatUrlDetail(stripped) ?? stripped
}

/** The object of a step in the user's terms, so the trace says what was browsed, searched or run. */
export function toolSubject(
  rawInput: unknown,
  provider: AgentConfiguration['provider'],
  owned: AgentToolName | undefined,
  kind: AgentToolActivity['kind'] | undefined,
  title?: string,
): Pick<AgentToolActivity, 'target' | 'detail'> & { kind?: AgentToolActivity['kind'] } {
  // Codex wraps MCP arguments; Claude passes them as the raw input.
  const input =
    owned && provider === 'codex' ? toolArguments.safeParse(rawInput).data?.arguments : rawInput
  if (owned === AGENT_TOOLS.listFiles.name) {
    const directory = listFilesInput.safeParse(input).data?.directory
    return directory === undefined ? {} : { target: directory || WORKSPACE_ROOT_TARGET }
  }
  if (owned === AGENT_TOOLS.search.name || owned === AGENT_TOOLS.searchHistory.name) {
    const query = searchInput.safeParse(input).data?.query
    return query ? { detail: query.slice(0, DETAIL_LIMIT) } : {}
  }
  if (kind === 'search') {
    // Provider tool inputs often carry nullable Option fields or non-object action tags;
    // read each field independently so one unrelated value cannot discard the query.
    const record = asRecord(input)
    const action = asRecord(record?.action)
    const query = firstText([
      asText(record?.query),
      asText(record?.q),
      asText(record?.pattern),
      asTextList(record?.queries),
      asText(action?.query),
      asText(action?.pattern),
      asTextList(action?.queries),
    ])
    const url = firstText([asText(record?.url), asText(action?.url)])
    const detail = query ?? (url ? formatUrlDetail(url) : undefined) ?? searchDetailFromTitle(title)
    return detail ? { detail: detail.slice(0, DETAIL_LIMIT) } : {}
  }
  if (kind === 'fetch') {
    const record = asRecord(input)
    const action = asRecord(record?.action)
    const url = firstText([
      asText(record?.url),
      asText(action?.url),
      title?.match(URL_IN_TEXT)?.[0],
    ])
    if (url) {
      const detail = formatUrlDetail(url)
      return detail ? { detail } : {}
    }
    // Claude ACP reports WebSearch with kind="fetch"; treat query-based web searches as search.
    const query = firstText([
      asText(record?.query),
      asText(record?.q),
      asTextList(record?.queries),
      asText(action?.query),
      asTextList(action?.queries),
    ])
    const isSearchTitle = !!title && GENERIC_SEARCH_TITLE.test(title.trim())
    if (query || isSearchTitle) {
      const detail = query ?? searchDetailFromTitle(title)
      return detail ? { kind: 'search', detail: detail.slice(0, DETAIL_LIMIT) } : { kind: 'search' }
    }
    return {}
  }
  if (kind === 'execute') {
    const description = commandInput.safeParse(input).data?.description
    return description ? { detail: description.slice(0, DETAIL_LIMIT) } : {}
  }
  return {}
}

interface Tools {
  config: Extract<McpServer, { type: 'http' }>
  readonly busy: boolean
  close(): Promise<void>
}

export function createRuntimeFactory(options: {
  environment: RuntimeEnvironment
  codexLauncher: string
  configuration(provider: AgentConfiguration['provider']): AgentConfiguration
  nativePreferences?(
    provider: AgentConfiguration['provider'],
    signal: AbortSignal,
  ): Promise<NonNullable<AgentConfiguration['native']>>
  apiKey(provider: AgentConfiguration['provider']): string | undefined
  tools(request: RuntimeRequest): Promise<Tools>
  imageDirectory?(conversationId: string): Promise<string>
  onApiAuthenticationFailed?(configuration: AgentConfiguration, apiKey: string): void
}): RuntimeFactory {
  const host = new HarnessProcess()
  const failure = (error: unknown, configuration: AgentConfiguration, apiKey?: string) => {
    const result = runtimeFailure(error, configuration, apiKey)
    if (configuration.access === 'api' && apiKey && result.message === 'AGENT_API_AUTH_FAILED')
      options.onApiAuthenticationFailed?.(configuration, apiKey)
    return result
  }
  const configurationFor = (conversation: AgentConversation) =>
    conversationConfiguration(options.configuration(conversation.provider), conversation)
  const prepareConfiguration = async (configuration: AgentConfiguration, signal: AbortSignal) => {
    if (configuration.access !== 'native' || !options.nativePreferences) return configuration
    const native = await options.nativePreferences(configuration.provider, signal)
    signal.throwIfAborted()
    return { ...configuration, native }
  }
  let preparation = new AbortController()
  const create: RuntimeFactory = async (request) => {
    request.signal.throwIfAborted()
    let configuration = configurationFor(request.conversation)
    if (configuration.provider !== request.conversation.provider)
      throw new Error('AGENT_PROVIDER_CHANGED')
    const apiKey =
      configuration.access === 'api' ? options.apiKey(configuration.provider) : undefined
    const output = runtimeOutput(apiKey)
    // Reasoning streams interleave with the reply, so each keeps its own split-key buffer.
    const reasoning = runtimeOutput(apiKey)
    try {
      configuration = await prepareConfiguration(configuration, request.signal)
    } catch (error) {
      throw failure(error, configuration, apiKey)
    }
    const tools = await options.tools(request)
    let lease: Awaited<ReturnType<HarnessProcess['open']>> | undefined
    let completed = false
    let toolName = tools.config.name
    let closing: Promise<void> | null = null
    const close = () =>
      (closing ??= (async () => {
        // Refuse further tool calls immediately, then release the owned runtime;
        // drain an already-approved edit before releasing its document service.
        const drained = tools.close()
        try {
          if (lease) await lease.release(completed)
        } finally {
          await drained
        }
      })())
    const abortStartup = () => {
      void close().catch((error) => console.error('Agent startup cleanup failed', error))
    }
    request.signal.addEventListener('abort', abortStartup, { once: true })
    const toolPresentations = new Map<string, { title: string; activity?: AgentToolActivity }>()
    const ownedTools = new Map<string, AgentToolName>()
    const update = ({ update }: SessionNotification) => {
      if (update.sessionUpdate === 'plan') {
        request.onEvent({
          type: 'plan',
          entries: update.entries.map((entry) => ({
            content: output.sanitize(entry.content),
            status: entry.status,
          })),
        })
      }
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
        if (
          configuration.provider === 'codex' &&
          update.content.text.startsWith(
            'Warning: Falling back from WebSockets to HTTPS transport.',
          ) &&
          update.content.text.length < 512
        ) {
          request.onEvent({
            type: 'tool',
            id: 'connection-fallback',
            title: 'network_fallback',
            status: 'completed',
          })
          return
        }
        const text = output.push(update.content.text)
        if (text) request.onEvent({ type: 'text', text })
      }
      if (update.sessionUpdate === 'agent_thought_chunk' && update.content.type === 'text') {
        const text = reasoning.push(update.content.text)
        if (text) request.onEvent({ type: 'thought', text })
      }
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        const owned = ownedMcpTool(update, configuration.provider, toolName)
        if (owned) ownedTools.set(update.toolCallId, owned)
        const previous = toolPresentations.get(update.toolCallId)
        const title = update.title ? output.sanitize(update.title) : (previous?.title ?? 'Tool')
        const kind =
          previous?.activity?.kind === 'search' && update.kind === 'fetch'
            ? 'search'
            : (update.kind ?? previous?.activity?.kind)
        const subject = toolSubject(
          update.rawInput,
          configuration.provider,
          ownedTools.get(update.toolCallId),
          kind,
          update.title ?? undefined,
        )
        const target =
          update.locations?.[0]?.path ??
          subject.target ??
          toolFileTarget(update.rawInput) ??
          previous?.activity?.target
        const detail = subject.detail ?? previous?.activity?.detail
        const resolvedKind = subject.kind ?? kind
        const activity = resolvedKind
          ? {
              kind: resolvedKind,
              ...(target && { target: output.sanitize(target) }),
              ...(detail && { detail: output.sanitize(detail) }),
            }
          : undefined
        toolPresentations.set(update.toolCallId, { title, activity })
        request.onEvent({
          type: 'tool',
          id: update.toolCallId,
          title: ownedTools.get(update.toolCallId) ?? title,
          ...(activity && { activity }),
          status:
            update.status === 'completed'
              ? 'completed'
              : update.status === 'failed'
                ? 'failed'
                : 'pending',
        })
      }
    }
    try {
      request.signal.throwIfAborted()
      const opened = await host.open({
        environment: options.environment,
        codexLauncher: options.codexLauncher,
        configuration,
        apiKey,
        workspaceRoot: request.conversation.workspaceRoot,
        signal: request.signal,
        mcpServers: [tools.config],
        onUpdate: update,
        onPermission: async (permission) => {
          const owned =
            ownedMcpTool(permission.toolCall, configuration.provider, toolName) ??
            ownedTools.get(permission.toolCall.toolCallId)
          if (owned) {
            ownedTools.set(permission.toolCall.toolCallId, owned)
            request.onEvent({
              type: 'tool',
              id: permission.toolCall.toolCallId,
              title: owned,
              status: 'pending',
            })
          }
          // Owned MCP tools approve their own changes. A native request that
          // survives the Harness mode still requires the user's decision.
          let allowed = !!owned
          if (!owned) {
            try {
              allowed = await request.authorize({
                kind: 'native',
                title: output.sanitize(permission.toolCall.title ?? 'Agent permission'),
                detail: output.sanitize(JSON.stringify(permission.toolCall.rawInput ?? {})),
              })
            } catch (error) {
              if (!(error instanceof ApprovalUnavailableError)) throw error
              // A cancelled outcome loses the cause in the adapter's permission handling.
              throw RequestError.requestCancelled(undefined, error.message)
            }
          }
          const option =
            allowed && !request.signal.aborted && request.isActive()
              ? permission.options.find((option) => option.kind === 'allow_once')
              : undefined
          return option
            ? { outcome: { outcome: 'selected', optionId: option.optionId } }
            : { outcome: { outcome: 'cancelled' } }
        },
      })
      lease = opened
      toolName = opened.toolName
      const active = opened.connection
      // The session keeps what it was told; storage is introduced with its first turn.
      let introduced = false
      const runtime: AgentRuntime = {
        async prompt(text, signal) {
          completed = false
          ownedTools.clear()
          toolPresentations.clear()
          const cancel = () => {
            active.cancel().catch((error) => console.error('Agent cancel failed', error))
          }
          try {
            signal.throwIfAborted()
            if (options.imageDirectory && !introduced) {
              const directory = await options.imageDirectory(request.conversation.id)
              signal.throwIfAborted()
              text = `Conversation image storage: ${JSON.stringify(directory)}. Put final images generated for this chat here, never in the user's workspace unless they explicitly request saving there. Use a new filename for each image. Display them with ![description](melo-image:${request.conversation.id}/URL_ENCODED_FILENAME), replacing URL_ENCODED_FILENAME with the actual encoded basename. These are chat images, not saved notes. Intermediate scripts and conversions still belong in $TMPDIR. Remote image URLs can be displayed directly without saving a copy. If a chat image has been cleared, do not claim it still exists or silently regenerate it.\n\n${text}`
            }
            signal.addEventListener('abort', cancel, { once: true })
            const response = await active.prompt([{ type: 'text', text }])
            introduced = true
            completed = response.stopReason !== 'cancelled'
            // A Melo tool call outliving a stopped turn would land in the next one; close
            // the session so the next turn starts clean, as every turn did before.
            if (!completed && tools.busy) await close()
          } catch (error) {
            // Typed prompt failures also cover auth changes after initialization.
            throw failure(error, configuration, apiKey)
          } finally {
            signal.removeEventListener('abort', cancel)
            const thought = reasoning.flush()
            if (thought) request.onEvent({ type: 'thought', text: thought })
            const tail = output.flush()
            if (tail) request.onEvent({ type: 'text', text: tail })
          }
        },
        close,
        get closed() {
          return !!closing || active.isClosed
        },
      }
      return runtime
    } catch (error) {
      await close()
      throw failure(error, configuration, apiKey)
    } finally {
      request.signal.removeEventListener('abort', abortStartup)
    }
  }
  create.prepare = async (conversation) => {
    const signal = preparation.signal
    let configuration = configurationFor(conversation)
    const apiKey =
      configuration.access === 'api' ? options.apiKey(configuration.provider) : undefined
    try {
      configuration = await prepareConfiguration(configuration, signal)
      signal.throwIfAborted()
      await host.prepare({
        environment: options.environment,
        codexLauncher: options.codexLauncher,
        workspaceRoot: conversation.workspaceRoot,
        configuration,
        apiKey,
      })
    } catch (error) {
      throw failure(error, configuration, apiKey)
    }
  }
  create.close = async () => {
    preparation.abort()
    preparation = new AbortController()
    await host.close()
  }
  return create
}

function runtimeFailure(error: unknown, configuration: AgentConfiguration, apiKey?: string): Error {
  const message =
    error instanceof RequestError && error.code === RequestError.authRequired().code
      ? configuration.access === 'native'
        ? 'AGENT_SIGN_IN_REQUIRED'
        : 'AGENT_API_AUTH_FAILED'
      : error instanceof Error
        ? error.message
        : 'Agent request failed'
  return new Error(runtimeOutput(apiKey).sanitize(message))
}
