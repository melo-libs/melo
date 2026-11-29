import { assertTagOnlyChange, updateDocumentTags } from '@shared/documentTags'
import { atom } from 'jotai'
import type { Editor } from '@tiptap/core'
import i18n from '../i18n'
import { appStore } from './appStore'
import { setTabSaveStateAtom, promoteTabAtom, closeTabAtom, type SaveStatus } from './editor'
import { toast } from '../components/Toaster'
import { splitFrontmatter } from '@shared/frontmatter'
import { createSaveScheduler, type SaveScheduler } from '../lib/saveScheduler'
import { createDocumentTagEditor } from '../lib/documentTagEditor'
import { stripMarkdownExtension } from '@shared/fileKinds'
import { agentRevision } from '@shared/agentRevision'
import type { AgentDocumentRequest, AgentDocumentReply } from '@shared/types/agent'

/* ============================================================
   Document sessions — the single owner of everything "save".

   One session per open tab holds the file's frontmatter, the last
   saved baseline, the disk mtime, dirty state and the save timers.
   Components only decide WHEN to call (edit notifications, Cmd+S,
   tab switch, close) and what dialogs to show; all state and the
   write path live here. Tab-visible state (dirty / saveStatus /
   lastSavedAt) is mirrored into tabsAtom through the explicit
   appStore, since this module runs outside React.

   Identity note: `displayedId` tracks which document the editor
   REALLY shows right now. It is set by EditorPage only after the
   document's body has been applied — never assume the active tab id
   equals the displayed document during a switch, that's how content
   ends up saved into the wrong file.
   ============================================================ */

const IDLE_MS = 10_000
const MAX_WAIT_MS = 60_000

export function getMarkdown(editor: Editor): string {
  return (editor as unknown as { getMarkdown?: () => string }).getMarkdown?.() ?? editor.getText()
}

interface Session {
  id: string
  canonicalPath: string | null
  kind: 'file' | 'untitled'
  frontmatter: string
  savedFrontmatter: string
  /** Last content known to be on disk. null = no successful load/save yet,
   *  in which case the session never writes (a failed read must not lead
   *  to overwriting the file with an empty document). */
  baseline: string | null
  /** Latest body snapshot for non-displayed sessions and untitled buffers. */
  content: string | null
  mtime: number | null
  dirty: boolean
  dirtyRev: number
  /** Tombstone: closed sessions ignore late async completions. */
  closed: boolean
  scheduler: SaveScheduler
  saving: Promise<boolean> | null
  errorToasted: boolean
  warnedExternalMtime: number | null
  loadToken: number
  tagEditor: ReturnType<typeof createDocumentTagEditor> | null
}

const sessions = new Map<string, Session>()
export const displayedMetadataAtom = atom<{ id: string; frontmatter: string } | null>(null)

function publishMetadata(): void {
  const session = displayedId ? sessions.get(displayedId) : undefined
  appStore.set(
    displayedMetadataAtom,
    session ? { id: session.id, frontmatter: session.frontmatter } : null,
  )
}
/** The document the editor currently displays (set post-apply). */
let displayedId: string | null = null
let activeEditor: Editor | null = null
/** Registered by EditorPage: knows how to put a reloaded body into the
 *  editor (setContent + state rebuild + recounts). */
let reloadApplier: ((body: string, preserveHistory?: boolean) => void) | null = null

const isUntitled = (id: string) => id.startsWith('untitled-')

const setTabState = (patch: {
  id: string
  dirty?: boolean
  saveStatus?: SaveStatus
  lastSavedAt?: number | null
}) => appStore.set(setTabSaveStateAtom, patch)

function tabTitle(id: string): string {
  const base = id.split('/').pop() ?? id
  return stripMarkdownExtension(base)
}

