import { randomBytes } from 'node:crypto'
import type { Db } from '../db/connection'
import { UserFacingError } from '../errors'
import {
  defaultTagColor,
  folderInputSchema,
  itemInputSchema,
  labelInputSchema,
  searchRequestSchema,
  tagInputSchema,
  type BadgeColor,
  type Folder,
  type Item,
  type ItemInput,
  type ItemKind,
  type ItemSummary,
  type Label,
  type LibrarySnapshot,
  type ScriptLanguage,
  type SearchRequest,
  type Tag
} from '@shared/library'
import type { z } from 'zod'
import type { ImportMode, ImportSummary, LibraryFile } from '@shared/exchange'

export function newId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString('base64url')}`
}

interface ItemRow {
  id: string
  kind: ItemKind
  folder_id: string | null
  title: string
  body: string
  description: string
  language: ScriptLanguage | null
  is_favorite: number
  use_count: number
  last_used_at: number | null
  sort_order: number
  created_at: number
  updated_at: number
}

const PREVIEW_LENGTH = 160

function preview(body: string): string {
  const flat = body.replace(/\s+/g, ' ').trim()
  return flat.length > PREVIEW_LENGTH ? `${flat.slice(0, PREVIEW_LENGTH - 1)}…` : flat
}

/**
 * Turns free text into an FTS5 query: every word must match, each as a prefix.
 * Words are quoted so FTS syntax characters typed by the user are inert.
 */
export function toFtsQuery(text: string): string | null {
  const words = text
    .split(/[\s"]+/)
    .map((w) => w.trim())
    .filter(Boolean)
    .slice(0, 16)
  if (words.length === 0) return null
  return words.map((w) => `"${w.replaceAll('"', '')}"*`).join(' ')
}

export class LibraryError extends UserFacingError {}

/** Thrown inside a transaction to roll back a dry-run import after counting. */
class DryRun extends Error {
  constructor(readonly summary: ImportSummary) {
    super('dry run')
  }
}

export interface ImportOptions {
  /** Count what would change, then roll back. */
  dryRun?: boolean
  /** Name of the new top-level folder in `folder` mode. */
  folderName?: string
}

