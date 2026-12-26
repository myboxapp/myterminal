import { app, BrowserWindow, dialog, Menu } from 'electron'
import { registerIpcHandlers } from './handlers'
import { ptyManager } from './pty'
import { changed, closeLibrary, registerLibraryHandlers } from './library/service'
import { hardenSession, hardenWebContents } from './security'
import { registerRemoteHandlers } from './ssh/remote-service'
import { registerSshHandlers, sshManager } from './ssh/service'
import { registerSecurityHandlers, startVault } from './vault/service'
import { registerUpdateHandlers, startUpdateChecks } from './updates/service'
import { createMainWindow } from './windows'
import { migrateLegacyUserData } from './migrate/legacy-data'
import { registerAiHandlers, startAi, stopAi } from './ai/service'
import { registerLoggingHandlers, sessionLogs } from './logging/service'

// Tests run against a throwaway profile so they never touch a real library.
if (process.env['SHELLTRON_TEST'] === '1' && process.env['SHELLTRON_USER_DATA']) {
  app.setPath('userData', process.env['SHELLTRON_USER_DATA'])
} else {
  // The app was called ShellCraft, and MyTerminal before that; bring its library and settings along.
  try {
    migrateLegacyUserData(app.getPath('appData'), app.getPath('userData'))
  } catch (error) {
    console.error('Could not move data from the earlier app name to Shelltron:', error)
  }
}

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

  void app.whenReady().then(async () => {
    app.setAppUserModelId('io.github.myboxapp.shelltron')
    // No application menu: its default accelerators (Ctrl+R reload, Ctrl+W close,
    // Ctrl+Shift+I devtools...) would steal keys that belong to the shell.
    Menu.setApplicationMenu(null)
    hardenSession()
    registerIpcHandlers()
    registerLibraryHandlers()
    registerSshHandlers()
    registerRemoteHandlers()
    registerUpdateHandlers()
    registerAiHandlers()
    registerLoggingHandlers((id, owner) => ptyManager.owns(id, owner) || sshManager.owns(id, owner))
    try {
      await startVault()
    } catch (error) {
      dialog.showErrorBox(
        'Shelltron cannot open its library',
        error instanceof Error ? error.message : String(error)
      )
      app.exit(1)
      return
    }
    // Windows reload the library after unlock, and hide it on lock.
    registerSecurityHandlers(changed)
    createMainWindow()
    startUpdateChecks()
    void startAi()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
    })
  })

  app.on('will-quit', () => {
    ptyManager.killAll()
    sshManager.killAll()
    sessionLogs.stopAll()
    stopAi()
    closeLibrary()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