function ensure(id: string): Session {
  let s = sessions.get(id)
  if (!s) {
    s = {
      id,
      canonicalPath: null,
      kind: isUntitled(id) ? 'untitled' : 'file',
      frontmatter: '',
      savedFrontmatter: '',
      baseline: null,
      content: null,
      mtime: null,
      dirty: false,
      dirtyRev: 0,
      closed: false,
      scheduler: createSaveScheduler(() => void save(id), IDLE_MS, MAX_WAIT_MS),
      saving: null,
      errorToasted: false,
      warnedExternalMtime: null,
      loadToken: 0,
      tagEditor: null,
    }
    sessions.set(id, s)
  }
  return s
}

/** The (single) editor instance, registered once by EditorPage. */
export function attachEditor(editor: Editor | null): void {
  activeEditor = editor
}

export function registerReloadApplier(
  fn: ((body: string, preserveHistory?: boolean) => void) | null,
): void {
  reloadApplier = fn
}

/** EditorPage calls this after a document's body has been applied to the
 *  editor — from that moment edits and snapshots belong to `id`. */
export function setDisplayedSession(id: string | null): void {
  displayedId = id
  publishMetadata()
}

/** Snapshot the displayed document into its session — call before the
 *  editor's content is replaced (tab switch), so saves and Save As never
 *  depend on the editor still showing this document. */
export function snapshotDisplayed(): void {
  if (!displayedId || !activeEditor) return
  const s = sessions.get(displayedId)
  if (!s || s.closed) return
  s.content = getMarkdown(activeEditor)
}

/** Edit notification from the editor's update event. */
export function noteEdited(): void {
  if (!displayedId) return
  const s = ensure(displayedId)
  if (s.closed) return
  s.dirty = true
  s.dirtyRev++
  setTabState({ id: s.id, dirty: true })
  if (s.kind === 'file' && s.baseline !== null) s.scheduler.edited()
}

/** Document body + frontmatter for showing `id` in the editor. Cached
 *  session state wins (it may hold unsaved edits — switching back to a
 *  tab must never clobber them with disk content); disk is read only on
 *  first activation. Returns null when a first read fails — the caller
 *  must treat the document as not editable-for-saving. */
export async function activateSession(
  id: string,
): Promise<{ body: string; frontmatter: string } | null> {
  const s = ensure(id)
  if (s.kind === 'untitled') return { body: s.content ?? '', frontmatter: '' }
  if (s.baseline !== null) {
    return { body: s.content ?? s.baseline, frontmatter: s.frontmatter }
  }
  return loadFile(id)
}

/** First-time (or explicit re-)load of a file session from disk. */
async function loadFile(id: string): Promise<{ body: string; frontmatter: string } | null> {
  const s = ensure(id)
  const token = ++s.loadToken
  const revisionBefore = s.dirtyRev
  try {
    const res = await window.api.invoke(window.api.channels.InvokeReadFile, { filePath: id })
    if (s.closed || token !== s.loadToken || revisionBefore !== s.dirtyRev) return null
    if (!res.success || !res.data) throw new Error(res.success ? 'empty response' : res.error)
    const { frontmatter, body } = splitFrontmatter(res.data.content)
    s.frontmatter = frontmatter
    s.savedFrontmatter = frontmatter
    s.canonicalPath = res.data.canonicalPath
    s.baseline = body
    s.content = body
    s.mtime = res.data.mtime
    s.dirty = false
    s.errorToasted = false
    setTabState({ id, dirty: false, saveStatus: 'saved', lastSavedAt: res.data.mtime })
    return { body, frontmatter }
  } catch (err) {
    if (s.closed || token !== s.loadToken) return null
    s.baseline = null
    setTabState({ id, saveStatus: 'error' })
    toast(i18n.t('session.couldNotRead', { title: tabTitle(id) }))
    console.error('[session] read failed:', err)
    return null
  }
}

/** Write a file session to disk if its content differs from the baseline.
 *  Serializes concurrent calls; late completions on closed sessions only
 *  skip state updates (the bytes are already on their way). */
