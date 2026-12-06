import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../../src/main/db/connection'
import { LATEST_VERSION } from '../../src/main/db/migrations'
import { LibraryError, LibraryRepository, toFtsQuery } from '../../src/main/library/repository'

let db: Db
let repo: LibraryRepository
let clock = 1_000

beforeEach(() => {
  db = openDatabase(':memory:')
  clock = 1_000
  repo = new LibraryRepository(db, () => ++clock)
})

describe('migrations', () => {
  it('creates the schema and seeds default labels', () => {
    expect(db.pragma('user_version', { simple: true })).toBe(LATEST_VERSION)
    expect(repo.labels().map((l) => l.name)).toEqual(['prod', 'staging', 'dev', 'dangerous'])
  })

  it('is idempotent', () => {
    expect(() => openDatabase(':memory:')).not.toThrow()
  })
})

describe('items', () => {
  it('saves, reads and updates an item with labels and tags', () => {
    const item = repo.saveItem({
      kind: 'command',
      folderId: null,
      title: 'List containers',
      body: 'docker ps -a',
      labelIds: ['lbl_prod'],
      tagNames: ['docker', 'Containers']
    })
    expect(item.labelIds).toEqual(['lbl_prod'])
    expect(repo.tags().map((t) => t.name)).toEqual(['Containers', 'docker'])

    const updated = repo.saveItem({ ...item, title: 'List all containers', tagNames: ['docker'] })
    expect(updated.title).toBe('List all containers')
    expect(updated.createdAt).toBe(item.createdAt)
    expect(updated.updatedAt).toBeGreaterThan(item.updatedAt)
    // Unused tags disappear.
    expect(repo.tags().map((t) => t.name)).toEqual(['docker'])
  })

  it('reuses tags case-insensitively', () => {
    repo.saveItem({ kind: 'command', folderId: null, title: 'a', body: 'a', tagNames: ['Docker'] })
    repo.saveItem({ kind: 'command', folderId: null, title: 'b', body: 'b', tagNames: ['docker'] })
    expect(repo.tags()).toHaveLength(1)
  })

  it('only keeps a language on scripts', () => {
    const cmd = repo.saveItem({
      kind: 'command',
      folderId: null,
      title: 'x',
      body: 'x',
      language: 'bash'
    })
    expect(cmd.language).toBeNull()
    const script = repo.saveItem({
      kind: 'script',
      folderId: null,
      title: 's',
      body: 'echo',
      language: 'bash'
    })
    expect(script.language).toBe('bash')
  })

  it('rejects an empty title', () => {
    expect(() =>
      repo.saveItem({ kind: 'command', folderId: null, title: '  ', body: 'x' })
    ).toThrow()
  })

  it('tracks usage', () => {
    const item = repo.saveItem({ kind: 'command', folderId: null, title: 'x', body: 'x' })
    repo.markUsed(item.id)
    repo.markUsed(item.id)
    expect(repo.getItem(item.id)).toMatchObject({ useCount: 2, lastUsedAt: expect.any(Number) })
  })
})

describe('folders', () => {
  it('deletes a folder with its subfolders and items', () => {
    const ops = repo.saveFolder({ name: 'Ops', parentId: null })
    const k8s = repo.saveFolder({ name: 'k8s', parentId: ops.id })
    repo.saveItem({
      kind: 'command',
      folderId: k8s.id,
      title: 'pods',
      body: 'kubectl get pods',
      tagNames: ['k8s']
    })
    repo.saveItem({ kind: 'command', folderId: null, title: 'keep me', body: 'ls' })

    expect(repo.deleteFolder(ops.id)).toBe(true)
    expect(repo.folders()).toEqual([])
    expect(repo.snapshot().items.map((i) => i.title)).toEqual(['keep me'])
    expect(repo.search({ text: 'kubectl' })).toEqual([])
    expect(repo.tags()).toEqual([])
  })

  it('refuses to move a folder inside itself', () => {
    const a = repo.saveFolder({ name: 'a', parentId: null })
    const b = repo.saveFolder({ name: 'b', parentId: a.id })
    expect(() => repo.saveFolder({ id: a.id, name: 'a', parentId: b.id })).toThrow(LibraryError)
  })

  it('refuses items in a folder that does not exist', () => {
    expect(() =>
      repo.saveItem({ kind: 'command', folderId: 'fld_missing', title: 'x', body: 'x' })
    ).toThrow(LibraryError)
  })
})

