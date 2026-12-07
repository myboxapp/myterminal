import { createHmac, randomBytes } from 'node:crypto'
import Database from 'better-sqlite3-multiple-ciphers'
import { beforeEach, describe, expect, it } from 'vitest'
import { parseLibraryFile } from '../../src/shared/exchange'
import {
  parseQuickConnect,
  remoteCommandFor,
  serverAddress,
  shellQuote
} from '../../src/shared/ssh'
import { openDatabase, type Db } from '../../src/main/db/connection'
import { LATEST_VERSION, migrate } from '../../src/main/db/migrations'
import {
  LibraryError,
  LibraryRepository,
  type SealedSecret
} from '../../src/main/library/repository'
import { parseSshConfig } from '../../src/main/ssh/config'
import {
  fingerprintOf,
  hostKeyFromBlob,
  KnownHosts,
  matchesOpenSshKnownHosts
} from '../../src/main/ssh/known-hosts'
import { LineReader } from '../../src/main/ssh/line-reader'

describe('quick connect parsing', () => {
  it.each([
    ['example.com', { host: 'example.com', port: 22 }],
    ['alice@example.com', { host: 'example.com', port: 22, username: 'alice' }],
    ['alice@example.com:2222', { host: 'example.com', port: 2222, username: 'alice' }],
    ['ssh -p 2200 bob@10.0.0.5', { host: '10.0.0.5', port: 2200, username: 'bob' }],
    ['ssh -i ~/.ssh/key bob@h', { host: 'h', port: 22, username: 'bob' }],
    ['ssh://carol@h:23/', { host: 'h', port: 23, username: 'carol' }],
    ['[::1]:2022', { host: '::1', port: 2022 }],
    ['fe80::1', { host: 'fe80::1', port: 22 }],
    ['  dave@host  ', { host: 'host', port: 22, username: 'dave' }]
  ])('parses %s', (input, expected) => {
    expect(parseQuickConnect(input)).toEqual(expected)
  })

  it.each(['', 'host:abc', 'a b', 'user@', '@host', 'host:70000', 'ssh -p 22'])(
    'rejects %s',
    (input) => expect(parseQuickConnect(input)).toBeNull()
  )

  it('formats addresses', () => {
    expect(serverAddress({ host: 'h', port: 22, username: 'u' })).toBe('u@h')
    expect(serverAddress({ host: 'h', port: 2222, username: 'u' })).toBe('u@h:2222')
    expect(serverAddress({ host: '::1', port: 2222, username: 'u' })).toBe('u@[::1]:2222')
  })
})

