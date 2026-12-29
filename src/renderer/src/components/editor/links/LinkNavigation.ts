import { Extension, getMarkAttributes, getMarkRange, isMacOS } from '@tiptap/core'
import { Plugin, type EditorState } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { openDocumentLink } from '../../../lib/documentLinks'
import i18n from '../../../i18n'

const HINT_DELAY_MS = 400

function navigationModifier(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
): boolean {
  if (event.altKey || event.shiftKey) return false
  return isMacOS() ? event.metaKey && !event.ctrlKey : event.ctrlKey
}

export function selectedLinkHref(state: EditorState): string | null {
  const href = getMarkAttributes(state, 'link').href as string | undefined
  if (!href) return null
  const range = getMarkRange(state.selection.$from, state.schema.marks.link, { href })
  if (!range || state.selection.to > range.to) return null
  return href
}

export function handleDocumentLinkClick(
  view: Pick<EditorView, 'dom' | 'editable'>,
  event: MouseEvent,
): boolean {
  if (event.button !== 0 || event.shiftKey || event.altKey) return false
  const mac = isMacOS()
  if (mac && event.ctrlKey) return false
  if (view.editable && !navigationModifier(event)) return false
  const target = event.target as Element | null
  const link = target?.closest?.('a[href]')
  if (!link || !view.dom.contains(link) || link.classList.contains('wikilink')) return false
  event.preventDefault()
  void openDocumentLink(link.getAttribute('href') ?? '', view.dom)
  return true
}

/** The link a plain click would not open: an external link in an editable note. */
function hintableLink(view: EditorView, target: EventTarget | null): Element | null {
  if (!view.editable) return null
  const link = (target as Element | null)?.closest?.('a[href]')
  if (!link || !view.dom.contains(link) || link.classList.contains('wikilink')) return null
  return link
}

/**
 * While editing, a click on a link only places the caret, and nothing on
 * screen says the modifier opens it. Resting the mouse on a link shows that
 * shortcut. Read-only notes open on a plain click, so they get no hint.
 */
function linkOpenHint(view: EditorView) {
  const { dom } = view
  const document = dom.ownerDocument
  const window = document.defaultView!
  let tip: HTMLElement | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  // Kept after the hint is dismissed so it does not come back until the
  // mouse has left this link.
  let hovered: Element | null = null
  let lastY = 0

  const hide = () => {
    if (timer) clearTimeout(timer)
    timer = null
    tip?.remove()
    tip = null
  }
  const show = (link: Element) => {
    timer = null
    if (!link.isConnected || !view.editable) return
    // A wrapped link has one box per line; sit under the line being pointed at.
    const line =
      Array.from(link.getClientRects()).find((r) => lastY >= r.top && lastY <= r.bottom) ??
      link.getBoundingClientRect()
    tip = document.createElement('div')
    tip.className = 'link-open-hint'
    tip.textContent = i18n.t('links.modifierClickToOpen', { modifier: isMacOS() ? '⌘' : 'Ctrl' })
    document.body.appendChild(tip)
    const pad = 10
    const left = Math.min(line.left, window.innerWidth - tip.offsetWidth - pad)
    const below = line.bottom + 6
    const fits = below + tip.offsetHeight <= window.innerHeight - pad
    tip.style.left = `${Math.round(Math.max(pad, left))}px`
    tip.style.top = `${Math.round(fits ? below : Math.max(pad, line.top - 6 - tip.offsetHeight))}px`
  }
  const move = (event: MouseEvent) => {
    if (hovered) lastY = event.clientY
  }
  const over = (event: MouseEvent) => {
    const link = hintableLink(view, event.target)
    if (!link || link === hovered) return
    hide()
    hovered = link
    lastY = event.clientY
    // With the modifier down the pointer and underline already say it.
    if (navigationModifier(event)) return
    timer = setTimeout(() => show(link), HINT_DELAY_MS)
  }
  const out = (event: MouseEvent) => {
    if (!hovered || hovered.contains(event.relatedTarget as Node | null)) return
    hovered = null
    hide()
  }

  dom.addEventListener('mouseover', over)
  dom.addEventListener('mousemove', move)
  dom.addEventListener('mouseout', out)
  dom.addEventListener('mousedown', hide)
  document.addEventListener('keydown', hide)
  window.addEventListener('scroll', hide, true)
  window.addEventListener('blur', hide)
  return () => {
    dom.removeEventListener('mouseover', over)
    dom.removeEventListener('mousemove', move)
    dom.removeEventListener('mouseout', out)
    dom.removeEventListener('mousedown', hide)
    document.removeEventListener('keydown', hide)
    window.removeEventListener('scroll', hide, true)
    window.removeEventListener('blur', hide)
    hide()
  }
}

export const LinkNavigation = Extension.create({
  name: 'linkNavigation',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        view: (view) => {
          const { dom } = view
          const document = dom.ownerDocument
          const window = document.defaultView!
          const update = (event: KeyboardEvent | MouseEvent) => {
            dom.classList.toggle('melo-link-navigation', navigationModifier(event))
          }
          const reset = () => dom.classList.remove('melo-link-navigation')
          document.addEventListener('keydown', update)
          document.addEventListener('keyup', update)
          dom.addEventListener('mousemove', update)
          window.addEventListener('blur', reset)
          const removeHint = linkOpenHint(view)
          return {
            destroy: () => {
              document.removeEventListener('keydown', update)
              document.removeEventListener('keyup', update)
              dom.removeEventListener('mousemove', update)
              window.removeEventListener('blur', reset)
              reset()
              removeHint()
            },
          }
        },
        // ProseMirror handleClick runs on mouseup. Cancel the actual click
        // default so a read-only anchor cannot also navigate on its own.
        props: { handleDOMEvents: { click: handleDocumentLinkClick } },
      }),
    ]
  },
})
