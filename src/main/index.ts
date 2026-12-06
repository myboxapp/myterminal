import { app, BrowserWindow, Menu } from 'electron'
import { registerIpcHandlers } from './handlers'
import { ptyManager } from './pty'
import { hardenSession, hardenWebContents } from './security'
import { createMainWindow } from './windows'

// One instance; a second launch focuses the existing window.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows()
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents))

  void app.whenReady().then(() => {
    app.setAppUserModelId('io.github.myboxapp.myterminal')
    // No application menu: its default accelerators (Ctrl+R reload, Ctrl+W close,
    // Ctrl+Shift+I devtools...) would steal keys that belong to the shell.
    Menu.setApplicationMenu(null)
    hardenSession()
    registerIpcHandlers()
    createMainWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  })

  app.on('will-quit', () => ptyManager.killAll())

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
