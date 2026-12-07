import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isPlainDatabase } from '../../src/main/db/connection'
import {
  decrypt,
  deriveMasterKey,
  encrypt,
  newKdfParams,
  unwrapDataKey,
  wrapDataKey
} from '../../src/main/vault/crypto'
import { KEYRING_SCHEME, VAULT_SCHEME, Vault, type Keyring } from '../../src/main/vault/vault'

const CHEAP = { N: 2 ** 10, r: 8, p: 1 }
const PASSWORD = 'correct horse battery'

/** Stand-in for safeStorage: reversible, and recognisable in the stored bytes. */
function fakeKeyring(available = true): Keyring {
  return {
    available: async () => available,
    encrypt: async (text) => Buffer.from(`kr:${Buffer.from(text).toString('base64')}`),
    decrypt: async (data) => {
      const text = data.toString()
      if (!text.startsWith('kr:')) throw new Error('not ours')
      return Buffer.from(text.slice(3), 'base64').toString()
    }
  }
}

let dir: string
let dbPath: string
let vaultPath: string
const opened: Vault[] = []

async function newVault(keyring = fakeKeyring()): Promise<Vault> {
  const v = new Vault({ dbPath, vaultPath, keyring, kdfCost: CHEAP })
  await v.start()
  opened.push(v)
  return v
}

/** A library with one command and one server with a saved password. */
async function seed(v: Vault): Promise<string> {
  const repo = v.repository()
  repo.saveItem({
    kind: 'command',
    folderId: null,
    title: 'Very secret deploy',
    body: 'deploy --token abc',
    labelIds: [],
    tagNames: []
  })
  const server = repo.saveServer(
    {
      folderId: null,
      title: 'prod',
      labelIds: [],
      tagNames: [],
      settings: { host: 'prod.example', port: 22, username: 'root', authMethod: 'password' },
      secret: { action: 'set', value: 'hunter2-password' }
    },
    await v.seal('hunter2-password')
  )
  return server.id
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'myterminal-vault-'))
  dbPath = join(dir, 'myterminal.db')
  vaultPath = join(dir, 'vault.json')
})

