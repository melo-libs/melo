import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { getSettingsWindow, openSettingsWindow, takeSettingsTarget } from './settingsWindow'

vi.mock('electron', () => ({
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
    })
    isDestroyed = () => false
    isMinimized = () => false
    focus = vi.fn()
    loadFile = vi.fn()
  },
  nativeTheme: { shouldUseDarkColors: false },
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('./settings', () => ({ getSettings: () => ({ theme: 'light' }) }))

it('delivers each settings destination once and only to the settings window', () => {
  const first = { section: 'ai', provider: 'claude' } as const
  const next = { section: 'ai', provider: 'codex' } as const
  openSettingsWindow(first)
  const contents = getSettingsWindow()!.webContents
  expect(takeSettingsTarget({} as Electron.WebContents)).toBeUndefined()
  expect(takeSettingsTarget(contents)).toEqual(first)
  openSettingsWindow(next)
  expect(contents.send).toHaveBeenCalledWith('on-settings-navigate', next)
  contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  expect(takeSettingsTarget(contents)).toBeUndefined()
})