describe('remote commands', () => {
  it('quotes for POSIX shells', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`)
  })

  it('runs commands as typed and scripts with their interpreter', () => {
    expect(remoteCommandFor('command', 'uptime', null)).toBe('uptime')
    expect(remoteCommandFor('script', "echo 'hi'\nls", 'bash')).toBe(
      `bash -c 'echo '\\''hi'\\''\nls' bash`
    )
    expect(remoteCommandFor('script', 'Get-Date', 'powershell')).toBeNull()
  })
})

describe('~/.ssh/config', () => {
  const config = `
# defaults at the top apply first
User   fallback-ignored-because-host-sets-it

Host web web-alias
  HostName 10.0.0.10
  User deploy
  Port 2222
  IdentityFile ~/.ssh/web_key

Host db
  HostName db.internal
  ProxyJump web

Host *.example.com
  User wildcard

Host *
  User everyone
  IdentityFile ~/.ssh/id_default
`
  it('lists concrete hosts with their effective settings', () => {
    const hosts = parseSshConfig(config, 'me')
    expect(hosts.map((h) => h.alias)).toEqual(['web', 'web-alias', 'db'])
    expect(hosts[0]).toEqual({
      alias: 'web',
      host: '10.0.0.10',
      port: 2222,
      username: 'fallback-ignored-because-host-sets-it',
      keyPath: '~/.ssh/web_key',
      jump: null
    })
    expect(hosts[2]).toMatchObject({ host: 'db.internal', port: 22, jump: 'web' })
  })

  it('uses Host * defaults and the local user name', () => {
    const hosts = parseSshConfig('Host a\n  HostName a.example\nHost *\n  User x\n', 'me')
    expect(hosts[0]).toMatchObject({ username: 'x' })
    expect(parseSshConfig('Host b\n', 'me')[0]).toMatchObject({ host: 'b', username: 'me' })
  })
})

describe('host keys', () => {
  const blob = Buffer.concat([
    Buffer.from([0, 0, 0, 11]),
    Buffer.from('ssh-ed25519'),
    Buffer.from([0, 0, 0, 32]),
    randomBytes(32)
  ])
  const key = hostKeyFromBlob(blob)

  it('reads the key type and an OpenSSH-style fingerprint', () => {
    expect(key.type).toBe('ssh-ed25519')
    expect(key.fingerprint).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/)
    expect(fingerprintOf(blob)).toBe(key.fingerprint)
  })

  it('trusts on first use and detects a changed key', () => {
    const known = new KnownHosts(openDatabase(':memory:'))
    expect(known.check('h', 22, key)).toEqual({ status: 'unknown', otherTypes: [] })
    known.trust('h', 22, key)
    expect(known.check('H', 22, key)).toEqual({ status: 'trusted' })
    expect(known.check('h', 2222, key).status).toBe('unknown')
    const other = hostKeyFromBlob(Buffer.concat([blob.subarray(0, 19), randomBytes(32)]))
    expect(known.check('h', 22, other)).toMatchObject({ status: 'changed' })
    expect(known.forget('h', 22)).toBe(1)
    expect(known.check('h', 22, other).status).toBe('unknown')
  })

  it('matches entries of an OpenSSH known_hosts file, hashed or not', () => {
    const salt = randomBytes(20)
    const hashed = (name: string) =>
      `|1|${salt.toString('base64')}|${createHmac('sha1', salt).update(name).digest('base64')}`
    const line = (hosts: string) => `${hosts} ssh-ed25519 ${key.data}`
    expect(matchesOpenSshKnownHosts(line('a.example,10.0.0.1'), '10.0.0.1', 22, key)).toBe(true)
    expect(matchesOpenSshKnownHosts(line('[a.example]:2222'), 'a.example', 2222, key)).toBe(true)
    expect(matchesOpenSshKnownHosts(line('a.example'), 'a.example', 2222, key)).toBe(false)
    expect(matchesOpenSshKnownHosts(line(hashed('a.example')), 'a.example', 22, key)).toBe(true)
    expect(matchesOpenSshKnownHosts(line('*.example,!b.example'), 'b.example', 22, key)).toBe(false)
    expect(matchesOpenSshKnownHosts(line('*.example'), 'c.example', 22, key)).toBe(true)
    expect(matchesOpenSshKnownHosts(`@revoked ${line('a.example')}`, 'a.example', 22, key)).toBe(
      false
    )
  })
})

describe('line reader', () => {
  it('collects a line with backspace and hides input when asked', async () => {
    let out = ''
    const reader = new LineReader((t) => (out += t))
    const answer = reader.ask('Password: ', false)
    reader.input('pa\x7fsx\x7fs\x1b[A')
    reader.input('word\r')
    expect(await answer).toBe('pssword')
    expect(out).toBe('Password: \r\n')
  })

  it('echoes visible input and cancels on Ctrl+C', async () => {
    let out = ''
    const reader = new LineReader((t) => (out += t))
    const answer = reader.ask('yes/no? ', true)
    reader.input('ye\x03')
    expect(await answer).toBeNull()
    expect(out).toBe('yes/no? ye^C\r\n')
    expect(reader.input('x')).toBe(false)
  })
})

/** Stand-in for safeStorage: reversible, but clearly not plain text. */
const seal = (text: string): SealedSecret => ({ scheme: 'test', data: Buffer.from(text).reverse() })
const unseal = (sealed: SealedSecret | null) =>
  sealed ? Buffer.from(sealed.data).reverse().toString() : null

describe('saved servers', () => {
  let db: Db
  let repo: LibraryRepository
  let clock = 1_000

  beforeEach(() => {
    db = openDatabase(':memory:')
    clock = 1_000
    repo = new LibraryRepository(db, () => ++clock)
  })

  const settings = { host: 'web.example', port: 2222, username: 'deploy' }

  it('saves a server as a library item with its settings', () => {
    const server = repo.saveServer({
      folderId: null,
      title: 'Web',
      labelIds: ['lbl_prod'],
      tagNames: ['nginx'],
      settings
    })
    expect(server).toMatchObject({
      kind: 'server',
      title: 'Web',
      body: 'deploy@web.example:2222',
      hasSavedSecret: false,
      settings: { ...settings, authMethod: 'auto', keyPath: null, jumpServerId: null }
    })
    expect(repo.search({ text: 'web.example' }).map((i) => i.id)).toEqual([server.id])
    expect(repo.search({ kinds: ['server'] })).toHaveLength(1)
    expect(repo.search({ kinds: ['command'] })).toHaveLength(0)
    expect(() =>
      repo.saveItem({ id: server.id, kind: 'command', folderId: null, title: 'x', body: 'y' })
    ).toThrow(LibraryError)
  })

  it('keeps passwords encrypted and only in the main process', () => {
    const server = repo.saveServer(
      { folderId: null, title: 'Web', settings, secret: { action: 'set', value: 'hunter2' } },
      seal('hunter2')
    )
    expect(server.hasSavedSecret).toBe(true)
    expect(JSON.stringify(server)).not.toContain('hunter2')
    const stored = db.prepare('SELECT data FROM secrets').get() as { data: Buffer }
    expect(stored.data.toString()).not.toContain('hunter2')
    expect(unseal(repo.serverSecret(server.id))).toBe('hunter2')

    repo.saveServer({ ...server, settings, secret: { action: 'keep' } })
    expect(unseal(repo.serverSecret(server.id))).toBe('hunter2')
    repo.saveServer({ ...server, settings, secret: { action: 'clear' } })
    expect(repo.serverSecret(server.id)).toBeNull()
    expect(db.prepare('SELECT COUNT(*) AS n FROM secrets').get()).toEqual({ n: 0 })

    expect(() =>
      repo.saveServer(
        { folderId: null, title: 'X', settings, secret: { action: 'set', value: 'p' } },
        null
      )
    ).toThrow(/keyring/)
  })

  it('deletes the saved password with the server', () => {
    const server = repo.saveServer(
      { folderId: null, title: 'Web', settings, secret: { action: 'set', value: 'pw' } },
      seal('pw')
    )
    repo.deleteItem(server.id)
    expect(db.prepare('SELECT COUNT(*) AS n FROM secrets').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM servers').get()).toEqual({ n: 0 })
  })

  it('rejects jump host loops', () => {
    const a = repo.saveServer({ folderId: null, title: 'A', settings }, null)
    const b = repo.saveServer(
      { folderId: null, title: 'B', settings: { ...settings, jumpServerId: a.id } },
      null
    )
    expect(() =>
      repo.saveServer({ ...a, settings: { ...settings, jumpServerId: b.id } }, null)
    ).toThrow(/jump through itself/)
    expect(() =>
      repo.saveServer({ ...a, settings: { ...settings, jumpServerId: a.id } }, null)
    ).toThrow(LibraryError)
    // Deleting the jump host leaves the server connecting directly.
    repo.deleteItem(a.id)
    expect(repo.getServer(b.id)?.settings.jumpServerId).toBeNull()
  })

  it('imports ~/.ssh/config hosts once, with jump hosts', () => {
    const hosts = [
      { alias: 'web', host: '10.0.0.10', port: 22, username: 'deploy' },
      { alias: 'db', host: 'db.internal', port: 22, username: 'deploy' }
    ]
    const entries = [
      {
        alias: 'web',
        jumpAlias: null,
        settings: {
          ...hosts[0]!,
          authMethod: 'auto' as const,
          keyPath: null,
          jumpServerId: null,
          defaultDir: '',
          startupCommand: ''
        }
      },
      {
        alias: 'db',
        jumpAlias: 'web',
        settings: {
          ...hosts[1]!,
          authMethod: 'key' as const,
          keyPath: '~/.ssh/db',
          jumpServerId: null,
          defaultDir: '',
          startupCommand: ''
        }
      }
    ]
    const first = repo.importServers(entries, hosts, { newFolderName: 'SSH config' })
    expect(first).toMatchObject({ added: 2, skipped: 0 })
    const all = repo.search({ kinds: ['server'] })
    const web = all.find((s) => s.title === 'web')!
    const db_ = repo.getServer(all.find((s) => s.title === 'db')!.id)!
    expect(db_.settings).toMatchObject({ jumpServerId: web.id, keyPath: '~/.ssh/db' })
    expect(db_.folderId).toBe(first.folderId)

    expect(repo.importServers(entries, hosts, { folderId: null })).toMatchObject({
      added: 0,
      skipped: 2
    })
  })

  it('exports servers without passwords and imports them with jump hosts', () => {
    const jump = repo.saveServer({
      folderId: null,
      title: 'Bastion',
      settings: { ...settings, host: 'bastion' }
    })
    repo.saveServer(
      {
        folderId: null,
        title: 'App',
        settings: { ...settings, jumpServerId: jump.id, defaultDir: '~/app' },
        secret: { action: 'set', value: 'topsecret' }
      },
      seal('topsecret')
    )
    const exported = repo.exportLibrary()
    const text = JSON.stringify(exported)
    expect(text).not.toContain('topsecret')
    const file = parseLibraryFile(text)

    const other = new LibraryRepository(openDatabase(':memory:'), () => ++clock)
    expect(other.importLibrary(file, 'folder', { folderName: 'Copy' }).itemsAdded).toBe(2)
    const copies = other.search({ kinds: ['server'] })
    const app = other.getServer(copies.find((s) => s.title === 'App')!.id)!
    const bastion = copies.find((s) => s.title === 'Bastion')!
    expect(app.settings).toMatchObject({ jumpServerId: bastion.id, defaultDir: '~/app' })
    expect(app.id).not.toBe(exported.items.find((i) => i.title === 'App')!.id)
    expect(app.hasSavedSecret).toBe(false)

    // Merging the same file again changes nothing.
    expect(repo.importLibrary(file, 'merge')).toMatchObject({ itemsAdded: 0, itemsSkipped: 2 })
  })

  it('migrates a version 1 library without losing items', () => {
    const raw = new Database(':memory:')
    raw.pragma('foreign_keys = ON')
    migrate(raw, 1)
    raw
      .prepare(
        `INSERT INTO items (id, kind, folder_id, title, body, created_at, updated_at)
         VALUES ('itm_1', 'command', NULL, 'Old', 'ls', 1, 1)`
      )
      .run()
    raw.prepare("INSERT INTO item_labels (item_id, label_id) VALUES ('itm_1', 'lbl_prod')").run()
    migrate(raw)
    expect(raw.pragma('user_version', { simple: true })).toBe(LATEST_VERSION)
    expect(raw.pragma('foreign_keys', { simple: true })).toBe(1)
    const migrated = new LibraryRepository(raw)
    expect(migrated.getItem('itm_1')).toMatchObject({ title: 'Old', labelIds: ['lbl_prod'] })
    // Deleting still cascades to the label link (the foreign key survived the rebuild).
    migrated.deleteItem('itm_1')
    expect(raw.prepare('SELECT COUNT(*) AS n FROM item_labels').get()).toEqual({ n: 0 })
  })
})
