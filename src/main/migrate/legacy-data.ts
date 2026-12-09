import { cpSync, existsSync, readdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'

/** The folder name (under the OS app-data folder) used before the rename to ShellCraft. */
export const LEGACY_DIR_NAME = 'MyTerminal'
const LEGACY_DB = 'myterminal.db'
const DB = 'shellcraft.db'

export type MigrationResult = 'none' | 'moved' | 'copied'

/**
 * Brings data from a MyTerminal install over to ShellCraft, once.
 *
 * The whole folder moves, not just the library: it also holds vault.json (master
 * password settings), "Local State" (the key Windows uses for saved passwords),
 * and Local Storage (theme, font size, panel layout). If ShellCraft already has
 * a folder without a library (Electron can create it early), the old files are
 * copied in without overwriting anything and the old folder is left in place.
 * Nothing happens once ShellCraft has a library of its own.
 */
export function migrateLegacyUserData(appDataDir: string, userDataDir: string): MigrationResult {
  const legacyDir = join(appDataDir, LEGACY_DIR_NAME)
  if (legacyDir === userDataDir || !existsSync(join(legacyDir, LEGACY_DB))) return 'none'
  if (existsSync(join(userDataDir, DB))) return 'none'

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
    const from = join(userDataDir, LEGACY_DB + suffix)
    if (existsSync(from)) renameSync(from, join(userDataDir, DB + suffix))
  }
  return result
}
