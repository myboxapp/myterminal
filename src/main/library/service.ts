import { randomUUID } from 'node:crypto'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { app, BrowserWindow, dialog, type IpcMainInvokeEvent } from 'electron'
import {
  LIBRARY_FILE_EXTENSION,
  MAX_IMPORT_BYTES,
  libraryToMarkdown,
  parseLibraryFile,
  type LibraryFile
} from '@shared/exchange'
import { UserFacingError } from '../errors'
import { openDatabase, type Db } from '../db/connection'
import { emit, handle } from '../ipc'
import { isTrustedSender } from '../security'
import { readShellHistory } from './history'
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

/** The open library, for other main-process services (SSH servers, known hosts). */
export function libraryRepository(): LibraryRepository {
  return repository()
}

export function libraryDb(): Db {
  repository()
  return db as Db
}

export function closeLibrary(): void {
  db?.close()
  db = null
  repo = null
}

/** Tells every window to refresh its copy of the library. */
export function changed(): void {
  const at = Date.now()
  for (const win of BrowserWindow.getAllWindows()) emit(win.webContents, 'library:changed', { at })
}

/** Files opened for import, waiting for the user to pick a mode. */
const pendingImports = new Map<string, { file: LibraryFile; fileName: string }>()

function ownerWindow(event: IpcMainInvokeEvent): BrowserWindow | undefined {
  return BrowserWindow.fromWebContents(event.sender) ?? undefined
}

function safeFileName(name: string): string {
  const printable = [...name].filter((ch) => ch.charCodeAt(0) >= 32).join('')
  return printable.replace(/[<>:"/\\|?*]+/g, '-').slice(0, 80) || 'library'
}

async function exportToFile(
  event: IpcMainInvokeEvent,
  folderId: string | null,
  format: 'mytermlib' | 'markdown'
) {
  const data = repository().exportLibrary(folderId)
  const folderName = folderId ? data.folders.find((f) => f.id === folderId)?.name : undefined
  const stem = safeFileName(
    folderName ? `myterminal-${folderName}` : `myterminal-library-${data.exportedAt.slice(0, 10)}`
  )
  const markdown = format === 'markdown'
  const options = {
    title: markdown ? 'Export cheat sheet' : 'Export library',
    defaultPath: join(
      app.getPath('documents'),
      `${stem}.${markdown ? 'md' : LIBRARY_FILE_EXTENSION}`
    ),
    filters: markdown
      ? [{ name: 'Markdown', extensions: ['md'] }]
      : [{ name: 'MyTerminal library', extensions: [LIBRARY_FILE_EXTENSION] }]
  }
  const win = ownerWindow(event)
  const choice = win
    ? await dialog.showSaveDialog(win, options)
    : await dialog.showSaveDialog(options)
  if (choice.canceled || !choice.filePath) return { saved: false, items: data.items.length }
  const content = markdown
    ? libraryToMarkdown(data, folderName ?? 'MyTerminal library')
    : `${JSON.stringify(data, null, 2)}\n`
  await writeFile(choice.filePath, content, 'utf8')
  return { saved: true, fileName: basename(choice.filePath), items: data.items.length }
}

async function openImport(event: IpcMainInvokeEvent) {
  const options = {
    title: 'Import library',
    properties: ['openFile' as const],
    filters: [
      { name: 'MyTerminal library', extensions: [LIBRARY_FILE_EXTENSION, 'json'] },
      { name: 'All files', extensions: ['*'] }
    ]
  }
  const win = ownerWindow(event)
  const choice = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options)
  const path = choice.filePaths[0]
  if (choice.canceled || !path) return null
  if ((await stat(path)).size > MAX_IMPORT_BYTES) {
    throw new UserFacingError('This file is too large to be a MyTerminal library export.')
  }
  let file: LibraryFile
  try {
    file = parseLibraryFile(await readFile(path, 'utf8'))
  } catch (error) {
    throw new UserFacingError(error instanceof Error ? error.message : String(error))
  }
  const fileName = basename(path)
  const token = randomUUID()
  pendingImports.clear() // only the latest file can be applied
  pendingImports.set(token, { file, fileName })
  const repo = repository()
  return {
    token,
    fileName,
    exportedAt: file.exportedAt,
    folders: file.folders.length,
    items: file.items.length,
    merge: repo.importLibrary(file, 'merge', { dryRun: true }),
    folder: repo.importLibrary(file, 'folder', { dryRun: true })
  }
}

export function registerLibraryHandlers(): void {
  handle(
    'library:export',
    ({ folderId, format }, event) => exportToFile(event, folderId, format),
    isTrustedSender
  )
  handle('library:importOpen', (_request, event) => openImport(event), isTrustedSender)
  handle(
    'library:importApply',
    ({ token, mode, folderName }) => {
      const pending = pendingImports.get(token)
      if (!pending) throw new UserFacingError('Open the file again to import it.')
      pendingImports.delete(token)
      const summary = repository().importLibrary(pending.file, mode, {
        folderName: folderName || pending.fileName.replace(/\.[^.]+$/, '')
      })
      changed()
      return summary
    },
    isTrustedSender
  )
  handle('library:readHistory', () => readShellHistory(), isTrustedSender)
  handle(
    'library:importCommands',
    ({ commands, folderId, newFolderName }) => {
      const result = repository().importCommands(
        commands,
        newFolderName ? { newFolderName } : { folderId: folderId ?? null }
      )
      changed()
      return result
    },
    isTrustedSender
  )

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
