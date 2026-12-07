import { join } from 'node:path'
import { app, BrowserWindow, powerMonitor, safeStorage } from 'electron'
import { emit, handle } from '../ipc'
import { isTrustedSender } from '../security'
import { Vault, type Keyring } from './vault'

const IDLE_CHECK_MS = 15_000

/**
 * Electron's safeStorage: DPAPI on Windows, the Secret Service / KWallet on
 * Linux. On Linux without a keyring Electron falls back to a fixed key
 * ("basic_text"), which protects nothing, so it counts as unavailable.
 */
const keyring: Keyring = {
  available: async () => {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return false
    return !(
      process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'
    )
  },
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result
}

let instance: Vault | null = null

export function libraryPath(): string {
  return join(app.getPath('userData'), 'myterminal.db')
}

/** The vault that owns the library database. Available once startVault() resolved. */
export function vault(): Vault {
  if (!instance) throw new Error('Vault not started')
  return instance
}

export async function startVault(): Promise<Vault> {
  const created = new Vault({
    dbPath: libraryPath(),
    vaultPath: join(app.getPath('userData'), 'vault.json'),
    keyring,
    // e2e tests set and change passwords many times; keep them quick.
    ...(process.env['MYTERMINAL_TEST'] === '1' ? { kdfCost: { N: 2 ** 12, r: 8, p: 1 } } : {})
  })
  await created.start()
  instance = created
  return created
}

function broadcast(): void {
  const status = vault().status()
  for (const win of BrowserWindow.getAllWindows()) emit(win.webContents, 'security:changed', status)
}

/** Locks after the computer has been idle for the chosen time, and on sleep / screen lock. */
function watchIdle(v: Vault): void {
  const lockOnSleep = (): void => {
    if (v.status().lockOnSleep) v.lock()
  }
  powerMonitor.on('lock-screen', lockOnSleep)
  powerMonitor.on('suspend', lockOnSleep)
  const timer = setInterval(() => {
    const { state, autoLockMinutes } = v.status()
    if (state !== 'unlocked' || autoLockMinutes === 0) return
    if (powerMonitor.getSystemIdleTime() >= autoLockMinutes * 60) v.lock()
  }, IDLE_CHECK_MS)
  timer.unref()
}

export function registerSecurityHandlers(onChange: () => void): void {
  const v = vault()
  v.onChange(() => {
    onChange()
    broadcast()
  })
  watchIdle(v)

  handle('security:status', () => v.status(), isTrustedSender)
  handle(
    'security:unlock',
    async ({ password, remember }) => {
      await v.unlock(password, remember)
      return v.status()
    },
    isTrustedSender
  )
  handle(
    'security:lock',
    () => {
      v.lock()
      return v.status()
    },
    isTrustedSender
  )
  handle(
    'security:enable',
    async ({ password, remember }) => {
      await v.enable(password, remember)
      return v.status()
    },
    isTrustedSender
  )
  handle(
    'security:change',
    async ({ current, next }) => {
      await v.change(current, next)
      return v.status()
    },
    isTrustedSender
  )
  handle(
    'security:disable',
    async ({ current }) => {
      const { droppedSecrets } = await v.disable(current)
      return { status: v.status(), droppedSecrets }
    },
    isTrustedSender
  )
  handle(
    'security:setRemember',
    async ({ remember }) => {
      await v.setRemember(remember)
      return v.status()
    },
    isTrustedSender
  )
  handle(
    'security:updateSettings',
    (settings) => {
      v.updateSettings(settings)
      return v.status()
    },
    isTrustedSender
  )
}