/** All library reads and writes. Synchronous: better-sqlite3 is fast and single-threaded. */
export class LibraryRepository {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now
  ) {}

  // ---- reads -----------------------------------------------------------------

  snapshot(): LibrarySnapshot {
    const rows = this.db
      .prepare('SELECT * FROM items ORDER BY sort_order, title COLLATE NOCASE')
      .all() as ItemRow[]
    return {
      folders: this.folders(),
      labels: this.labels(),
      tags: this.tags(),
      items: this.summaries(rows)
    }
  }

  folders(): Folder[] {
    return (
      this.db
        .prepare(
          'SELECT id, parent_id, name, sort_order FROM folders ORDER BY sort_order, name COLLATE NOCASE'
        )
        .all() as { id: string; parent_id: string | null; name: string; sort_order: number }[]
    ).map((r) => ({ id: r.id, parentId: r.parent_id, name: r.name, sortOrder: r.sort_order }))
  }

  labels(): Label[] {
    return (
      this.db.prepare('SELECT * FROM labels ORDER BY sort_order, name COLLATE NOCASE').all() as {
        id: string
        name: string
        color: BadgeColor
        sort_order: number
      }[]
    ).map((r) => ({ id: r.id, name: r.name, color: r.color, sortOrder: r.sort_order }))
  }

  tags(): Tag[] {
    return this.db
      .prepare('SELECT id, name, color FROM tags ORDER BY name COLLATE NOCASE')
      .all() as Tag[]
  }

  getItem(id: string): Item | null {
    const row = this.db.prepare('SELECT * FROM items WHERE id = ?').get(id) as ItemRow | undefined
    if (!row) return null
    const [summary] = this.summaries([row])
    return {
      ...(summary as ItemSummary),
      body: row.body,
      description: row.description,
      lastUsedAt: row.last_used_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }
  }

  private summaries(rows: ItemRow[]): ItemSummary[] {
    if (rows.length === 0) return []
    const labelMap = new Map<string, string[]>()
    const tagMap = new Map<string, string[]>()
    for (const r of this.db.prepare('SELECT item_id, label_id FROM item_labels').all() as {
      item_id: string
      label_id: string
    }[]) {
      labelMap.set(r.item_id, [...(labelMap.get(r.item_id) ?? []), r.label_id])
    }
    for (const r of this.db.prepare('SELECT item_id, tag_id FROM item_tags').all() as {
      item_id: string
      tag_id: string
    }[]) {
      tagMap.set(r.item_id, [...(tagMap.get(r.item_id) ?? []), r.tag_id])
    }
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      folderId: r.folder_id,
      title: r.title,
      preview: preview(r.body),
      language: r.language,
      isFavorite: r.is_favorite === 1,
      useCount: r.use_count,
      labelIds: labelMap.get(r.id) ?? [],
      tagIds: tagMap.get(r.id) ?? [],
      sortOrder: r.sort_order
    }))
  }

  search(request: SearchRequest): ItemSummary[] {
    const q = searchRequestSchema.parse(request)
    const where: string[] = []
    const params: unknown[] = []
    const fts = toFtsQuery(q.text)

    let from = 'items i'
    let order = 'i.is_favorite DESC, i.last_used_at DESC NULLS LAST, i.title COLLATE NOCASE'
    if (fts) {
      from = 'item_search s JOIN items i ON i.id = s.item_id'
      where.push('item_search MATCH ?')
      params.push(fts)
      // bm25: lower is better. Favourites and frequently used items get a nudge.
      order =
        'bm25(item_search, 0, 10.0, 3.0, 1.0, 4.0, 4.0) - i.is_favorite * 1.5 - (i.use_count * 1.0 / (i.use_count + 5)) ASC'
    }
    if (q.kinds.length) {
      where.push(`i.kind IN (${q.kinds.map(() => '?').join(',')})`)
      params.push(...q.kinds)
    }
    if (q.favoritesOnly) where.push('i.is_favorite = 1')
    if (q.folderId !== undefined) {
      if (q.folderId === null) where.push('i.folder_id IS NULL')
      else {
        // The folder and everything beneath it.
        where.push(`i.folder_id IN (
          WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id)
          SELECT id FROM sub)`)
        params.push(q.folderId)
      }
    }
    for (const labelId of q.labelIds) {
      where.push(
        'EXISTS (SELECT 1 FROM item_labels il WHERE il.item_id = i.id AND il.label_id = ?)'
      )
      params.push(labelId)
    }
    for (const labelName of q.labelNames) {
      where.push(`EXISTS (SELECT 1 FROM item_labels il JOIN labels l ON l.id = il.label_id
                  WHERE il.item_id = i.id AND l.name = ? COLLATE NOCASE)`)
      params.push(labelName)
    }
    for (const tagName of q.tagNames) {
      where.push(`EXISTS (SELECT 1 FROM item_tags it JOIN tags t ON t.id = it.tag_id
                  WHERE it.item_id = i.id AND t.name = ? COLLATE NOCASE)`)
      params.push(tagName)
    }

    const sql = `SELECT i.* FROM ${from} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
                 ORDER BY ${order} LIMIT ?`
    params.push(q.limit)
    const rows = this.db.prepare(sql).all(...params) as ItemRow[]
    return this.summaries(rows)
  }

  // ---- items -----------------------------------------------------------------

  saveItem(input: ItemInput): Item {
    const data = itemInputSchema.parse(input)
    const now = this.now()
    const id = data.id ?? newId('itm')

    this.db.transaction(() => {
      if (data.folderId) this.requireFolder(data.folderId)
      const exists = this.db.prepare('SELECT 1 FROM items WHERE id = ?').get(id)
      const language = data.kind === 'script' ? data.language : null
      if (exists) {
        this.db
          .prepare(
            `UPDATE items SET kind = ?, folder_id = ?, title = ?, body = ?, description = ?,
             language = ?, is_favorite = ?, updated_at = ? WHERE id = ?`
          )
          .run(
            data.kind,
            data.folderId,
            data.title,
            data.body,
            data.description,
            language,
            data.isFavorite ? 1 : 0,
            now,
            id
          )
      } else {
        this.db
          .prepare(
            `INSERT INTO items (id, kind, folder_id, title, body, description, language, is_favorite,
             sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM items), ?, ?)`
          )
          .run(
            id,
            data.kind,
            data.folderId,
            data.title,
            data.body,
            data.description,
            language,
            data.isFavorite ? 1 : 0,
            now,
            now
          )
      }

      this.setLabelsAndTags(id, data.labelIds, data.tagNames)
      this.pruneUnusedTags()
      this.reindex(id)
    })()

    return this.getItem(id) as Item
  }

  private setLabelsAndTags(
    id: string,
    labelIds: string[],
    tagNames: string[],
    tagColors?: Map<string, BadgeColor>
  ): void {
    this.db.prepare('DELETE FROM item_labels WHERE item_id = ?').run(id)
    const addLabel = this.db.prepare(
      'INSERT OR IGNORE INTO item_labels (item_id, label_id) SELECT ?, id FROM labels WHERE id = ?'
    )
    for (const labelId of labelIds) addLabel.run(id, labelId)

    this.db.prepare('DELETE FROM item_tags WHERE item_id = ?').run(id)
    const addTag = this.db.prepare(
      'INSERT OR IGNORE INTO item_tags (item_id, tag_id) VALUES (?, ?)'
    )
    for (const tagName of tagNames) {
      addTag.run(id, this.ensureTag(tagName, tagColors?.get(tagName.toLowerCase())))
    }
  }

  deleteItem(id: string): boolean {
    return this.db.transaction(() => {
      const changes = this.db.prepare('DELETE FROM items WHERE id = ?').run(id).changes
      this.db.prepare('DELETE FROM item_search WHERE item_id = ?').run(id)
      this.pruneUnusedTags()
      return changes > 0
    })()
  }

  moveItem(id: string, folderId: string | null): void {
    if (folderId) this.requireFolder(folderId)
    this.db
      .prepare('UPDATE items SET folder_id = ?, updated_at = ? WHERE id = ?')
      .run(folderId, this.now(), id)
  }

  setFavorite(id: string, value: boolean): void {
    this.db.prepare('UPDATE items SET is_favorite = ? WHERE id = ?').run(value ? 1 : 0, id)
  }

  markUsed(id: string): void {
    this.db
      .prepare('UPDATE items SET use_count = use_count + 1, last_used_at = ? WHERE id = ?')
      .run(this.now(), id)
  }

  // ---- folders ---------------------------------------------------------------

  saveFolder(input: z.input<typeof folderInputSchema>): Folder {
    const data = folderInputSchema.parse(input)
    const now = this.now()
    const id = data.id ?? newId('fld')
    this.db.transaction(() => {
      if (data.parentId) {
        this.requireFolder(data.parentId)
        if (data.id && this.isDescendant(data.parentId, data.id)) {
          throw new LibraryError('A folder cannot be moved inside itself')
        }
      }
      const exists = this.db.prepare('SELECT 1 FROM folders WHERE id = ?').get(id)
      if (exists) {
        this.db
          .prepare('UPDATE folders SET name = ?, parent_id = ?, updated_at = ? WHERE id = ?')
          .run(data.name, data.parentId, now, id)
      } else {
        this.db
          .prepare(
            `INSERT INTO folders (id, parent_id, name, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM folders), ?, ?)`
          )
          .run(id, data.parentId, data.name, now, now)
      }
    })()
    return this.folders().find((f) => f.id === id) as Folder
  }

  /** Deletes a folder with everything in it, like deleting a bookmarks folder. */
  deleteFolder(id: string): boolean {
    return this.db.transaction(() => {
      const ids = (
        this.db
          .prepare(
            `WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id)
             SELECT i.id FROM items i WHERE i.folder_id IN (SELECT id FROM sub)`
          )
          .all(id) as { id: string }[]
      ).map((r) => r.id)
      const changes = this.db.prepare('DELETE FROM folders WHERE id = ?').run(id).changes
      const unindex = this.db.prepare('DELETE FROM item_search WHERE item_id = ?')
      ids.forEach((itemId) => unindex.run(itemId))
      this.pruneUnusedTags()
      return changes > 0
    })()
  }

  private requireFolder(id: string): void {
    if (!this.db.prepare('SELECT 1 FROM folders WHERE id = ?').get(id)) {
      throw new LibraryError('Folder not found')
    }
  }

  /** True when `candidate` is `ancestor` or sits somewhere beneath it. */
  private isDescendant(candidate: string, ancestor: string): boolean {
    const row = this.db
      .prepare(
        `WITH RECURSIVE up(id, parent_id) AS (
           SELECT id, parent_id FROM folders WHERE id = ?
           UNION ALL SELECT f.id, f.parent_id FROM folders f JOIN up ON f.id = up.parent_id)
         SELECT 1 FROM up WHERE id = ?`
      )
      .get(candidate, ancestor)
    return row !== undefined
  }

  // ---- labels and tags -------------------------------------------------------

  saveLabel(input: z.input<typeof labelInputSchema>): Label {
    const data = labelInputSchema.parse(input)
    const id = data.id ?? newId('lbl')
    try {
      this.db.transaction(() => {
        const exists = this.db.prepare('SELECT 1 FROM labels WHERE id = ?').get(id)
        if (exists) {
          this.db
            .prepare('UPDATE labels SET name = ?, color = ? WHERE id = ?')
            .run(data.name, data.color, id)
        } else {
          this.db
            .prepare(
              `INSERT INTO labels (id, name, color, sort_order)
               VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM labels))`
            )
            .run(id, data.name, data.color)
        }
        this.reindexWhere('SELECT item_id FROM item_labels WHERE label_id = ?', id)
      })()
    } catch (error) {
      if (String(error).includes('UNIQUE'))
        throw new LibraryError(`A label named "${data.name}" already exists`)
      throw error
    }
    return this.labels().find((l) => l.id === id) as Label
  }

  deleteLabel(id: string): boolean {
    return this.db.transaction(() => {
      const items = this.db
        .prepare('SELECT item_id FROM item_labels WHERE label_id = ?')
        .all(id) as {
        item_id: string
      }[]
      const changes = this.db.prepare('DELETE FROM labels WHERE id = ?').run(id).changes
      items.forEach((r) => this.reindex(r.item_id))
      return changes > 0
    })()
  }

  saveTag(input: z.input<typeof tagInputSchema>): Tag {
    const data = tagInputSchema.parse(input)
    try {
      this.db.transaction(() => {
        if (data.name)
          this.db.prepare('UPDATE tags SET name = ? WHERE id = ?').run(data.name, data.id)
        this.db.prepare('UPDATE tags SET color = ? WHERE id = ?').run(data.color, data.id)
        this.reindexWhere('SELECT item_id FROM item_tags WHERE tag_id = ?', data.id)
      })()
    } catch (error) {
      if (String(error).includes('UNIQUE'))
        throw new LibraryError(`A tag named "${data.name}" already exists`)
      throw error
    }
    const tag = this.tags().find((t) => t.id === data.id)
    if (!tag) throw new LibraryError('Tag not found')
    return tag
  }

  deleteTag(id: string): boolean {
    return this.db.transaction(() => {
      const items = this.db.prepare('SELECT item_id FROM item_tags WHERE tag_id = ?').all(id) as {
        item_id: string
      }[]
      const changes = this.db.prepare('DELETE FROM tags WHERE id = ?').run(id).changes
      items.forEach((r) => this.reindex(r.item_id))
      return changes > 0
    })()
  }

  private ensureTag(name: string, color?: BadgeColor): string {
    const existing = this.db
      .prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE')
      .get(name) as { id: string } | undefined
    if (existing) return existing.id
    const id = newId('tag')
    this.db
      .prepare('INSERT INTO tags (id, name, color) VALUES (?, ?, ?)')
      .run(id, name, color ?? defaultTagColor(name))
    return id
  }

  /** Tags are free-form: one that no item uses any more disappears. */
  private pruneUnusedTags(): void {
    this.db
      .prepare('DELETE FROM tags WHERE id NOT IN (SELECT DISTINCT tag_id FROM item_tags)')
      .run()
  }

  // ---- export and import -------------------------------------------------------

  /** The whole library, or one folder and everything beneath it, as a `.mytermlib` file. */
  exportLibrary(folderId: string | null = null): LibraryFile {
    let folderRows = this.db
      .prepare('SELECT id, parent_id, name FROM folders ORDER BY sort_order, name COLLATE NOCASE')
      .all() as { id: string; parent_id: string | null; name: string }[]
    let itemRows = this.db
      .prepare('SELECT * FROM items ORDER BY sort_order, title COLLATE NOCASE')
      .all() as ItemRow[]

    if (folderId) {
      this.requireFolder(folderId)
      const inside = new Set(
        (
          this.db
            .prepare(
              `WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT f.id FROM folders f JOIN sub ON f.parent_id = sub.id)
               SELECT id FROM sub`
            )
            .all(folderId) as { id: string }[]
        ).map((r) => r.id)
      )
      folderRows = folderRows
        .filter((f) => inside.has(f.id))
        .map((f) => (f.id === folderId ? { ...f, parent_id: null } : f))
      itemRows = itemRows.filter((i) => i.folder_id !== null && inside.has(i.folder_id))
    }

    const labelNames = new Map(this.labels().map((l) => [l.id, l]))
    const tagNames = new Map(this.tags().map((t) => [t.id, t]))
    const summaries = new Map(this.summaries(itemRows).map((s) => [s.id, s]))
    const usedLabels = new Set<string>()
    const usedTags = new Set<string>()

    const items = itemRows.map((row) => {
      const summary = summaries.get(row.id) as ItemSummary
      summary.labelIds.forEach((id) => usedLabels.add(id))
      summary.tagIds.forEach((id) => usedTags.add(id))
      return {
        id: row.id,
        kind: row.kind,
        folderId: row.folder_id,
        title: row.title,
        body: row.body,
        description: row.description,
        language: row.language,
        isFavorite: row.is_favorite === 1,
        labels: summary.labelIds.map((id) => labelNames.get(id)?.name).filter((n) => !!n),
        tags: summary.tagIds.map((id) => tagNames.get(id)?.name).filter((n) => !!n),
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }
    }) as LibraryFile['items']

    return {
      format: 'mytermlib',
      version: 1,
      exportedAt: new Date(this.now()).toISOString(),
      app: 'MyTerminal',
      folders: folderRows.map((f) => ({ id: f.id, parentId: f.parent_id, name: f.name })),
      // Every label travels with a full export; a folder export only takes what it uses.
      labels: [...labelNames.values()]
        .filter((l) => !folderId || usedLabels.has(l.id))
        .map((l) => ({ name: l.name, color: l.color })),
      tags: [...tagNames.values()]
        .filter((t) => usedTags.has(t.id))
        .map((t) => ({ name: t.name, color: t.color })),
      items
    }
  }

  /**
   * Imports a parsed `.mytermlib` file.
   *
   * - merge: folders match by ID, then by name under the same parent. Items match
   *   by ID, then by kind + title in the same folder. A matched item is updated
   *   only when the file's copy is newer and different; otherwise it is skipped.
   * - folder: everything goes, as new copies, into a new top-level folder.
   */
  importLibrary(file: LibraryFile, mode: ImportMode, options: ImportOptions = {}): ImportSummary {
    const summary: ImportSummary = {
      foldersAdded: 0,
      itemsAdded: 0,
      itemsUpdated: 0,
      itemsSkipped: 0,
      labelsAdded: 0
    }
    const now = this.now()

    const run = this.db.transaction(() => {
      // Labels, by name.
      const labelIds = new Map(this.labels().map((l) => [l.name.toLowerCase(), l.id]))
      const fileLabelColors = new Map(file.labels.map((l) => [l.name.toLowerCase(), l.color]))
      const wanted = new Set([
        ...file.labels.map((l) => l.name),
        ...file.items.flatMap((i) => i.labels)
      ])
      for (const labelName of wanted) {
        if (labelIds.has(labelName.toLowerCase())) continue
        const id = newId('lbl')
        this.db
          .prepare(
            `INSERT INTO labels (id, name, color, sort_order)
             VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM labels))`
          )
          .run(id, labelName, fileLabelColors.get(labelName.toLowerCase()) ?? 'gray')
        labelIds.set(labelName.toLowerCase(), id)
        summary.labelsAdded++
      }
      const tagColors = new Map(file.tags.map((t) => [t.name.toLowerCase(), t.color]))

      const insertFolder = (id: string, parentId: string | null, folderName: string) => {
        this.db
          .prepare(
            `INSERT INTO folders (id, parent_id, name, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM folders), ?, ?)`
          )
          .run(id, parentId, folderName, now, now)
        summary.foldersAdded++
      }
      const folderIdFree = (id: string) =>
        !this.db.prepare('SELECT 1 FROM folders WHERE id = ?').get(id)
      const itemIdFree = (id: string) =>
        !this.db.prepare('SELECT 1 FROM items WHERE id = ?').get(id)

      let root: string | null = null
      if (mode === 'folder') {
        root = newId('fld')
        insertFolder(root, null, (options.folderName ?? '').trim().slice(0, 64) || 'Imported')
      }

      // Folders, parents first.
      const folderMap = new Map<string, string>()
      const pending = [...file.folders]
      while (pending.length) {
        const index = pending.findIndex((f) => !f.parentId || folderMap.has(f.parentId))
        if (index < 0) break // unreachable after parseLibraryFile's repair
        const folder = pending.splice(index, 1)[0] as LibraryFile['folders'][number]
        const parentId = folder.parentId ? (folderMap.get(folder.parentId) as string) : root
        if (mode === 'merge') {
          const byId = !folderIdFree(folder.id)
          const byName = byId
            ? undefined
            : (this.db
                .prepare('SELECT id FROM folders WHERE parent_id IS ? AND name = ? COLLATE NOCASE')
                .get(parentId, folder.name) as { id: string } | undefined)
          if (byId) {
            folderMap.set(folder.id, folder.id)
            continue
          }
          if (byName) {
            folderMap.set(folder.id, byName.id)
            continue
          }
        }
        const id = mode === 'merge' ? folder.id : newId('fld')
        insertFolder(id, parentId, folder.name)
        folderMap.set(folder.id, id)
      }

      // Items.
      for (const item of file.items) {
        const folderId = item.folderId ? (folderMap.get(item.folderId) ?? root) : root
        const itemLabelIds = item.labels
          .map((n) => labelIds.get(n.toLowerCase()))
          .filter((id): id is string => !!id)

        if (mode === 'merge') {
          const existing =
            (this.db.prepare('SELECT * FROM items WHERE id = ?').get(item.id) as
              ItemRow | undefined) ??
            (this.db
              .prepare(
                'SELECT * FROM items WHERE kind = ? AND folder_id IS ? AND title = ? COLLATE NOCASE'
              )
              .get(item.kind, folderId, item.title) as ItemRow | undefined)
          if (existing) {
            if (item.updatedAt > existing.updated_at && this.differs(existing, item, folderId)) {
              this.db
                .prepare(
                  `UPDATE items SET kind = ?, folder_id = ?, title = ?, body = ?, description = ?,
                   language = ?, is_favorite = ?, updated_at = ? WHERE id = ?`
                )
                .run(
                  item.kind,
                  folderId,
                  item.title,
                  item.body,
                  item.description,
                  item.language,
                  item.isFavorite ? 1 : 0,
                  item.updatedAt,
                  existing.id
                )
              this.setLabelsAndTags(existing.id, itemLabelIds, item.tags, tagColors)
              this.reindex(existing.id)
              summary.itemsUpdated++
            } else {
              summary.itemsSkipped++
            }
            continue
          }
        }

        const id = mode === 'merge' && itemIdFree(item.id) ? item.id : newId('itm')
        this.db
          .prepare(
            `INSERT INTO items (id, kind, folder_id, title, body, description, language, is_favorite,
             sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM items), ?, ?)`
          )
          .run(
            id,
            item.kind,
            folderId,
            item.title,
            item.body,
            item.description,
            item.language,
            item.isFavorite ? 1 : 0,
            item.createdAt,
            item.updatedAt
          )
        this.setLabelsAndTags(id, itemLabelIds, item.tags, tagColors)
        this.reindex(id)
        summary.itemsAdded++
      }

      this.pruneUnusedTags()
      if (options.dryRun) throw new DryRun({ ...summary })
    })

    try {
      run()
    } catch (error) {
      if (error instanceof DryRun) return error.summary
      throw error
    }
    return summary
  }

  private differs(row: ItemRow, item: LibraryFile['items'][number], folderId: string | null) {
    if (
      row.kind !== item.kind ||
      row.folder_id !== folderId ||
      row.title !== item.title ||
      row.body !== item.body ||
      row.description !== item.description ||
      row.language !== item.language ||
      (row.is_favorite === 1) !== item.isFavorite
    ) {
      return true
    }
    const names = (sql: string) =>
      (this.db.prepare(sql).all(row.id) as { name: string }[])
        .map((r) => r.name.toLowerCase())
        .sort()
        .join('\n')
    const sorted = (list: string[]) =>
      list
        .map((n) => n.toLowerCase())
        .sort()
        .join('\n')
    return (
      names(
        'SELECT l.name FROM item_labels il JOIN labels l ON l.id = il.label_id WHERE il.item_id = ?'
      ) !== sorted(item.labels) ||
      names(
        'SELECT t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = ?'
      ) !== sorted(item.tags)
    )
  }

  /**
   * Saves plain command lines (from shell history) as commands in one folder.
   * Lines already saved with the same text are skipped.
   */
  importCommands(
    commands: string[],
    target: { folderId: string | null } | { newFolderName: string }
  ): { added: number; skipped: number; folderId: string | null } {
    const now = this.now()
    let added = 0
    let skipped = 0
    let folderId: string | null = null
    this.db.transaction(() => {
      if ('newFolderName' in target) {
        folderId = newId('fld')
        this.db
          .prepare(
            `INSERT INTO folders (id, parent_id, name, sort_order, created_at, updated_at)
             VALUES (?, NULL, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM folders), ?, ?)`
          )
          .run(folderId, target.newFolderName.trim().slice(0, 64) || 'Shell history', now, now)
      } else {
        folderId = target.folderId
        if (folderId) this.requireFolder(folderId)
      }
      const exists = this.db.prepare("SELECT 1 FROM items WHERE body = ? AND kind = 'command'")
      const seen = new Set<string>()
      for (const raw of commands) {
        const body = raw.trim()
        if (!body || seen.has(body) || exists.get(body)) {
          skipped++
          continue
        }
        seen.add(body)
        const id = newId('itm')
        const flat = body.replace(/\s+/g, ' ')
        const title = flat.length > 80 ? `${flat.slice(0, 79)}…` : flat
        this.db
          .prepare(
            `INSERT INTO items (id, kind, folder_id, title, body, description, language, is_favorite,
             sort_order, created_at, updated_at)
             VALUES (?, 'command', ?, ?, ?, '', NULL, 0, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM items), ?, ?)`
          )
          .run(id, folderId, title, body, now, now)
        this.reindex(id)
        added++
      }
    })()
    return { added, skipped, folderId }
  }

  // ---- search index ----------------------------------------------------------

  private reindexWhere(sql: string, param: string): void {
    for (const r of this.db.prepare(sql).all(param) as { item_id: string }[])
      this.reindex(r.item_id)
  }

  private reindex(id: string): void {
    this.db.prepare('DELETE FROM item_search WHERE item_id = ?').run(id)
    const row = this.db
      .prepare('SELECT title, body, description FROM items WHERE id = ?')
      .get(id) as { title: string; body: string; description: string } | undefined
    if (!row) return
    const labels = (
      this.db
        .prepare(
          'SELECT l.name FROM item_labels il JOIN labels l ON l.id = il.label_id WHERE il.item_id = ?'
        )
        .all(id) as { name: string }[]
    )
      .map((r) => r.name)
      .join(' ')
    const tags = (
      this.db
        .prepare(
          'SELECT t.name FROM item_tags it JOIN tags t ON t.id = it.tag_id WHERE it.item_id = ?'
        )
        .all(id) as { name: string }[]
    )
      .map((r) => r.name)
      .join(' ')
    this.db
      .prepare(
        'INSERT INTO item_search (item_id, title, body, description, labels, tags) VALUES (?, ?, ?, ?, ?, ?)'
      )
      .run(id, row.title, row.body, row.description, labels, tags)
  }
}
