import Database from 'better-sqlite3-multiple-ciphers'
import { beforeEach, describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/main/db/connection'
import { LATEST_VERSION, migrate } from '../../src/main/db/migrations'
import { LibraryError, LibraryRepository } from '../../src/main/library/repository'
import { libraryToMarkdown, parseLibraryFile } from '../../src/shared/exchange'
import { parseSearchQuery, promptBody } from '../../src/shared/library'
import { findPlaceholders } from '../../src/shared/placeholders'

let clock = 1_000
let repo: LibraryRepository
const newRepo = () => new LibraryRepository(openDatabase(':memory:'), () => ++clock)

beforeEach(() => {
  clock = 1_000
  repo = newRepo()
})

function saveWorkflow(target = repo) {
  return target.saveItem({
    kind: 'prompt',
    folderId: null,
    title: 'Check a server',
    body: '',
    tagNames: ['ops'],
    prompt: {
      connectionId: 'cli-codex',
      model: 'gpt-5',
      effort: 'high',
      newChat: true,
      steps: [
        { text: 'Check disk usage on {{server}}', pause: false },
        { text: '   ', pause: false },
        { text: 'Now clean up {{server}} logs older than {{days:7}} days', pause: true }
      ]
    }
  })
}

describe('saved AI prompts', () => {
  it('saves steps and model choice, dropping empty steps', () => {
    const item = saveWorkflow()
    expect(item.kind).toBe('prompt')
    expect(item.prompt).toEqual({
      connectionId: 'cli-codex',
      model: 'gpt-5',
      effort: 'high',
      newChat: true,
      steps: [
        { text: 'Check disk usage on {{server}}', pause: false },
        { text: 'Now clean up {{server}} logs older than {{days:7}} days', pause: true }
      ]
    })
    // The body is the steps' text, so search, previews and variables cover every step.
    expect(item.body).toBe(promptBody(item.prompt!.steps))
    expect(item.variables).toEqual(['server', 'days'])
    expect(item.steps).toBe(2)
    expect(repo.search({ text: 'logs' }).map((i) => i.id)).toEqual([item.id])
    expect(repo.search({ kinds: ['prompt'] })).toHaveLength(1)
    expect(parseSearchQuery('type:workflow disk').kinds).toEqual(['prompt'])
  })

  it('treats a prompt saved without steps as one step', () => {
    const item = repo.saveItem({
      kind: 'prompt',
      folderId: null,
      title: 'Explain',
      body: 'Explain the last error in {{@selection}}'
    })
    expect(item.prompt?.steps).toEqual([
      { text: 'Explain the last error in {{@selection}}', pause: false }
    ])
    expect(item.prompt?.connectionId).toBeNull()
    expect(item.steps).toBe(1)
    expect(findPlaceholders(item.body)).toEqual([])
  })

  it('refuses a prompt with no text', () => {
    expect(() =>
      repo.saveItem({
        kind: 'prompt',
        folderId: null,
        title: 'Empty',
        body: 'ignored',
        prompt: { steps: [{ text: ' ', pause: false }] }
      })
    ).toThrow(LibraryError)
  })

  it('forgets prompt settings when the item becomes another kind', () => {
    const item = saveWorkflow()
    const command = repo.saveItem({ ...item, kind: 'command', body: 'df -h', prompt: undefined })
    expect(command.prompt).toBeUndefined()
    expect(command.steps).toBe(0)
    expect(repo.getItem(item.id)?.body).toBe('df -h')
  })

  it('deletes prompt settings with the item', () => {
    const item = saveWorkflow()
    repo.deleteItem(item.id)
    expect(repo.promptSettings(item.id, '').steps).toEqual([{ text: '', pause: false }])
  })

  it('exports and imports prompts with their steps', () => {
    const item = saveWorkflow()
    const file = parseLibraryFile(JSON.stringify(repo.exportLibrary()))
    expect(file.items[0]?.prompt?.steps).toHaveLength(2)

    const other = newRepo()
    expect(other.importLibrary(file, 'merge').itemsAdded).toBe(1)
    expect(other.getItem(item.id)?.prompt).toEqual(item.prompt)

    // Same file again: nothing to do. A newer copy with other steps updates it.
    expect(other.importLibrary(file, 'merge')).toMatchObject({ itemsAdded: 0, itemsSkipped: 1 })
    const changed = structuredClone(file)
    const first = changed.items[0]!
    first.updatedAt += 10
    first.prompt!.steps[1]!.pause = false
    expect(other.importLibrary(changed, 'merge').itemsUpdated).toBe(1)
    expect(other.getItem(item.id)?.prompt?.steps[1]?.pause).toBe(false)
  })

  it('repairs an imported prompt without settings, and drops settings on other kinds', () => {
    const file = parseLibraryFile(
      JSON.stringify({
        format: 'shellcraft',
        version: 1,
        exportedAt: '2026-12-12T00:00:00Z',
        folders: [],
        labels: [],
        tags: [],
        items: [
          {
            id: 'itm_p',
            kind: 'prompt',
            folderId: null,
            title: 'Bare prompt',
            body: 'Summarise {{@clipboard}}',
            createdAt: 1,
            updatedAt: 1
          },
          {
            id: 'itm_c',
            kind: 'command',
            folderId: null,
            title: 'Cmd',
            body: 'ls',
            createdAt: 1,
            updatedAt: 1,
            prompt: { steps: [{ text: 'x' }] }
          }
        ]
      })
    )
    expect(file.items[0]?.prompt?.steps).toEqual([
      { text: 'Summarise {{@clipboard}}', pause: false }
    ])
    expect(file.items[1]?.prompt).toBeUndefined()
    repo.importLibrary(file, 'merge')
    expect(repo.getItem('itm_p')?.prompt?.steps).toHaveLength(1)
  })

  it('lists workflow steps in the Markdown cheat sheet', () => {
    saveWorkflow()
    const md = libraryToMarkdown(repo.exportLibrary())
    expect(md).toContain('AI workflow')
    expect(md).toContain('Step 2 (waits for Continue)')
    expect(md).toContain('```text\nCheck disk usage on {{server}}\n```')
  })

  it('migrates a version 4 library and then accepts prompts', () => {
    const raw = new Database(':memory:')
    raw.pragma('foreign_keys = ON')
    migrate(raw, 4)
    raw
      .prepare(
        `INSERT INTO items (id, kind, folder_id, title, body, created_at, updated_at)
         VALUES ('itm_1', 'server', NULL, 'Box', 'root@box', 1, 1)`
      )
      .run()
    raw
      .prepare("INSERT INTO servers (item_id, host, username) VALUES ('itm_1', 'box', 'root')")
      .run()
    raw.prepare("INSERT INTO item_labels (item_id, label_id) VALUES ('itm_1', 'lbl_prod')").run()
    migrate(raw)
    expect(raw.pragma('user_version', { simple: true })).toBe(LATEST_VERSION)
    const migrated = new LibraryRepository(raw)
    expect(migrated.getServer('itm_1')?.settings.host).toBe('box')
    expect(migrated.getItem('itm_1')?.labelIds).toEqual(['lbl_prod'])
    const prompt = saveWorkflow(migrated)
    expect(migrated.getItem(prompt.id)?.steps).toBe(2)
    // Deleting still cascades to the server row (the foreign key survived the rebuild).
    migrated.deleteItem('itm_1')
    expect(raw.prepare('SELECT COUNT(*) AS n FROM servers').get()).toEqual({ n: 0 })
  })
})
