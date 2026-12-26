import { cpSync, existsSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

/** Earlier names of the app, newest first: folder (under the OS app-data folder) and library file. */
const LEGACY_APPS = [
  { dir: 'ShellCraft', db: 'shellcraft.db' },
  { dir: 'MyTerminal', db: 'myterminal.db' }
] as const
const DB = 'shelltron.db'

export type MigrationResult = 'none' | 'moved' | 'copied'

/**
 * Brings data from a ShellCraft or MyTerminal install over to Shelltron, once.
 * If both exist, the ShellCraft library is the newer one and wins; the other
 * folder is left untouched.
 *
 * The whole folder moves, not just the library: it also holds vault.json (master
 * password settings), "Local State" (the key Windows uses for saved passwords),
 * and Local Storage (theme, font size, panel layout). If Shelltron already has
 * a folder without a library (Electron can create it early), the old files are
 * copied in without overwriting anything and the old folder is left in place.
 * Nothing happens once Shelltron has a library of its own.
 */
export function migrateLegacyUserData(appDataDir: string, userDataDir: string): MigrationResult {
  if (existsSync(join(userDataDir, DB))) return 'none'
  const legacy = LEGACY_APPS.find(({ dir, db }) => {
    const path = join(appDataDir, dir)
    return path !== userDataDir && existsSync(join(path, db))
  })
  if (!legacy) return 'none'
  const legacyDir = join(appDataDir, legacy.dir)

  let result: MigrationResult
  if (!existsSync(userDataDir) || readdirSync(userDataDir).length === 0) {
    try {
      renameSync(legacyDir, userDataDir)
      result = 'moved'
    } catch {
      // e.g. the old app is still running on Windows and holds a file open.
      cpSync(legacyDir, userDataDir, { recursive: true, force: false, errorOnExist: false })
      result = 'copied'
    }
  } else {
    cpSync(legacyDir, userDataDir, { recursive: true, force: false, errorOnExist: false })
    result = 'copied'
  }

  // SQLite keeps uncommitted pages in -wal/-shm next to the database: rename them together.
  for (const suffix of ['', '-wal', '-shm']) {
    const from = join(userDataDir, legacy.db + suffix)
    if (existsSync(from)) renameSync(from, join(userDataDir, DB + suffix))
  }
  return result
}
