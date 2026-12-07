import Database from 'better-sqlite3-multiple-ciphers'
import { migrate } from './migrations'

export type Db = Database.Database

export interface OpenOptions {
  /**
   * SQLCipher key: a raw key literal (`x'<64 hex>'`, see vault/crypto.ts) or a
   * passphrase. Without it the file is a plain SQLite database.
   */
  key?: string
}

/** The key is wrong, or the file is encrypted and no key was given. */
export class WrongKeyError extends Error {
  constructor() {
    super('The library could not be opened with this key.')
    this.name = 'WrongKeyError'
  }
}

function isNotADatabase(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return (
    code === 'SQLITE_NOTADB' || (error instanceof Error && /not a database/i.test(error.message))
  )
}

/**
 * Opens (creating if needed) the library database and brings its schema up to date.
 * Uses the SQLCipher-compatible driver (SQLite3 Multiple Ciphers), so encrypting
 * an existing file is a `PRAGMA rekey`, not a driver change.
 */
export function openDatabase(path: string, options: OpenOptions = {}): Db {
  const db = new Database(path)
  try {
    db.pragma(`cipher='sqlcipher'`)
    if (options.key) db.pragma(`key=${quote(options.key)}`)
    // The first read decrypts page 1: a wrong key (or a missing one) fails here.
    db.prepare('SELECT count(*) FROM sqlite_master').get()
  } catch (error) {
    db.close()
    if (isNotADatabase(error)) throw new WrongKeyError()
    throw error
  }
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 3000')
  migrate(db)
  return db
}

/**
 * Re-encrypts every page with a new key (`''` decrypts the file). Runs in one
 * transaction inside SQLite, then folds the WAL back into the file so no page
 * written under the old key stays behind in the -wal file.
 */
export function rekeyDatabase(db: Db, key: string): void {
  db.pragma('wal_checkpoint(TRUNCATE)')
  db.pragma(`rekey=${quote(key)}`)
  db.pragma('wal_checkpoint(TRUNCATE)')
}

/** True if the file at `path` opens without a key. */
export function isPlainDatabase(path: string): boolean {
  try {
    openDatabase(path).close()
    return true
  } catch (error) {
    if (error instanceof WrongKeyError) return false
    throw error
  }
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}
