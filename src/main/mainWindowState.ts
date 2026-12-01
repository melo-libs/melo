import { screen, type BrowserWindow } from 'electron'
import { preferences } from './preferences'
import { restoreWindowState, type MainWindowState } from './windowBounds'

const MAIN_WINDOW_STATE_KEY = 'mainWindowState'
// Moving or resizing emits a stream of events; write the file once it settles.
const SAVE_DELAY_MS = 500

/** The bounds and flags the main window should open with on this launch. */
export function loadMainWindowState(): MainWindowState {
  return restoreWindowState(
    preferences.get<unknown>(MAIN_WINDOW_STATE_KEY),
    screen.getAllDisplays().map((display) => display.workArea),
    screen.getPrimaryDisplay().workArea,
  )
}

/** Persist the window's size, position and maximized/full-screen state as the user changes them. */
export function trackMainWindowState(window: BrowserWindow, initial: MainWindowState): void {
  // Maximized and full-screen bounds are not a size to come back to: keep the
  // last normal bounds so leaving those modes next launch restores them.
  let bounds = initial.bounds
  let timer: ReturnType<typeof setTimeout> | undefined
  const save = () => {
    clearTimeout(timer)
    if (window.isDestroyed()) return
    const maximized = window.isMaximized()
    const fullScreen = window.isFullScreen()
    if (!maximized && !fullScreen && !window.isMinimized()) bounds = window.getBounds()
    preferences.set<MainWindowState>(MAIN_WINDOW_STATE_KEY, { bounds, maximized, fullScreen })
  }
  const scheduleSave = () => {
    clearTimeout(timer)
    timer = setTimeout(save, SAVE_DELAY_MS)
  }
  window.on('resize', scheduleSave)
  window.on('move', scheduleSave)
  window.on('maximize', save)
  window.on('unmaximize', save)
  window.on('enter-full-screen', save)
  window.on('leave-full-screen', save)
  window.on('close', save)
}

/** Re-enter the saved maximized or full-screen mode once the window is visible. */
export function applyMainWindowMode(window: BrowserWindow, state: MainWindowState): void {
  if (state.fullScreen) window.setFullScreen(true)
  else if (state.maximized) window.maximize()
}