describe('search', () => {
  beforeEach(() => {
    const ops = repo.saveFolder({ name: 'Ops', parentId: null })
    repo.saveItem({
      kind: 'command',
      folderId: ops.id,
      title: 'Restart nginx',
      body: 'sudo systemctl restart nginx',
      labelIds: ['lbl_prod'],
      tagNames: ['web']
    })
    repo.saveItem({
      kind: 'snippet',
      folderId: null,
      title: 'Tail logs',
      body: 'journalctl -u nginx -f',
      tagNames: ['logs']
    })
    repo.saveItem({
      kind: 'script',
      folderId: null,
      title: 'Backup database',
      body: 'pg_dump app > backup.sql',
      language: 'bash',
      labelIds: ['lbl_dangerous']
    })
  })

  it('matches prefixes across title, body and tags', () => {
    expect(
      repo
        .search({ text: 'ngin' })
        .map((i) => i.title)
        .sort()
    ).toEqual(['Restart nginx', 'Tail logs'])
    expect(repo.search({ text: 'web' }).map((i) => i.title)).toEqual(['Restart nginx'])
    expect(repo.search({ text: 'pg_dump' }).map((i) => i.title)).toEqual(['Backup database'])
  })

  it('ranks title matches above body matches', () => {
    repo.saveItem({ kind: 'command', folderId: null, title: 'nginx config test', body: 'nginx -t' })
    const titles = repo.search({ text: 'nginx' }).map((i) => i.title)
    expect(titles.indexOf('Tail logs')).toBeGreaterThan(titles.indexOf('Restart nginx'))
  })

  it('filters by label name, tag, kind, folder and favourites', () => {
    expect(repo.search({ labelNames: ['PROD'] }).map((i) => i.title)).toEqual(['Restart nginx'])
    expect(repo.search({ tagNames: ['logs'] }).map((i) => i.title)).toEqual(['Tail logs'])
    expect(repo.search({ kinds: ['script'] }).map((i) => i.title)).toEqual(['Backup database'])
    const ops = repo.folders()[0]
    expect(repo.search({ folderId: ops?.id }).map((i) => i.title)).toEqual(['Restart nginx'])
    expect(repo.search({ favoritesOnly: true })).toEqual([])
  })

  it('treats FTS syntax in user input as plain text', () => {
    expect(() => repo.search({ text: 'AND OR NOT ( ) * " NEAR' })).not.toThrow()
    expect(toFtsQuery('a"b c')).toBe('"a"* "b"* "c"*')
    expect(toFtsQuery('   ')).toBeNull()
  })

  it('updates the index when a label is renamed', () => {
    repo.saveLabel({ id: 'lbl_prod', name: 'production', color: 'red' })
    expect(repo.search({ text: 'production' }).map((i) => i.title)).toEqual(['Restart nginx'])
  })

  it('refuses duplicate label names', () => {
    expect(() => repo.saveLabel({ name: 'Prod', color: 'blue' })).toThrow(LibraryError)
  })
})

describe('encryption', () => {
  it('cannot read an encrypted database without the key', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const path = join(mkdtempSync(join(tmpdir(), 'myterm-')), 'lib.db')
    const enc = openDatabase(path, { key: 'correct horse' })
    new LibraryRepository(enc).saveItem({
      kind: 'command',
      folderId: null,
      title: 'secret',
      body: 'x'
    })
    enc.close()
    expect(() => openDatabase(path)).toThrow()
    const again = openDatabase(path, { key: 'correct horse' })
    expect(new LibraryRepository(again).snapshot().items).toHaveLength(1)
    again.close()
  })
})