function save(id: string): Promise<boolean> {
  const s = sessions.get(id)
  if (!s || s.kind !== 'file') return Promise.resolve(true)

  const run = async (): Promise<boolean> => {
    if (s.baseline === null) return false
    const body = id === displayedId && activeEditor ? getMarkdown(activeEditor) : s.content
    if (body === null) return true
    const rev = s.dirtyRev
    const frontmatter = s.frontmatter
    if (body === s.baseline && frontmatter === s.savedFrontmatter) {
      if (!s.closed && s.dirtyRev === rev) {
        s.dirty = false
        setTabState({ id, dirty: false, saveStatus: 'saved' })
      }
      return true
    }
    if (!s.closed) setTabState({ id, saveStatus: 'saving' })
    try {
      const res = await window.api.invoke(window.api.channels.InvokeSaveFile, {
        content: frontmatter + body,
        filePath: id,
      })
      if (!res.success || !res.data) throw new Error(res.success ? 'empty response' : res.error)
      s.baseline = body
      s.savedFrontmatter = frontmatter
      s.mtime = res.data.mtime
      s.errorToasted = false
      // Only sync `content` and clear dirty if no newer edit arrived while
      // this save was in flight — a newer snapshot must survive it.
      if (s.dirtyRev === rev) {
        s.content = body
        s.dirty = false
        if (!s.closed)
          setTabState({ id, dirty: false, saveStatus: 'saved', lastSavedAt: Date.now() })
      } else if (!s.closed) {
        setTabState({ id, saveStatus: 'saved', lastSavedAt: Date.now() })
      }
      return true
    } catch (err) {
      console.error('[session] write failed:', err)
      if (!s.closed) {
        setTabState({ id, saveStatus: 'error' })
        if (!s.errorToasted) {
          s.errorToasted = true
          toast(i18n.t('session.couldNotSaveFile', { title: tabTitle(id) }))
        }
      }
      return false
    }
  }

  const prev = s.saving ?? Promise.resolve(true)
  const p = prev.then(run, run)
  const wrapped = p.finally(() => {
    if (s.saving === wrapped) s.saving = null
  })
  s.saving = wrapped
  return p
}

/** Cancel pending timers and save now. */
export async function flush(id: string): Promise<boolean> {
  const tagEditor = sessions.get(id)?.tagEditor
  if (tagEditor && !(await tagEditor.settled())) return false
  return flushDocument(id)
}

function flushDocument(id: string): Promise<boolean> {
  const s = sessions.get(id)
  if (!s || s.kind !== 'file') return Promise.resolve(true)
  s.scheduler.cancel()
  return save(id)
}

/** Flush every file session; resolves with the ids that failed. */
export async function flushAll(): Promise<string[]> {
  const ids = [...sessions.values()].filter((s) => s.kind === 'file').map((s) => s.id)
  const results = await Promise.all(ids.map((id) => flush(id)))
  return ids.filter((_, i) => !results[i])
}

/** Close a session. Default: flush file sessions first (tab close keeps
 *  the "save on close" behavior) — if that save FAILS the session stays
 *  alive and false is returned, so callers can keep the tab open instead
 *  of dropping unsaved content. discard: skip the final save, drop the
 *  timers and mark the tab clean — used for delete-file and "Don't Save".
 *  Awaits any in-flight write so a caller deleting the file afterwards
 *  can't race it. */
export async function closeSession(id: string, opts?: { discard?: boolean }): Promise<boolean> {
  const s = sessions.get(id)
  if (!s) return true
  if (s.tagEditor && !(await s.tagEditor.settled()) && !opts?.discard) return false
  s.scheduler.cancel()
  if (!opts?.discard && s.kind === 'file' && s.dirty) {
    const ok = await save(id)
    if (!ok) return false
  }
  s.closed = true
  if (s.saving) await s.saving.catch(() => undefined)
  sessions.delete(id)
  if (id === displayedId) displayedId = null
  publishMetadata()
  if (opts?.discard) setTabState({ id, dirty: false, saveStatus: 'saved' })
  return true
}

/** Current body content — editor for the displayed session, snapshot
 *  otherwise. Used by Save As and the untitled dialogs. */
