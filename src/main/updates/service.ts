import { app, BrowserWindow } from 'electron'
import electronUpdater from 'electron-updater'
import { handle, emit } from '../ipc'
import { isTrustedSender } from '../security'
import { UpdateController, updateDisabledReason } from './controller'

/** First check waits so startup (vault unlock, shells) is not slowed down. */
const FIRST_CHECK_DELAY_MS = 15_000
/** Long-running sessions keep checking a few times a day. */
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

let controller: UpdateController | null = null

function updates(): UpdateController {
  if (!controller) {
    controller = new UpdateController({
      currentVersion: app.getVersion(),
      disabledReason: updateDisabledReason({
        isPackaged: app.isPackaged,
        testMode: process.env['MYTERMINAL_TEST'] === '1',
        platform: process.platform,
        vars: process.env
      }),
      // The feed (GitHub Releases of myboxapp/myterminal) comes from app-update.yml,
      // which electron-builder writes from the `publish` block in electron-builder.yml.
      // The repository is public, so no token is needed.
      createUpdater: () => {
        const { autoUpdater } = electronUpdater
        autoUpdater.logger = {
          info: (m: unknown) => console.log('[updates]', m),
          warn: (m: unknown) => console.warn('[updates]', m),
          error: (m: unknown) => console.error('[updates]', m),
          debug: () => {}
        }
        return autoUpdater
      },
      onChange: (status) => {
        for (const win of BrowserWindow.getAllWindows()) {
          emit(win.webContents, 'update:changed', status)
        }
      }
    })
  }
  return controller
}

export function registerUpdateHandlers(): void {
  handle('update:status', () => updates().status(), isTrustedSender)
  handle('update:check', () => updates().check(), isTrustedSender)
  handle('update:install', () => ({ installing: updates().install() }), isTrustedSender)
}

/** Checks shortly after startup and then every few hours. No-op when updates are off. */
export function startUpdateChecks(): void {
  const c = updates()
  if (!c.enabled) return
  const run = (): void => void c.check()
  setTimeout(run, FIRST_CHECK_DELAY_MS).unref?.()
  setInterval(run, CHECK_INTERVAL_MS).unref?.()
}
