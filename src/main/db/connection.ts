import Database from 'better-sqlite3-multiple-ciphers'
import { migrate } from './migrations'

export type Db = Database.Database

export interface OpenOptions {
  /** Hex or passphrase key. Encryption arrives with the master password (Phase 6). */
  key?: string
}

/**
 * Opens (creating if needed) the library database and brings its schema up to date.
 * Uses the SQLCipher-compatible driver from day one, so turning on encryption later
 * is a `PRAGMA key` / `rekey`, not a driver change.
 */
export function openDatabase(path: string, options: OpenOptions = {}): Db {
  const db = new Database(path)
  if (options.key) {
    db.pragma(`cipher='sqlcipher'`)
    db.pragma(`key=${quote(options.key)}`)
  }
  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 3000')
  migrate(db)
  return db
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}