export function getContent(id: string): string {
  if (id === displayedId && activeEditor) return getMarkdown(activeEditor)
  return sessions.get(id)?.content ?? ''
}

/** Migrate an untitled session into a real-file session after Save As.
 *  The just-written content becomes the new baseline. */
export async function promoteUntitled(oldId: string, filePath: string): Promise<void> {
  const body = getContent(oldId)
  const old = sessions.get(oldId)
  if (old) {
    old.closed = true
    old.scheduler.cancel()
    sessions.delete(oldId)
  }
  const s = ensure(filePath)
  s.frontmatter = ''
  s.baseline = body
  s.content = body
  s.dirty = false
  appStore.set(promoteTabAtom, { oldId, filePath })
  if (displayedId === oldId) displayedId = filePath
  publishMetadata()
  try {
    const res = await window.api.invoke(window.api.channels.InvokeGetFileStats, { filePath })
    if (res.success && res.data) {
      s.mtime = res.data.mtime
      s.canonicalPath = res.data.canonicalPath
    }
  } catch {
    // mtime stays null; the next save fills it in.
  }
}

/** External-change check for the displayed file, called on watcher events.
 *  Newer file on disk + no local edits → reload silently; local edits
 *  pending → warn once per disk state, the next save wins (last writer).
 *  Everything is re-validated after each await — the user may have typed
 *  or switched tabs while we were reading. */
export async function reconcileActiveWithDisk(): Promise<void> {
  const id = displayedId
  if (!id || isUntitled(id)) return
  const s = sessions.get(id)
  if (!s || s.mtime === null) return

  let diskMtime: number
  try {
    const res = await window.api.invoke(window.api.channels.InvokeGetFileStats, { filePath: id })
    if (!res.success || !res.data) return
    diskMtime = res.data.mtime
  } catch {
    return
  }
  // Small slack: filesystems round mtime, and our own save already
  // recorded the post-write value.
  if (diskMtime <= (s.mtime ?? 0) + 2) return

  if (s.dirty || s.saving) {
    if (s.warnedExternalMtime !== diskMtime) {
      s.warnedExternalMtime = diskMtime
      toast(i18n.t('session.changedOnDisk', { title: tabTitle(id) }))
    }
    return
  }

  const revBefore = s.dirtyRev
  let content: string
  let mtime: number
  try {
    const res = await window.api.invoke(window.api.channels.InvokeReadFile, { filePath: id })
    if (!res.success || !res.data) return
    content = res.data.content
    mtime = res.data.mtime
  } catch {
    return
  }
  // Re-validate: still the displayed doc, still clean, no save started.
  if (s.closed || displayedId !== id || s.dirty || s.saving || s.dirtyRev !== revBefore) return

  const { frontmatter, body } = splitFrontmatter(content)
  s.frontmatter = frontmatter
  s.savedFrontmatter = frontmatter
  publishMetadata()
  s.baseline = body
  s.content = body
  s.mtime = mtime
  setTabState({ id, dirty: false, saveStatus: 'saved', lastSavedAt: mtime })
  reloadApplier?.(body)
}

/** Rebuild a file session from disk (e.g. after a failed delete left the
 *  tab open but its session discarded). */
export function reviveFromDisk(id: string): Promise<{ body: string; frontmatter: string } | null> {
  return loadFile(id)
}

/** Frontmatter of a session (ClipBanner and save need it). */
export function getFrontmatter(id: string): string {
  return sessions.get(id)?.frontmatter ?? ''
}

const preparedFiles = new Map<string, boolean>()

export function isDocumentPrepared(id: string): boolean {
  for (const path of preparedFiles.keys()) {
    if (id === path || id.startsWith(path + '/') || id.startsWith(path + '\\')) return true
  }
  return false
}

