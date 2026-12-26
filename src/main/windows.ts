import { join } from 'node:path'
import { BrowserWindow, app } from 'electron'
import { ptyManager } from './pty'
import { sshManager } from './ssh/service'
import { sessionLogs } from './logging/service'
import { hardenWebContents } from './security'
import iconIco from '../../build/icon.ico?asset'
import iconPng from '../../build/icon.png?asset'

const windows = new Set<BrowserWindow>()

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: 'ShellCraft',
    // The installed exe carries the icon too, but `npm run dev` runs electron.exe,
    // and Linux windows have no exe icon: set it on the window as well.
    icon: process.platform === 'win32' ? iconIco : iconPng,
    backgroundColor: '#1b1d23',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })

  hardenWebContents(win.webContents)
  if (!app.isPackaged) {
    // Development only: F12 toggles DevTools (there is no menu to open them).
    win.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools()
    })
  }
  windows.add(win)
  const contentsId = win.webContents.id
  // Shells die with their window; a reload also starts from a clean slate.
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      ptyManager.killOwner(contentsId)
      sshManager.killOwner(contentsId)
      sessionLogs.stopOwner(contentsId)
    }
  })
  win.on('closed', () => {
    windows.delete(win)
    ptyManager.killOwner(contentsId)
    sshManager.killOwner(contentsId)
    sessionLogs.stopOwner(contentsId)
  })
  win.once('ready-to-show', () => win.show())

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl && !app.isPackaged) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }

  return win
}

export function openWindowCount(): number {
  return windows.size
}
