import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/main/db/connection'
import { LibraryRepository } from '../../src/main/library/repository'
import {
  parseBashHistory,
  parsePowerShellHistory,
  parseZshHistory,
  summariseHistory
} from '../../src/main/library/history'
import { libraryToMarkdown, parseLibraryFile, type LibraryFile } from '../../src/shared/exchange'

let clock = 1_000
const newRepo = () => new LibraryRepository(openDatabase(':memory:'), () => ++clock)
let source: LibraryRepository

/** A small library: Ops/Web with two items, one root item, a custom label and tags. */
function seed(repo: LibraryRepository) {
  const ops = repo.saveFolder({ name: 'Ops', parentId: null })
  const web = repo.saveFolder({ name: 'Web', parentId: ops.id })
  const urgent = repo.saveLabel({ name: 'urgent', color: 'orange' })
  const restart = repo.saveItem({
    kind: 'command',
    folderId: web.id,
    title: 'Restart nginx',
    body: 'sudo systemctl restart nginx',
    labelIds: ['lbl_prod', urgent.id],
    tagNames: ['nginx']
  })
  const backup = repo.saveItem({
    kind: 'script',
    folderId: ops.id,
    title: 'Backup',
    body: 'pg_dump app > backup.sql',
    language: 'bash',
    isFavorite: true,
    tagNames: ['postgres']
  })
  const root = repo.saveItem({ kind: 'snippet', folderId: null, title: 'Uptime', body: 'uptime' })
  return { ops, web, urgent, restart, backup, root }
}

const roundTrip = (file: LibraryFile) => parseLibraryFile(JSON.stringify(file))

beforeEach(() => {
  clock = 1_000
  source = newRepo()
})

describe('export', () => {
  it('exports the whole library with labels and tags by name', () => {
    seed(source)
    const file = source.exportLibrary()
    expect(file).toMatchObject({ format: 'shelltron', version: 1, app: 'Shelltron' })
    expect(file.folders.map((f) => f.name).sort()).toEqual(['Ops', 'Web'])
    expect(file.items).toHaveLength(3)
    expect(file.items.find((i) => i.title === 'Restart nginx')).toMatchObject({
      labels: ['prod', 'urgent'],
      tags: ['nginx']
    })
    expect(file.labels.map((l) => l.name)).toContain('dangerous')
    expect(roundTrip(file)).toEqual(file)
  })

  it('exports one folder as a new top level, with only the labels it uses', () => {
    const { web } = seed(source)
    const file = source.exportLibrary(web.id)
    expect(file.folders).toEqual([{ id: web.id, parentId: null, name: 'Web' }])
    expect(file.items.map((i) => i.title)).toEqual(['Restart nginx'])
    expect(file.labels.map((l) => l.name).sort()).toEqual(['prod', 'urgent'])
    expect(file.tags).toEqual([{ name: 'nginx', color: expect.any(String) }])
  })
})

