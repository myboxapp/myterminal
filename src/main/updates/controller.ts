import type { UpdateStatus } from '@shared/updates'

/** The part of electron-updater's AppUpdater the controller uses (so tests can fake it). */
export interface UpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  on(event: 'checking-for-update', listener: () => void): unknown
  on(event: 'update-available', listener: (info: { version: string }) => void): unknown
  on(event: 'update-not-available', listener: (info: { version: string }) => void): unknown
  on(event: 'download-progress', listener: (progress: { percent: number }) => void): unknown
  on(event: 'update-downloaded', listener: (info: { version: string }) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  checkForUpdates(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export interface ControllerOptions {
  currentVersion: string
  /** Why this build cannot update itself, or null when it can. */
  disabledReason: string | null
  /** Creates the updater; only called when updates are enabled. */
  createUpdater: () => UpdaterLike
  onChange: (status: UpdateStatus) => void
  now?: () => number
}

/**
 * Turns electron-updater's events into one status object the UI can show.
 * Found updates download in the background and install on restart (or on the
 * next quit), so the user is never interrupted.
 */
export class UpdateController {
  private updater: UpdaterLike | null = null
  private current: UpdateStatus
  private checking: Promise<UpdateStatus> | null = null
  private readonly now: () => number

  constructor(private readonly options: ControllerOptions) {
    this.now = options.now ?? Date.now
    this.current = {
      state: options.disabledReason ? 'disabled' : 'idle',
      currentVersion: options.currentVersion,
      version: null,
      percent: null,
      message: options.disabledReason,
      checkedAt: null
    }
  }

  status(): UpdateStatus {
    return { ...this.current }
  }

  get enabled(): boolean {
    return this.options.disabledReason === null
  }

  private set(patch: Partial<UpdateStatus>): void {
    this.current = { ...this.current, ...patch }
    this.options.onChange(this.status())
  }

  private ensureUpdater(): UpdaterLike {
    if (this.updater) return this.updater
    const updater = this.options.createUpdater()
    updater.autoDownload = true
    updater.autoInstallOnAppQuit = true
    updater.on('checking-for-update', () => {
      // A finished download stays ready; a re-check must not hide the restart button.
      if (this.current.state !== 'downloaded') this.set({ state: 'checking', message: null })
    })
    updater.on('update-available', (info) =>
      this.set({ state: 'downloading', version: info.version, percent: 0, message: null })
    )
    updater.on('update-not-available', () =>
      this.set({
        state: 'not-available',
        version: null,
        percent: null,
        message: null,
        checkedAt: this.now()
      })
    )
    updater.on('download-progress', (progress) => {
      if (this.current.state === 'downloading') {
        this.set({ percent: Math.min(100, Math.max(0, progress.percent)) })
      }
    })
    updater.on('update-downloaded', (info) =>
      this.set({
        state: 'downloaded',
        version: info.version,
        percent: 100,
        message: null,
        checkedAt: this.now()
      })
    )
    updater.on('error', (error) => {
      if (this.current.state === 'downloaded') return
      this.set({
        state: 'error',
        percent: null,
        message: friendlyError(error),
        checkedAt: this.now()
      })
    })
    this.updater = updater
    return updater
  }

  /** Checks GitHub Releases. Concurrent calls share one check. */
  async check(): Promise<UpdateStatus> {
    if (!this.enabled) return this.status()
    if (this.current.state === 'downloaded' || this.current.state === 'downloading') {
      return this.status()
    }
    if (this.checking) return this.checking
    const updater = this.ensureUpdater()
    this.checking = (async () => {
      try {
        await updater.checkForUpdates()
      } catch (error) {
        // electron-updater also emits 'error'; this covers a throw before any event.
        if (this.current.state !== 'error' && this.current.state !== 'downloaded') {
          this.set({
            state: 'error',
            percent: null,
            message: friendlyError(error),
            checkedAt: this.now()
          })
        }
      } finally {
        this.checking = null
      }
      return this.status()
    })()
    return this.checking
  }

  /** Restarts into the downloaded update. Returns false when nothing is ready. */
  install(): boolean {
    if (!this.updater || this.current.state !== 'downloaded') return false
    // Silent install keeps the folder the user chose; relaunch afterwards.
    this.updater.quitAndInstall(true, true)
    return true
  }
}

/** Keeps network noise and stack traces out of the status bar. */
export function friendlyError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_INTERNET_DISCONNECTED|net::/i.test(text)) {
    return 'Could not reach GitHub. Check your internet connection.'
  }
  if (/latest\.yml|404/i.test(text)) {
    return 'No installable release was found on GitHub yet.'
  }
  const firstLine = text.split('\n')[0] ?? ''
  return firstLine.length > 200 ? `${firstLine.slice(0, 197)}...` : firstLine || 'Unknown error'
}

/**
 * Why a build cannot update itself, or null when it can. Only the NSIS-installed
 * Windows app can replace itself today.
 */
export function updateDisabledReason(env: {
  isPackaged: boolean
  testMode: boolean
  platform: NodeJS.Platform
  vars: Record<string, string | undefined>
}): string | null {
  if (env.testMode) return 'Updates are off while testing.'
  if (!env.isPackaged) return 'Updates are off in development builds.'
  if (env.vars['SHELLCRAFT_DISABLE_UPDATES'] === '1') {
    return 'Updates are turned off (SHELLCRAFT_DISABLE_UPDATES).'
  }
  if (env.platform === 'win32' && env.vars['PORTABLE_EXECUTABLE_DIR']) {
    return 'The portable version cannot update itself. Download the new version from GitHub.'
  }
  // Releases ship only the Windows installer for now (see .github/workflows/release.yml).
  // When Linux AppImages are published, allow linux when vars.APPIMAGE is set.
  if (env.platform !== 'win32') return 'Automatic updates are only available on Windows for now.'
  return null
}
