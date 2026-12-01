import type { Rectangle } from 'electron'

/* Main-window geometry. Pure functions only, so the restore rules can be
   tested without a display. */

export const MAIN_WINDOW_MIN_WIDTH = 800
export const MAIN_WINDOW_MIN_HEIGHT = 600
const DEFAULT_WIDTH = 1280
// Width is capped for comfortable line length; height has no such limit, so a
// taller window just shows more of the document. The cap only keeps very tall
// screens from producing a narrow strip.
const MAX_DEFAULT_HEIGHT = 1100
// Share of the work area a first-launch window may take horizontally.
const DEFAULT_WIDTH_RATIO = 0.85
// Total room left above and below a first-launch window.
const VERTICAL_MARGIN = 80
// A restored window must keep this much of its top edge on a screen so the
// title bar can still be grabbed.
const VISIBLE_TITLE_WIDTH = 120
const VISIBLE_TITLE_HEIGHT = 32

export interface MainWindowState {
  bounds: Rectangle
  maximized: boolean
  fullScreen: boolean
}

const centerIn = (area: Rectangle, width: number, height: number): Rectangle => ({
  x: area.x + Math.round((area.width - width) / 2),
  y: area.y + Math.round((area.height - height) / 2),
  width,
  height,
})

// Fit a size to an area, never below the window minimum unless the area itself is smaller.
const fitSize = (area: Rectangle, width: number, height: number) => ({
  width: Math.min(Math.max(width, MAIN_WINDOW_MIN_WIDTH), area.width),
  height: Math.min(Math.max(height, MAIN_WINDOW_MIN_HEIGHT), area.height),
})

/** First-launch bounds: 1280 wide where it fits, and as tall as the screen allows up to 1100. */
export function defaultWindowBounds(workArea: Rectangle): Rectangle {
  const size = fitSize(
    workArea,
    Math.min(DEFAULT_WIDTH, Math.floor(workArea.width * DEFAULT_WIDTH_RATIO)),
    Math.min(MAX_DEFAULT_HEIGHT, workArea.height - VERTICAL_MARGIN),
  )
  return centerIn(workArea, size.width, size.height)
}

const isFiniteRect = (value: unknown): value is Rectangle => {
  if (!value || typeof value !== 'object') return false
  const rect = value as Record<string, unknown>
  return (
    ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(rect[key])) &&
    (rect.width as number) > 0 &&
    (rect.height as number) > 0
  )
}

const titleBarVisibleIn = (bounds: Rectangle, area: Rectangle): boolean => {
  const overlap =
    Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x)
  return (
    overlap >= Math.min(VISIBLE_TITLE_WIDTH, bounds.width) &&
    bounds.y >= area.y &&
    bounds.y <= area.y + area.height - VISIBLE_TITLE_HEIGHT
  )
}

/**
 * Resolve the window state to open with. A saved window returns where it was
 * as long as its title bar is still on one of the current screens; otherwise
 * (screen unplugged, resolution changed) it keeps its size, centered on the
 * primary screen. Missing or malformed state falls back to the first-launch size.
 */
export function restoreWindowState(
  saved: unknown,
  workAreas: Rectangle[],
  primary: Rectangle,
): MainWindowState {
  const state = saved as Partial<MainWindowState> | null | undefined
  if (!state || !isFiniteRect(state.bounds)) {
    return { bounds: defaultWindowBounds(primary), maximized: false, fullScreen: false }
  }
  const flags = { maximized: state.maximized === true, fullScreen: state.fullScreen === true }
  const bounds = state.bounds
  const home = workAreas.find((area) => titleBarVisibleIn(bounds, area))
  if (!home) {
    const size = fitSize(primary, bounds.width, bounds.height)
    return { bounds: centerIn(primary, size.width, size.height), ...flags }
  }
  const size = fitSize(home, bounds.width, bounds.height)
  // Keep the window inside the screen it was on after shrinking it to fit.
  const x = Math.min(Math.max(bounds.x, home.x), home.x + home.width - size.width)
  const y = Math.min(Math.max(bounds.y, home.y), home.y + home.height - size.height)
  return { bounds: { x, y, ...size }, ...flags }
}