afterEach(() => {
  for (const v of opened.splice(0)) v.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('crypto', () => {
  it('derives the same key from the same password and salt only', async () => {
    const params = newKdfParams(CHEAP)
    const a = await deriveMasterKey(PASSWORD, params)
    const b = await deriveMasterKey(PASSWORD, params)
    const c = await deriveMasterKey(PASSWORD, newKdfParams(CHEAP))
    expect(a.equals(b)).toBe(true)
    expect(a.equals(c)).toBe(false)
  })

  it('detects a wrong key or a changed blob', () => {
    const key = Buffer.alloc(32, 1)
    const blob = encrypt(key, Buffer.from('hello'), 'aad')
    expect(decrypt(key, blob, 'aad').toString()).toBe('hello')
    expect(() => decrypt(Buffer.alloc(32, 2), blob, 'aad')).toThrow()
    expect(() => decrypt(key, blob, 'other')).toThrow()
    blob.writeUInt8(blob.readUInt8(blob.length - 1) ^ 1, blob.length - 1)
    expect(() => decrypt(key, blob, 'aad')).toThrow()
  })

  it('wraps and unwraps the data key', () => {
    const master = Buffer.alloc(32, 7)
    const data = Buffer.alloc(32, 9)
    expect(unwrapDataKey(master, wrapDataKey(master, data)).equals(data)).toBe(true)
    expect(() => unwrapDataKey(Buffer.alloc(32, 8), wrapDataKey(master, data))).toThrow()
  })
})

describe('vault', () => {
  it('starts without a password, with secrets in the OS keyring', async () => {
    const v = await newVault()
    expect(v.status().state).toBe('none')
    const id = await seed(v)
    const sealed = v.repository().serverSecret(id)
    expect(sealed?.scheme).toBe(KEYRING_SCHEME)
    expect(await v.unseal(sealed)).toBe('hunter2-password')
    expect(existsSync(vaultPath)).toBe(false)
  })

  it('refuses short passwords', async () => {
    const v = await newVault()
    await expect(v.enable('short', false)).rejects.toThrow(/at least 8/)
    expect(v.status().state).toBe('none')
  })

  it('encrypts the file and moves secrets into the vault', async () => {
    const v = await newVault()
    const id = await seed(v)
    await v.enable(PASSWORD, false)
    expect(v.status()).toMatchObject({ state: 'unlocked', remembered: false })

    const sealed = v.repository().serverSecret(id)
    expect(sealed?.scheme).toBe(VAULT_SCHEME)
    expect(await v.unseal(sealed)).toBe('hunter2-password')
    expect((await v.seal('x'))?.scheme).toBe(VAULT_SCHEME)

    v.close()
    expect(isPlainDatabase(dbPath)).toBe(false)
    const bytes = readFileSync(dbPath)
    expect(bytes.includes('Very secret deploy')).toBe(false)
    expect(bytes.includes('SQLite format 3')).toBe(false)
    expect(
      existsSync(`${dbPath}-wal`) ? readFileSync(`${dbPath}-wal`).includes('Very secret') : false
    ).toBe(false)
    const file = JSON.parse(readFileSync(vaultPath, 'utf8'))
    expect(file.kdf.name).toBe('scrypt')
    expect(JSON.stringify(file)).not.toContain(PASSWORD)
  })

  it('locks, refuses a wrong password and unlocks with the right one', async () => {
    const v = await newVault()
    const id = await seed(v)
    await v.enable(PASSWORD, false)
    v.lock()
    expect(v.status().state).toBe('locked')
    expect(() => v.repository()).toThrow(/locked/)
    expect(v.canSaveSecrets()).toBe(false)
    await expect(v.unlock('wrong password', false)).rejects.toThrow(/Wrong master password/)
    await v.unlock(PASSWORD, false)
    expect(
      v
        .repository()
        .search({ text: 'secret', limit: 10 })
        .map((i) => i.title)
    ).toEqual(['Very secret deploy'])
    expect(await v.unseal(v.repository().serverSecret(id))).toBe('hunter2-password')
  })

  it('starts locked after a restart, or unlocked when remembered', async () => {
    let v = await newVault()
    await seed(v)
    await v.enable(PASSWORD, false)
    v.close()

    v = await newVault()
    expect(v.status().state).toBe('locked')
    await v.unlock(PASSWORD, true)
    expect(v.status().remembered).toBe(true)
    v.close()

    v = await newVault()
    expect(v.status()).toMatchObject({ state: 'unlocked', remembered: true })
    await v.setRemember(false)
    v.close()

    v = await newVault()
    expect(v.status().state).toBe('locked')
  })

  it('cannot remember without a keyring', async () => {
    const v = await newVault(fakeKeyring(false))
    expect(v.canSaveSecrets()).toBe(false)
    await v.enable(PASSWORD, true)
    expect(v.status()).toMatchObject({ remembered: false, canRemember: false })
    // With the vault unlocked, passwords can be saved even without a keyring.
    expect(v.canSaveSecrets()).toBe(true)
    expect((await v.seal('pw'))?.scheme).toBe(VAULT_SCHEME)
  })

  it('changes the password', async () => {
    let v = await newVault()
    const id = await seed(v)
    await v.enable(PASSWORD, true)
    await expect(v.change('not it at all', 'new password 123')).rejects.toThrow(/current/)
    await v.change(PASSWORD, 'new password 123')
    expect(v.status().remembered).toBe(true)
    v.close()

    v = await newVault()
    expect(v.status().state).toBe('unlocked') // the remembered key was updated
    v.lock()
    await expect(v.unlock(PASSWORD, false)).rejects.toThrow(/Wrong/)
    await v.unlock('new password 123', false)
    expect(await v.unseal(v.repository().serverSecret(id))).toBe('hunter2-password')
    expect(JSON.parse(readFileSync(vaultPath, 'utf8')).pendingKdf).toBeUndefined()
  })

  it('removes the password and decrypts the file', async () => {
    let v = await newVault()
    const id = await seed(v)
    await v.enable(PASSWORD, false)
    await expect(v.disable('nope nope nope')).rejects.toThrow(/current/)
    expect(await v.disable(PASSWORD)).toEqual({ droppedSecrets: 0 })
    expect(v.status().state).toBe('none')
    expect(existsSync(vaultPath)).toBe(false)
    expect(v.repository().serverSecret(id)?.scheme).toBe(KEYRING_SCHEME)
    v.close()

    expect(isPlainDatabase(dbPath)).toBe(true)
    v = await newVault()
    expect(v.status().state).toBe('none')
    expect(await v.unseal(v.repository().serverSecret(id))).toBe('hunter2-password')
  })

  it('forgets vault secrets when removing the password without a keyring', async () => {
    const v = await newVault(fakeKeyring(false))
    const repo = v.repository()
    await v.enable(PASSWORD, false)
    const server = repo.saveServer(
      {
        folderId: null,
        title: 'box',
        labelIds: [],
        tagNames: [],
        settings: { host: 'box', port: 22, username: 'me', authMethod: 'password' },
        secret: { action: 'set', value: 'pw' }
      },
      await v.seal('pw')
    )
    expect(await v.disable(PASSWORD)).toEqual({ droppedSecrets: 1 })
    expect(v.repository().serverSecret(server.id)).toBeNull()
    expect(v.repository().getServer(server.id)?.hasSavedSecret).toBe(false)
  })

  it('discards a vault.json left behind by an interrupted setup', async () => {
    let v = await newVault()
    await seed(v)
    v.close()
    const { writeFileSync } = await import('node:fs')
    writeFileSync(
      vaultPath,
      JSON.stringify({
        version: 1,
        kdf: newKdfParams(CHEAP),
        autoLockMinutes: 15,
        lockOnSleep: true
      })
    )
    v = await newVault()
    expect(v.status().state).toBe('none')
    expect(existsSync(vaultPath)).toBe(false)
  })

  it('saves lock settings', async () => {
    const v = await newVault()
    expect(() => v.updateSettings({ autoLockMinutes: 5, lockOnSleep: false })).toThrow()
    await v.enable(PASSWORD, false)
    expect(v.status()).toMatchObject({ autoLockMinutes: 15, lockOnSleep: true })
    v.updateSettings({ autoLockMinutes: 5, lockOnSleep: false })
    expect(v.status()).toMatchObject({ autoLockMinutes: 5, lockOnSleep: false })
  })
})
