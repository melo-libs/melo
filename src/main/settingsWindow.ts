import { join } from 'path'
import { BrowserWindow, shell } from 'electron'
import { is } from '@electron-toolkit/utils'
import { nativeTheme } from 'electron'
import { getSettings } from './settings'
import { IpcChannels } from '../shared/types/ipc'
import type { SettingsTarget } from '../shared/types/settings'

let settingsWindow: BrowserWindow | null = null
let target: SettingsTarget | undefined

export const getSettingsWindow = () =>
  settingsWindow && !settingsWindow.isDestroyed() ? settingsWindow : null
let rendererReady = false
export function takeSettingsTarget(sender: Electron.WebContents): SettingsTarget | undefined {
  if (getSettingsWindow()?.webContents !== sender) return
  rendererReady = true
  const requested = target
  target = undefined
  return requested
}

export const openSettingsWindow = (destination?: SettingsTarget): void => {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (destination) {
      if (rendererReady)
        settingsWindow.webContents.send(IpcChannels.OnSettingsNavigate, destination)
      else target = destination
    }
    if (settingsWindow.isMinimized()) settingsWindow.restore()
    settingsWindow.focus()
    return
  }
  target = destination
  rendererReady = false
  settingsWindow = new BrowserWindow({
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 14, y: 17 },
    width: 920,
    height: 640,
    minWidth: 760,
    minHeight: 520,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: (() => {
      const theme = getSettings().theme
      const dark = theme === 'dark' || (theme === 'system' && nativeTheme.shouldUseDarkColors)
      return dark ? '#191a1c' : '#fbfbfa'
    })(),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  settingsWindow.webContents.setWindowOpenHandler(({ url }) => {
    setImmediate(() => shell.openExternal(url))
    return { action: 'deny' }
  })
  settingsWindow.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) rendererReady = false
  })
  settingsWindow.once('ready-to-show', () => settingsWindow?.show())
  settingsWindow.on('closed', () => {
    settingsWindow = null
    target = undefined
  })
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    settingsWindow.loadURL(process.env['ELECTRON_RENDERER_URL'] + '#settings')
  } else {
    settingsWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'settings' })
  }
}