describe('import', () => {
  it('merges into an empty library, keeping structure, labels and tags', () => {
    seed(source)
    const target = newRepo()
    const summary = target.importLibrary(roundTrip(source.exportLibrary()), 'merge')
    expect(summary).toEqual({
      foldersAdded: 2,
      itemsAdded: 3,
      itemsUpdated: 0,
      itemsSkipped: 0,
      labelsAdded: 1
    })
    const nginx = target.search({ text: 'nginx' })[0]
    expect(nginx?.labelIds.length).toBe(2)
    expect(target.labels().find((l) => l.name === 'urgent')?.color).toBe('orange')
    expect(target.search({ tagNames: ['postgres'] })).toHaveLength(1)
    expect(
      target
        .exportLibrary()
        .items.map((i) => i.id)
        .sort()
    ).toEqual(
      source
        .exportLibrary()
        .items.map((i) => i.id)
        .sort()
    )
  })

  it('skips unchanged items and updates newer ones on a second merge', () => {
    const { restart } = seed(source)
    const target = newRepo()
    target.importLibrary(source.exportLibrary(), 'merge')
    expect(target.importLibrary(source.exportLibrary(), 'merge')).toMatchObject({
      foldersAdded: 0,
      itemsAdded: 0,
      itemsUpdated: 0,
      itemsSkipped: 3
    })

    source.saveItem({ ...restart, body: 'sudo systemctl reload nginx', tagNames: ['nginx'] })
    expect(target.importLibrary(source.exportLibrary(), 'merge')).toMatchObject({
      itemsUpdated: 1,
      itemsSkipped: 2
    })
    expect(target.getItem(restart.id)?.body).toBe('sudo systemctl reload nginx')
  })

  it('keeps the local copy when it is newer than the file', () => {
    const { restart } = seed(source)
    const target = newRepo()
    const file = source.exportLibrary()
    target.importLibrary(file, 'merge')
    const local = target.getItem(restart.id)!
    target.saveItem({ ...local, body: 'local edit', tagNames: ['nginx'] })
    expect(target.importLibrary(file, 'merge').itemsSkipped).toBe(3)
    expect(target.getItem(restart.id)?.body).toBe('local edit')
  })

  it('matches folders by name and items by title when IDs differ', () => {
    seed(source)
    const target = newRepo()
    const ops = target.saveFolder({ name: 'ops', parentId: null })
    target.saveItem({
      kind: 'script',
      folderId: ops.id,
      title: 'backup',
      body: 'old',
      language: 'bash'
    })
    const summary = target.importLibrary(source.exportLibrary(), 'merge')
    expect(summary.foldersAdded).toBe(1) // only Web
    // The local "backup" is newer than the file's copy, so it is matched and kept.
    expect(summary).toMatchObject({ itemsAdded: 2, itemsSkipped: 1 })
    expect(target.folders().filter((f) => f.name.toLowerCase() === 'ops')).toHaveLength(1)
  })

  it('imports as copies into a new folder', () => {
    seed(source)
    const file = source.exportLibrary()
    const summary = source.importLibrary(file, 'folder', { folderName: 'From laptop' })
    expect(summary).toMatchObject({ foldersAdded: 3, itemsAdded: 3, itemsSkipped: 0 })
    const imported = source.folders().find((f) => f.name === 'From laptop')!
    expect(imported.parentId).toBeNull()
    expect(source.search({ folderId: imported.id })).toHaveLength(3)
    expect(source.snapshot().items).toHaveLength(6)
  })

  it('changes nothing on a dry run', () => {
    seed(source)
    const target = newRepo()
    const summary = target.importLibrary(source.exportLibrary(), 'merge', { dryRun: true })
    expect(summary.itemsAdded).toBe(3)
    expect(target.snapshot()).toMatchObject({ folders: [], items: [], tags: [] })
    expect(target.labels()).toHaveLength(4)
    expect(target.search({ text: 'nginx' })).toHaveLength(0)
  })
})

describe('parseLibraryFile', () => {
  it('rejects other files with a readable message', () => {
    expect(() => parseLibraryFile('not json')).toThrow(/not valid JSON/)
    expect(() => parseLibraryFile('{"hello":1}')).toThrow(/not a Shelltron library/)
    expect(() => parseLibraryFile('{"format":"shelltron","version":9}')).toThrow(/version 9/)
    expect(() =>
      parseLibraryFile(
        JSON.stringify({
          format: 'shelltron',
          version: 1,
          exportedAt: '',
          folders: [],
          labels: [],
          tags: [],
          items: [{ id: 'x' }]
        })
      )
    ).toThrow(/damaged/)
  })

  it('still reads .shellcraft exports made before the rename', () => {
    const old = { ...source.exportLibrary(), format: 'shellcraft', app: 'ShellCraft' }
    const file = parseLibraryFile(JSON.stringify(old))
    expect(file.format).toBe('shellcraft')
    expect(file.items).toHaveLength(old.items.length)
  })

  it('still reads .mytermlib exports made before the rename', () => {
    seed(source)
    const legacy = { ...source.exportLibrary(), format: 'mytermlib', app: 'MyTerminal' }
    const file = parseLibraryFile(JSON.stringify(legacy))
    expect(file.format).toBe('mytermlib')
    expect(file.items).toHaveLength(3)
  })

  it('repairs dangling references and folder cycles', () => {
    const file = parseLibraryFile(
      JSON.stringify({
        format: 'mytermlib',
        version: 1,
        exportedAt: '2026-12-06T00:00:00.000Z',
        folders: [
          { id: 'a', parentId: 'b', name: 'A' },
          { id: 'b', parentId: 'a', name: 'B' },
          { id: 'c', parentId: 'missing', name: 'C' }
        ],
        labels: [],
        tags: [],
        items: [
          {
            id: 'i1',
            kind: 'command',
            folderId: 'gone',
            title: 'x',
            body: 'x',
            language: 'bash',
            createdAt: 1,
            updatedAt: 1
          },
          {
            id: 'i1',
            kind: 'command',
            folderId: null,
            title: 'dup',
            body: 'y',
            createdAt: 1,
            updatedAt: 1
          }
        ]
      })
    )
    expect(file.folders.find((f) => f.id === 'c')?.parentId).toBeNull()
    expect(file.folders.filter((f) => f.parentId === null).length).toBeGreaterThanOrEqual(2)
    expect(file.items).toEqual([
      expect.objectContaining({ id: 'i1', folderId: null, language: null })
    ])
    expect(newRepo().importLibrary(file, 'merge').foldersAdded).toBe(3)
  })
})

