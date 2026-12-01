import { describe, expect, it } from 'vitest'
import { defaultWindowBounds, restoreWindowState } from './windowBounds'

const laptop = { x: 0, y: 25, width: 1440, height: 875 }
const desktop = { x: 0, y: 25, width: 1920, height: 1055 }
const external = { x: 1440, y: 0, width: 2560, height: 1440 }
const largeDesktop = { x: 0, y: 25, width: 2560, height: 1415 }

describe('defaultWindowBounds', () => {
  it('opens 1280 wide and nearly as tall as the screen, centered', () => {
    expect(defaultWindowBounds(desktop)).toEqual({ x: 320, y: 65, width: 1280, height: 975 })
  })

  it('caps the height on tall screens', () => {
    expect(defaultWindowBounds(largeDesktop)).toEqual({
      x: 640,
      y: 183,
      width: 1280,
      height: 1100,
    })
  })

  it('scales down on a 13-inch laptop so the window clears the menu bar and Dock', () => {
    expect(defaultWindowBounds(laptop)).toEqual({ x: 108, y: 65, width: 1224, height: 795 })
  })

  it('never goes below the window minimum unless the screen itself is smaller', () => {
    expect(defaultWindowBounds({ x: 0, y: 0, width: 900, height: 620 })).toMatchObject({
      width: 800,
      height: 600,
    })
    expect(defaultWindowBounds({ x: 0, y: 0, width: 760, height: 560 })).toMatchObject({
      width: 760,
      height: 560,
    })
  })
})

describe('restoreWindowState', () => {
  it('falls back to the first-launch size without saved state', () => {
    expect(restoreWindowState(undefined, [laptop], laptop)).toEqual({
      bounds: defaultWindowBounds(laptop),
      maximized: false,
      fullScreen: false,
    })
    expect(restoreWindowState({ bounds: { x: 0, y: 0, width: 'wide' } }, [laptop], laptop)).toEqual(
      restoreWindowState(null, [laptop], laptop),
    )
  })

  it('reopens where the window was, including on a secondary screen', () => {
    const saved = {
      bounds: { x: 1700, y: 120, width: 1500, height: 1000 },
      maximized: true,
      fullScreen: false,
    }
    expect(restoreWindowState(saved, [laptop, external], laptop)).toEqual(saved)
  })

  it('centers the saved size on the primary screen when its screen is gone', () => {
    const saved = { bounds: { x: 1700, y: 120, width: 1200, height: 800 }, maximized: false }
    expect(restoreWindowState(saved, [laptop], laptop)).toEqual({
      bounds: { x: 120, y: 63, width: 1200, height: 800 },
      maximized: false,
      fullScreen: false,
    })
  })

  it('shrinks and pulls a window back onto a screen that got smaller', () => {
    const saved = { bounds: { x: 300, y: 100, width: 1800, height: 1000 } }
    expect(restoreWindowState(saved, [laptop], laptop).bounds).toEqual({
      x: 0,
      y: 25,
      width: 1440,
      height: 875,
    })
  })

  it('treats a window whose title bar is off screen as lost', () => {
    const aboveScreen = { bounds: { x: 100, y: -400, width: 1000, height: 700 } }
    const offRightEdge = { bounds: { x: 1400, y: 100, width: 1000, height: 700 } }
    for (const saved of [aboveScreen, offRightEdge]) {
      expect(restoreWindowState(saved, [laptop], laptop).bounds).toEqual({
        x: 220,
        y: 113,
        width: 1000,
        height: 700,
      })
    }
  })
})