export function releasePrepared(id: string): void {
  const editable = preparedFiles.get(id)
  preparedFiles.delete(id)
  if (editable === undefined || !displayedId || isDocumentPrepared(displayedId)) return
  if (id === displayedId) activeEditor?.setEditable(editable, false)
  else if (displayedId.startsWith(id + '/') || displayedId.startsWith(id + '\\')) {
    // This tab opened after its parent directory was prepared.
    activeEditor?.setEditable(true, false)
  }
}

export async function prepareFileOperation(id: string, signal?: AbortSignal): Promise<void> {
  const tagEditor = sessions.get(id)?.tagEditor
  if (tagEditor && !(await tagEditor.settled())) throw new Error('Could not save the open document')
  if (isDocumentPrepared(id)) throw new Error('A file operation is already pending')
  preparedFiles.set(id, id === displayedId ? (activeEditor?.isEditable ?? false) : true)
  if (id === displayedId) activeEditor?.setEditable(false, false)
  try {
    if (!(await flush(id))) throw new Error('Could not save the open document')
    signal?.throwIfAborted()
  } catch (error) {
    releasePrepared(id)
    throw error
  }
}

/** Agent edits enter the same owner as typing and auto-save. The last check
 * and editor transaction are synchronous so a keystroke cannot slip between. */
export async function handleAgentDocument(
  request: AgentDocumentRequest,
  signal?: AbortSignal,
): Promise<AgentDocumentReply> {
  return handleSessionDocument(request, 1024 * 1024, signal)
}