describe('variables in exports', () => {
  const body = 'deploy {{env|dev|prod}} --user {{user:root}} --token {{*token}} {{{{raw}} {{@date}}'

  it('keep every variable form through export and import, including legacy files', () => {
    const item = source.saveItem({ kind: 'command', folderId: null, title: 'Deploy', body })
    const file = source.exportLibrary()
    const target = newRepo()
    target.importLibrary(roundTrip(file), 'merge')
    expect(target.getItem(item.id)?.body).toBe(body)
    expect(target.snapshot().items.find((i) => i.id === item.id)?.variables).toEqual([
      'env',
      'user',
      'token'
    ])

    // Files from before the rename (.mytermlib) carry variables the same way.
    const legacy = newRepo()
    legacy.importLibrary(roundTrip({ ...file, format: 'mytermlib' }), 'merge')
    expect(legacy.getItem(item.id)?.body).toBe(body)
  })

  it('are listed in the Markdown cheat sheet', () => {
    source.saveItem({ kind: 'command', folderId: null, title: 'Deploy', body })
    expect(libraryToMarkdown(source.exportLibrary())).toContain(
      'Variables: `env` (one of `dev`, `prod`), `user` (default `root`), `token` (secret), `@date` (automatic)'
    )
  })
})

describe('libraryToMarkdown', () => {
  it('groups items under folder headings with fenced code', () => {
    seed(source)
    source.saveItem({ kind: 'snippet', folderId: null, title: 'Fence `test`', body: 'echo ```' })
    const md = libraryToMarkdown(source.exportLibrary())
    expect(md).toMatch(/^# Shelltron library\n/)
    expect(md).toContain('## Ops')
    expect(md).toContain('### Web')
    expect(md).toContain('#### Restart nginx')
    expect(md).toContain('`prod` · `urgent` · `#nginx`')
    expect(md).toContain('```bash\npg_dump app > backup.sql\n```')
    expect(md).toContain('## Fence \\`test\\`')
    expect(md).toContain('````sh\necho ```\n````')
  })
})

describe('shell history', () => {
  it('parses bash, zsh and PowerShell history formats', () => {
    expect(parseBashHistory('ls -la\n#1700000000\ngit log\n\n')).toEqual(['ls -la', 'git log'])
    expect(
      parseZshHistory(
        ': 1700000000:0;echo one\n: 1700000001:0;for i in 1 2; do\\\necho $i\\\ndone\nplain\n'
      )
    ).toEqual(['echo one', 'for i in 1 2; do\necho $i\ndone', 'plain'])
    expect(parsePowerShellHistory('Get-Process\nGet-ChildItem `\n  -Recurse\n')).toEqual([
      'Get-Process',
      'Get-ChildItem `\n  -Recurse'
    ])
  })

  it('lists distinct commands, most recent first, without trivial ones', () => {
    const entries = summariseHistory(['git pull', 'ls', 'make', 'git pull', 'clear'], 'bash')
    expect(entries).toEqual([
      { command: 'git pull', shell: 'bash', count: 2 },
      { command: 'make', shell: 'bash', count: 1 }
    ])
  })

  it('saves history lines as commands, skipping ones already saved', () => {
    source.saveItem({ kind: 'command', folderId: null, title: 'pull', body: 'git pull' })
    const result = source.importCommands(['git pull', 'make test', 'make test', '  '], {
      newFolderName: 'Shell history'
    })
    expect(result).toMatchObject({ added: 1, skipped: 3 })
    const folder = source.folders().find((f) => f.name === 'Shell history')!
    expect(result.folderId).toBe(folder.id)
    expect(source.search({ text: 'make' })[0]).toMatchObject({
      title: 'make test',
      kind: 'command'
    })
  })
})
