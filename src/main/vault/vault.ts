import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import type { SecurityStatus, SecuritySettings } from '@shared/security'
import { UserFacingError } from '../errors'
import {
  isPlainDatabase,
  openDatabase,
  rekeyDatabase,
  WrongKeyError,
  type Db
} from '../db/connection'
import { LibraryRepository, type SealedSecret } from '../library/repository'
import {
  databaseKey,
  decrypt,
  DEFAULT_SCRYPT,
  deriveMasterKey,
  encrypt,
  newDataKey,
  newKdfParams,
  sameKey,
  unwrapDataKey,
  wrapDataKey
} from './crypto'

/** The OS keyring (Electron safeStorage), injected so the vault can be tested without Electron. */
export interface Keyring {
  /** False when there is no real keyring (Linux "basic_text" backend). */
  available(): Promise<boolean>
  encrypt(text: string): Promise<Buffer>
  decrypt(data: Buffer): Promise<string>
}

export const VAULT_SCHEME = 'vault'
export const KEYRING_SCHEME = 'safeStorage'
// The app's first name, kept on purpose; changing it would make saved passwords unreadable.
const SECRET_AAD = 'myterminal/secret'
export const MIN_PASSWORD_LENGTH = 8
export const DEFAULT_AUTO_LOCK_MINUTES = 15

const kdfSchema = z.object({
  name: z.literal('scrypt'),
  N: z.number().int().min(2),
  r: z.number().int().min(1),
  p: z.number().int().min(1),
  salt: z.string().min(16)
})

/**
 * vault.json, beside the database. Holds nothing secret: the KDF salt and cost,
 * lock settings, and (with "remember on this device") the master key encrypted
 * by the OS keyring. The database file itself says whether it is encrypted.
 */
const vaultFileSchema = z.object({
  version: z.literal(1),
  kdf: kdfSchema,
  /** New parameters while the password is being changed (crash safety). */
  pendingKdf: kdfSchema.optional(),
  /** Base64 of the keyring-encrypted master key. */
  remembered: z.string().optional(),
  autoLockMinutes: z
    .number()
    .int()
    .min(0)
    .max(24 * 60),
  lockOnSleep: z.boolean()
})
type VaultFile = z.infer<typeof vaultFileSchema>

export interface VaultOptions {
  dbPath: string
  vaultPath: string
  keyring: Keyring
  /** scrypt cost; tests use a cheap one. */
  kdfCost?: { N: number; r: number; p: number }
}

type State = 'none' | 'locked' | 'unlocked'

/**
 * Owns the library database and everything that protects it.
 *
 * - `none`: no master password. Plain SQLite file; secrets use the OS keyring.
 * - `locked`: encrypted file, closed. Nothing in the library can be read.
 * - `unlocked`: encrypted file, open; the master key and data key are in memory.
 *
 * Every step that changes the file is ordered so a crash leaves something that
 * still opens: the database is the source of truth for whether it is encrypted,
 * and vault.json may hold the next KDF parameters until the change completes.
 */