async function handleSessionDocument(
  request: AgentDocumentRequest,
  maxContentLength: number,
  signal?: AbortSignal,
): Promise<AgentDocumentReply> {
  signal?.throwIfAborted()
  if (request.action === 'cancel') return { id: request.id, handled: false }
  for (const session of sessions.values()) {
    if (session.kind !== 'file' || session.canonicalPath !== null || session.baseline === null)
      continue
    const result = await window.api.invoke(window.api.channels.InvokeGetFileStats, {
      filePath: session.id,
    })
    signal?.throwIfAborted()
    if (!result.success || !result.data) throw new Error('Could not resolve the open document path')
    session.canonicalPath = result.data.canonicalPath
  }
  const owners = [...sessions.values()].filter(
    (session) => session.id === request.path || session.canonicalPath === request.path,
  )
  if (owners.length > 1)
    throw new Error('This file is open through multiple paths. Close the duplicate tabs first.')
  const id = owners[0]?.id ?? request.path
  let s = sessions.get(id)
  if (request.action === 'abort-file-operation') {
    releasePrepared(id)
    return { id: request.id, handled: true }
  }
  if (request.action === 'finish-file-operation') {
    releasePrepared(id)
    await closeSession(id, { discard: true })
    appStore.set(closeTabAtom, id)
    return { id: request.id, handled: true }
  }
  if (request.action === 'prepare-file-operation') {
    await prepareFileOperation(id, signal)
    return { id: request.id, handled: true }
  }
  if (isDocumentPrepared(id)) throw new Error('A file operation is pending')
  if (!s && request.action === 'read') return { id: request.id, handled: false }
  if (!s) {
    if (!(await activateSession(id))) throw new Error('Could not load the document')
    s = sessions.get(id)!
  }
  const raw = () => s!.frontmatter + getContent(id)
  if (!s.dirty && !s.saving) {
    const revisionBefore = s.dirtyRev
    const disk = await window.api.invoke(window.api.channels.InvokeReadFile, { filePath: id })
    signal?.throwIfAborted()
    if (!disk.success || !disk.data) throw new Error('Could not read the document')
    if (s.closed || revisionBefore !== s.dirtyRev || s.saving)
      throw new Error('Document changed; read it again')
    if (disk.data.content !== s.savedFrontmatter + s.baseline) {
      const next = splitFrontmatter(disk.data.content)
      s.frontmatter = next.frontmatter
      s.savedFrontmatter = next.frontmatter
      publishMetadata()
      s.baseline = next.body
      s.content = next.body
      s.mtime = disk.data.mtime
      if (id === displayedId) reloadApplier?.(next.body)
    }
  }
  const content = raw()
  if (content.length > maxContentLength) throw new Error('Document exceeds the 1 MB limit')
  const revision = await agentRevision(content)
  signal?.throwIfAborted()
  if (s.closed || raw() !== content || isDocumentPrepared(id))
    throw new Error('Document changed; read it again')
  if (request.action === 'read')
    return { id: request.id, handled: true, snapshot: { content, revision } }
  if (request.action !== 'edit' && request.action !== 'edit-tags')
    throw new Error('Unsupported document operation')
  const disk = await window.api.invoke(window.api.channels.InvokeReadFile, { filePath: id })
  signal?.throwIfAborted()
  if (!disk.success || !disk.data) throw new Error('Could not read the document')
  if (
    s.closed ||
    raw() !== content ||
    isDocumentPrepared(id) ||
    request.expectedRevision !== revision ||
    disk.data.content !== s.savedFrontmatter + s.baseline
  )
    throw new Error('Document changed; read it again before editing')
  const next = splitFrontmatter(request.content)
  if (request.action === 'edit-tags') {
    assertTagOnlyChange(content, request.content)
    // Keep the editor's existing body boundary: adding metadata must not absorb leading blank lines.
    const body = getContent(id)
    if (!request.content.endsWith(body))
      throw new Error('Tag changes must preserve the editor body')
    next.body = body
    next.frontmatter = request.content.slice(0, request.content.length - body.length)
  } else if (s.frontmatter !== next.frontmatter)
    throw new Error('Preserve document metadata when editing')
  const previousFrontmatter = s.frontmatter
  if (id === displayedId && request.action !== 'edit-tags') {
    if (!activeEditor || !reloadApplier) throw new Error('Editor is not ready')
    reloadApplier(next.body, true)
  }
  s.frontmatter = next.frontmatter
  publishMetadata()
  s.content = next.body
  s.dirty = true
  s.dirtyRev++
  setTabState({ id, dirty: true })
  if (!(await flushDocument(id))) {
    // Failed metadata must not become an unjournaled change on a later autosave.
    if (request.action === 'edit-tags' && s.frontmatter === next.frontmatter) {
      s.frontmatter = previousFrontmatter
      publishMetadata()
      s.content = getContent(id)
      s.dirty = s.frontmatter !== s.savedFrontmatter || s.content !== s.baseline
      s.dirtyRev++
      setTabState({ id, dirty: s.dirty })
    }
    throw new Error('Could not save the edited document')
  }
  const saved = raw()
  return {
    id: request.id,
    handled: true,
    snapshot: { content: saved, revision: await agentRevision(saved) },
  }
}

/** Manual metadata editing shares the same revision checks and save owner as Agent edits. */
export async function updateSessionTags(
  id: string,
  expectedFrontmatter: string,
  tags: string[],
): Promise<string> {
  const reply = await handleSessionDocument(
    { id: crypto.randomUUID(), action: 'read', path: id },
    Infinity,
  )
  if (!reply.snapshot || getFrontmatter(id) !== expectedFrontmatter)
    throw new Error('DOCUMENT_TAGS_CONFLICT')
  const content = updateDocumentTags(reply.snapshot.content, tags)
  const bodyLength = reply.snapshot.content.length - expectedFrontmatter.length
  const nextFrontmatter = content.slice(0, content.length - bodyLength)
  await handleSessionDocument(
    {
      id: crypto.randomUUID(),
      action: 'edit-tags',
      path: id,
      expectedRevision: reply.snapshot.revision,
      content,
    },
    Infinity,
  )
  return nextFrontmatter
}

/** Accepted inline edits must outlive the UI and finish before tab close or app exit. */
export function getSessionTagEditor(id: string, initial: { frontmatter: string; tags: string[] }) {
  const session = sessions.get(id)!
  session.tagEditor ??= createDocumentTagEditor(initial, (expected, tags) =>
    updateSessionTags(id, expected, tags),
  )
  return session.tagEditor
}
