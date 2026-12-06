import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { openDatabase, type Db } from '../db/connection'
import { emit, handle } from '../ipc'
import { isTrustedSender } from '../security'
import { LibraryRepository } from './repository'

let db: Db | null = null
let repo: LibraryRepository | null = null

export function libraryPath(): string {
  return join(app.getPath('userData'), 'myterminal.db')
}

function repository(): LibraryRepository {
  if (!repo) {
    db = openDatabase(libraryPath())
    repo = new LibraryRepository(db)
  }
  return repo
}

export function closeLibrary(): void {
  db?.close()
  db = null
  repo = null
}

/** Tells every window to refresh its copy of the library. */
function changed(): void {
  const at = Date.now()
  for (const win of BrowserWindow.getAllWindows()) emit(win.webContents, 'library:changed', { at })
}

export function registerLibraryHandlers(): void {
  handle('library:snapshot', () => repository().snapshot(), isTrustedSender)
  handle('library:search', (request) => repository().search(request), isTrustedSender)
  handle('library:getItem', ({ id }) => repository().getItem(id), isTrustedSender)

  handle(
    'library:saveItem',
    (input) => {
      const item = repository().saveItem(input)
      changed()
      return item
    },
    isTrustedSender
  )
  handle(
    'library:deleteItem',
    ({ id }) => {
      const deleted = repository().deleteItem(id)
      changed()
      return { deleted }
    },
    isTrustedSender
  )
  handle(
    'library:moveItem',
    ({ id, folderId }) => {
      repository().moveItem(id, folderId)
      changed()
      return { moved: true }
    },
    isTrustedSender
  )
  handle(
    'library:setFavorite',
    ({ id, value }) => {
      repository().setFavorite(id, value)
      changed()
      return { updated: true }
    },
    isTrustedSender
  )
  handle(
    'library:markUsed',
    ({ id }) => {
      repository().markUsed(id)
      return { updated: true }
    },
    isTrustedSender
  )
  handle(
    'library:saveFolder',
    (input) => {
      const folder = repository().saveFolder(input)
      changed()
      return folder
    },
    isTrustedSender
  )
  handle(
    'library:deleteFolder',
    ({ id }) => {
      const deleted = repository().deleteFolder(id)
      changed()
      return { deleted }
    },
    isTrustedSender
  )
  handle(
    'library:saveLabel',
    (input) => {
      const label = repository().saveLabel(input)
      changed()
      return label
    },
    isTrustedSender
  )
  handle(
    'library:deleteLabel',
    ({ id }) => {
      const deleted = repository().deleteLabel(id)
      changed()
      return { deleted }
    },
    isTrustedSender
  )
  handle(
    'library:saveTag',
    (input) => {
      const tag = repository().saveTag(input)
      changed()
      return tag
    },
    isTrustedSender
  )
  handle(
    'library:deleteTag',
    ({ id }) => {
      const deleted = repository().deleteTag(id)
      changed()
      return { deleted }
    },
    isTrustedSender
  )
}