export class Vault {
  private state: State = 'none'
  private db: Db | null = null
  private repo: LibraryRepository | null = null
  private file: VaultFile | null = null
  private masterKey: Buffer | null = null
  private dataKey: Buffer | null = null
  private keyringOk = false
  private busy: Promise<unknown> = Promise.resolve()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly options: VaultOptions) {}

  /** Finds out what is on disk, and unlocks with a remembered key if there is one. */
  async start(): Promise<void> {
    this.keyringOk = await this.options.keyring.available()
    if (!existsSync(this.options.dbPath) || isPlainDatabase(this.options.dbPath)) {
      // A vault.json without an encrypted file is left over from an interrupted change.
      this.removeFile()
      this.state = 'none'
      return
    }
    this.file = this.readFile()
    if (!this.file) {
      throw new Error(
        'The library database is encrypted but vault.json is missing; it cannot be opened.'
      )
    }
    this.state = 'locked'
    if (this.file.remembered && this.keyringOk) {
      try {
        const hex = await this.options.keyring.decrypt(Buffer.from(this.file.remembered, 'base64'))
        this.openWith(Buffer.from(hex, 'hex'))
        this.state = 'unlocked'
      } catch {
        // The keyring changed or the password was changed elsewhere: ask instead.
        this.writeFile({ ...this.file, remembered: undefined })
      }
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  status(): SecurityStatus {
    return {
      state: this.state,
      remembered: !!this.file?.remembered,
      canRemember: this.keyringOk,
      autoLockMinutes: this.file?.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES,
      lockOnSleep: this.file?.lockOnSleep ?? true
    }
  }

  get isLocked(): boolean {
    return this.state === 'locked'
  }

  /** The open library. Throws a user-facing error while locked. */
  repository(): LibraryRepository {
    if (this.state === 'locked') throw new UserFacingError('The library is locked.')
    if (!this.repo) {
      this.db = openDatabase(this.options.dbPath)
      this.repo = new LibraryRepository(this.db)
    }
    return this.repo
  }

  database(): Db {
    this.repository()
    return this.db as Db
  }

  // ---- unlocking --------------------------------------------------------------

  unlock(password: string, remember: boolean): Promise<void> {
    return this.exclusive(async () => {
      if (this.state !== 'locked' || !this.file) return
      const file = this.file
      for (const params of [file.kdf, file.pendingKdf]) {
        if (!params) continue
        const key = await deriveMasterKey(password, params)
        try {
          this.openWith(key)
        } catch (error) {
          key.fill(0)
          if (error instanceof WrongKeyError) continue
          throw error
        }
        // An interrupted password change finished re-keying: adopt the new parameters.
        if (params === file.pendingKdf)
          this.writeFile({ ...file, kdf: params, pendingKdf: undefined })
        this.state = 'unlocked'
        await this.applyRemember(remember)
        this.notify()
        return
      }
      throw new UserFacingError('Wrong master password.')
    })
  }

  /** Closes the database and forgets the keys. Open terminals are not affected. */
  lock(): void {
    if (this.state !== 'unlocked') return
    this.closeDb()
    this.forgetKeys()
    this.state = 'locked'
    this.notify()
  }

  // ---- setting, changing and removing the password ----------------------------------

  enable(password: string, remember: boolean): Promise<void> {
    return this.exclusive(async () => {
      if (this.state !== 'none') throw new UserFacingError('A master password is already set.')
      checkStrength(password)
      const repo = this.repository()
      const db = this.db as Db
      const kdf = newKdfParams(this.options.kdfCost ?? DEFAULT_SCRYPT)
      const masterKey = await deriveMasterKey(password, kdf)
      const dataKey = newDataKey()
      // vault.json first: if the app stops before the re-key, the file is still
      // plain and start() discards this vault.json.
      this.writeFile({
        version: 1,
        kdf,
        autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES,
        lockOnSleep: true
      })
      putKey(db, 'data_key', wrapDataKey(masterKey, dataKey))
      rekeyDatabase(db, databaseKey(masterKey))
      this.masterKey = masterKey
      this.dataKey = dataKey
      this.state = 'unlocked'
      // Secrets move from the OS keyring into the vault after the file is encrypted;
      // until then the keyring copies still work.
      for (const secret of repo.allSecrets()) {
        if (secret.scheme === VAULT_SCHEME) continue
        const plain = await this.openKeyring(secret)
        if (plain === null) continue
        repo.replaceSecret(secret.id, this.sealVault(plain))
      }
      await this.applyRemember(remember)
      this.notify()
    })
  }

  change(current: string, next: string): Promise<void> {
    return this.exclusive(async () => {
      if (this.state !== 'unlocked' || !this.file || !this.masterKey || !this.dataKey) {
        throw new UserFacingError('Unlock the library first.')
      }
      await this.verify(current)
      checkStrength(next)
      const db = this.db as Db
      const kdf = newKdfParams(this.options.kdfCost ?? DEFAULT_SCRYPT)
      const newKey = await deriveMasterKey(next, kdf)
      const remembered = !!this.file.remembered
      this.writeFile({ ...this.file, pendingKdf: kdf, remembered: undefined })
      // Both wraps exist until the re-key is done, so either key finds the data key.
      putKey(db, 'data_key_next', wrapDataKey(newKey, this.dataKey))
      rekeyDatabase(db, databaseKey(newKey))
      db.transaction(() => {
        putKey(db, 'data_key', wrapDataKey(newKey, this.dataKey as Buffer))
        db.prepare("DELETE FROM vault_keys WHERE name = 'data_key_next'").run()
      })()
      this.writeFile({ ...this.file, kdf, pendingKdf: undefined })
      this.masterKey.fill(0)
      this.masterKey = newKey
      await this.applyRemember(remembered)
      this.notify()
    })
  }

  /**
   * Removes the master password: decrypts the file and moves saved secrets back to
   * the OS keyring. Returns how many secrets had to be forgotten because there is
   * no keyring to hold them.
   */
  disable(current: string): Promise<{ droppedSecrets: number }> {
    return this.exclusive(async () => {
      if (this.state !== 'unlocked' || !this.masterKey) {
        throw new UserFacingError('Unlock the library first.')
      }
      await this.verify(current)
      const repo = this.repo as LibraryRepository
      const db = this.db as Db
      let dropped = 0
      for (const secret of repo.allSecrets()) {
        if (secret.scheme !== VAULT_SCHEME) continue
        const plain = this.openVault(secret)
        if (plain !== null && this.keyringOk) {
          repo.replaceSecret(secret.id, {
            scheme: KEYRING_SCHEME,
            data: await this.options.keyring.encrypt(plain)
          })
        } else {
          repo.dropSecret(secret.id)
          dropped++
        }
      }
      db.prepare('DELETE FROM vault_keys').run()
      rekeyDatabase(db, '')
      this.removeFile()
      this.forgetKeys()
      this.state = 'none'
      this.notify()
      return { droppedSecrets: dropped }
    })
  }

  setRemember(remember: boolean): Promise<void> {
    return this.exclusive(async () => {
      if (this.state !== 'unlocked') throw new UserFacingError('Unlock the library first.')
      await this.applyRemember(remember)
      this.notify()
    })
  }

  updateSettings(settings: SecuritySettings): void {
    if (!this.file) throw new UserFacingError('Set a master password first.')
    this.writeFile({ ...this.file, ...settings })
    this.notify()
  }

  // ---- secrets -------------------------------------------------------------------

  /** Whether a password can be saved right now (vault unlocked, or a real OS keyring). */
  canSaveSecrets(): boolean {
    return this.state === 'unlocked' || (this.state === 'none' && this.keyringOk)
  }

  async seal(text: string): Promise<SealedSecret | null> {
    if (this.state === 'unlocked') return this.sealVault(text)
    if (this.state === 'none' && this.keyringOk) {
      return { scheme: KEYRING_SCHEME, data: await this.options.keyring.encrypt(text) }
    }
    return null
  }

  /** Decrypts a saved secret; null if it can't be (the user is asked instead). */
  async unseal(sealed: SealedSecret | null): Promise<string | null> {
    if (!sealed) return null
    if (sealed.scheme === VAULT_SCHEME) return this.openVault(sealed)
    return this.openKeyring(sealed)
  }

  // ---- internals -----------------------------------------------------------------

  private sealVault(text: string): SealedSecret {
    if (!this.dataKey) throw new UserFacingError('The library is locked.')
    return {
      scheme: VAULT_SCHEME,
      data: encrypt(this.dataKey, Buffer.from(text, 'utf8'), SECRET_AAD)
    }
  }

  private openVault(sealed: SealedSecret): string | null {
    if (!this.dataKey) return null
    try {
      return decrypt(this.dataKey, sealed.data, SECRET_AAD).toString('utf8')
    } catch {
      return null
    }
  }

  private async openKeyring(sealed: SealedSecret): Promise<string | null> {
    if (sealed.scheme !== KEYRING_SCHEME || !this.keyringOk) return null
    try {
      return await this.options.keyring.decrypt(sealed.data)
    } catch {
      return null
    }
  }

  /** Opens the encrypted file with a master key and unwraps the data key. */
  private openWith(masterKey: Buffer): void {
    const db = openDatabase(this.options.dbPath, { key: databaseKey(masterKey) })
    try {
      this.dataKey = unwrapFirst(db, masterKey)
    } catch (error) {
      db.close()
      throw error
    }
    this.db = db
    this.repo = new LibraryRepository(db)
    this.masterKey = masterKey
  }

  private async verify(password: string): Promise<void> {
    if (!this.file || !this.masterKey) throw new UserFacingError('Unlock the library first.')
    const key = await deriveMasterKey(password, this.file.kdf)
    const ok = sameKey(key, this.masterKey)
    key.fill(0)
    if (!ok) throw new UserFacingError('The current master password is wrong.')
  }

  private async applyRemember(remember: boolean): Promise<void> {
    if (!this.file) return
    if (remember && this.keyringOk && this.masterKey) {
      const sealed = await this.options.keyring.encrypt(this.masterKey.toString('hex'))
      this.writeFile({ ...this.file, remembered: sealed.toString('base64') })
    } else if (this.file.remembered) {
      this.writeFile({ ...this.file, remembered: undefined })
    }
  }

  private closeDb(): void {
    this.db?.close()
    this.db = null
    this.repo = null
  }

  private forgetKeys(): void {
    this.masterKey?.fill(0)
    this.dataKey?.fill(0)
    this.masterKey = null
    this.dataKey = null
  }

  private readFile(): VaultFile | null {
    if (!existsSync(this.options.vaultPath)) return null
    const parsed = vaultFileSchema.safeParse(
      JSON.parse(readFileSync(this.options.vaultPath, 'utf8'))
    )
    if (!parsed.success) throw new Error('vault.json is damaged; the library cannot be opened.')
    return parsed.data
  }

  /** Atomic: write a temp file, then rename over the old one. */
  private writeFile(file: VaultFile): void {
    const clean = Object.fromEntries(Object.entries(file).filter(([, v]) => v !== undefined))
    const tmp = `${this.options.vaultPath}.tmp`
    writeFileSync(tmp, `${JSON.stringify(clean, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, this.options.vaultPath)
    this.file = vaultFileSchema.parse(clean)
  }

  private removeFile(): void {
    rmSync(this.options.vaultPath, { force: true })
    this.file = null
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }

  /** One state change at a time (two windows clicking Unlock, for example). */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.busy.then(task, task)
    this.busy = run.catch(() => undefined)
    return run
  }

  /** Closes everything at quit. */
  close(): void {
    this.closeDb()
    this.forgetKeys()
  }
}

function checkStrength(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new UserFacingError(`Use at least ${MIN_PASSWORD_LENGTH} characters.`)
  }
}

function putKey(db: Db, name: string, value: Buffer): void {
  db.prepare(
    'INSERT INTO vault_keys (name, value, updated_at) VALUES (?, ?, ?) ' +
      'ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
  ).run(name, value, Date.now())
}

function unwrapFirst(db: Db, masterKey: Buffer): Buffer {
  const rows = db
    .prepare(
      "SELECT value FROM vault_keys WHERE name IN ('data_key', 'data_key_next') ORDER BY name"
    )
    .all() as { value: Buffer }[]
  for (const row of rows) {
    try {
      return unwrapDataKey(masterKey, Buffer.from(row.value))
    } catch {
      // Wrapped with the other key during a password change; try the next one.
    }
  }
  throw new Error('The data key could not be unwrapped.')
}
