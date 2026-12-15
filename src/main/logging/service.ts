import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { app, BrowserWindow, dialog, shell, webContents } from 'electron'
import {
  defaultLogSettings,
  logSettingsSchema,
  type LogSettings,
  type LogState
} from '@shared/logging'
import { UserFacingError } from '../errors'
import { emit, handle } from '../ipc'
import { isTrustedSender } from '../security'
import { SessionLogger } from './session-log'

/**
 * Logging settings live in a small JSON file next to the library rather than
 * in it: they hold no secrets, and logging must work while the library is locked.
 */
const settingsFile = (): string => join(app.getPath('userData'), 'logging.json')

let cached: LogSettings | null = null

export function logSettings(): LogSettings {
  if (cached) return cached
  try {
    const parsed = logSettingsSchema.safeParse(JSON.parse(readFileSync(settingsFile(), 'utf8')))
    cached = parsed.success ? parsed.data : defaultLogSettings()
  } catch {
    cached = defaultLogSettings()
  }
  return cached
}

function saveSettings(next: LogSettings): void {
  cached = next
  writeFileSync(settingsFile(), JSON.stringify(next, null, 2))
}

export function defaultLogDirectory(): string {
  return join(app.getPath('documents'), 'ShellCraft', 'logs')
}

export function resolvedLogDirectory(settings = logSettings()): string {
  return settings.directory || defaultLogDirectory()
}

export const sessionLogs = new SessionLogger((ownerId, sessionId, path) => {
  const contents = webContents.fromId(ownerId)
  if (contents && !contents.isDestroyed()) emit(contents, 'log:changed', { sessionId, path })
})

function startLog(sessionId: string, ownerId: number, title: string): string {
  const settings = logSettings()
  try {
    return sessionLogs.start({
      sessionId,
      ownerId,
      title,
      directory: resolvedLogDirectory(settings),
      format: settings.format,
      timestamps: settings.timestamps
    })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    throw new UserFacingError(
      `Cannot write a log in ${resolvedLogDirectory(settings)}${code ? ` (${code})` : ''}. ` +
        'Choose another folder in Settings > Session logs.'
    )
  }
}

/** Called right after a terminal is created, before its first output. */
export function autoStartLog(sessionId: string, ownerId: number, title: string): void {
  if (!logSettings().autoStart) return
  try {
    startLog(sessionId, ownerId, title)
  } catch (error) {
    // A bad folder must not stop the terminal from opening.
    console.error('[log] auto-start failed', error)
  }
}

function state(ownerId: number): LogState {
  const settings = logSettings()
  return {
    settings,
    resolvedDirectory: resolvedLogDirectory(settings),
    active: sessionLogs.list(ownerId)
  }
}

/** `ownsSession` says whether a window owns a terminal (local or SSH). */
export function registerLoggingHandlers(
  ownsSession: (sessionId: string, ownerId: number) => boolean
): void {
  handle('log:state', (_req, event) => state(event.sender.id), isTrustedSender)

  handle(
    'log:updateSettings',
    (patch, event) => {
      const next = logSettingsSchema.parse({ ...logSettings(), ...patch })
      if (next.directory && !isAbsolute(next.directory)) {
        throw new UserFacingError('Choose a full folder path for logs.')
      }
      saveSettings(next)
      return state(event.sender.id)
    },
    isTrustedSender
  )

  handle(
    'log:chooseDirectory',
    async (_req, event) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const options = {
        title: 'Folder for session logs',
        defaultPath: resolvedLogDirectory(),
        properties: ['openDirectory' as const, 'createDirectory' as const]
      }
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      return { directory: result.canceled ? null : (result.filePaths[0] ?? null) }
    },
    isTrustedSender
  )

  handle(
    'log:start',
    ({ sessionId, title }, event) => {
      if (!ownsSession(sessionId, event.sender.id)) throw new UserFacingError('Terminal not found')
      return { path: startLog(sessionId, event.sender.id, title) }
    },
    isTrustedSender
  )

  handle(
    'log:stop',
    ({ sessionId }, event) => {
      if (sessionLogs.owner(sessionId) !== event.sender.id) return { path: null }
      return { path: sessionLogs.stop(sessionId) }
    },
    isTrustedSender
  )

  handle(
    'log:reveal',
    async ({ sessionId }, event) => {
      // Only paths main chose itself are opened, never one sent by the renderer.
      const active = sessionId ? sessionLogs.get(sessionId) : null
      if (active && sessionLogs.owner(active.sessionId) === event.sender.id) {
        shell.showItemInFolder(active.path)
        return { opened: true }
      }
      const dir = resolvedLogDirectory()
      try {
        if (!statSync(dir).isDirectory()) return { opened: false }
      } catch {
        return { opened: false }
      }
      return { opened: (await shell.openPath(dir)) === '' }
    },
    isTrustedSender
  )
}
