import { z } from 'zod'
import {
  badgeColorSchema,
  defaultPromptSettings,
  idSchema,
  itemKindSchema,
  promptSettingsSchema,
  scriptLanguageSchema,
  type ItemKind,
  type ScriptLanguage
} from './library'
import { findBuiltins, findPlaceholders } from './placeholders'
import { forwardSpecSchema } from './remote'
import { serverSettingsSchema } from './ssh'

/**
 * The `.shelltron` file: a bookmark-style export of the library (or one folder).
 *
 * Labels and tags are referenced by name so a file can be merged into any
 * library. IDs are kept so that re-importing an export updates the same items
 * instead of duplicating them.
 */
export const LIBRARY_FILE_FORMAT = 'shelltron'
export const LIBRARY_FILE_VERSION = 1
export const LIBRARY_FILE_EXTENSION = 'shelltron'
/**
 * Exports made under the app's earlier names: ShellCraft (`.shellcraft`) and
 * MyTerminal (`.mytermlib`). Same layout; the format name is also the extension.
 */
export const LEGACY_LIBRARY_FILE_FORMATS = ['shellcraft', 'mytermlib'] as const
const READABLE_FORMATS = [LIBRARY_FILE_FORMAT, ...LEGACY_LIBRARY_FILE_FORMATS] as const
/** Large enough for any real library, small enough to parse safely in one go. */
export const MAX_IMPORT_BYTES = 50 * 1024 * 1024

const name = z.string().trim().min(1).max(64)

export const exportFolderSchema = z.object({
  id: idSchema,
  parentId: idSchema.nullable(),
  name
})

export const exportItemSchema = z.object({
  id: idSchema,
  kind: itemKindSchema,
  folderId: idSchema.nullable(),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(1_000_000),
  description: z.string().max(20_000).default(''),
  language: scriptLanguageSchema.nullable().default(null),
  isFavorite: z.boolean().default(false),
  labels: z.array(name).max(50).default([]),
  tags: z.array(name).max(50).default([]),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  /** Connection settings, for kind "server". Passwords are never exported. */
  server: serverSettingsSchema.optional(),
  /** Saved port forwards, for kind "server". */
  forwards: z
    .array(
      z.object({
        name: z.string().max(100).default(''),
        spec: forwardSpecSchema,
        autoStart: z.boolean().default(false)
      })
    )
    .max(100)
    .optional(),
  /** Steps and model choice, for kind "prompt". */
  prompt: promptSettingsSchema.optional()
})
export type ExportItem = z.infer<typeof exportItemSchema>

export const libraryFileSchema = z.object({
  format: z.enum(READABLE_FORMATS),
  version: z.literal(LIBRARY_FILE_VERSION),
  exportedAt: z.string().max(64),
  app: z.string().max(64).optional(),
  folders: z.array(exportFolderSchema).max(50_000),
  labels: z.array(z.object({ name, color: badgeColorSchema })).max(1_000),
  tags: z.array(z.object({ name, color: badgeColorSchema })).max(10_000),
  items: z.array(exportItemSchema).max(100_000)
})
export type LibraryFile = z.infer<typeof libraryFileSchema>

export const IMPORT_MODES = ['merge', 'folder'] as const
export type ImportMode = (typeof IMPORT_MODES)[number]

export const importSummarySchema = z.object({
  foldersAdded: z.number().int(),
  itemsAdded: z.number().int(),
  itemsUpdated: z.number().int(),
  itemsSkipped: z.number().int(),
  labelsAdded: z.number().int()
})
export type ImportSummary = z.infer<typeof importSummarySchema>

export const EXPORT_FORMATS = ['shelltron', 'markdown'] as const
export type ExportFormat = (typeof EXPORT_FORMATS)[number]

/**
 * Parses and validates a `.shelltron` file. Throws a readable message for
 * anything that isn't one. Folder references that point nowhere, and folder
 * cycles, are repaired by moving the folder or item to the top level.
 */
export function parseLibraryFile(text: string): LibraryFile {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('This file is not a Shelltron library export (not valid JSON).')
  }
  const header = z
    .object({ format: z.string().optional(), version: z.number().optional() })
    .safeParse(raw)
  const format = header.success ? header.data.format : undefined
  if (!READABLE_FORMATS.some((known) => known === format)) {
    throw new Error('This file is not a Shelltron library export.')
  }
  if (header.data?.version !== LIBRARY_FILE_VERSION) {
    throw new Error(
      `This export uses format version ${String(header.data?.version)}, which this version of Shelltron can't read. Update Shelltron and try again.`
    )
  }
  const parsed = libraryFileSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new Error(
      `This export is damaged${issue ? ` (${issue.path.join('.')}: ${issue.message})` : ''}.`
    )
  }
  return repairReferences(parsed.data)
}

function repairReferences(file: LibraryFile): LibraryFile {
  const folders = new Map<string, z.infer<typeof exportFolderSchema>>()
  for (const f of file.folders) if (!folders.has(f.id)) folders.set(f.id, { ...f })
  for (const folder of folders.values()) {
    if (folder.parentId && !folders.has(folder.parentId)) folder.parentId = null
  }
  // Break cycles: walk up from each folder; if we come back to it, detach it.
  for (const folder of folders.values()) {
    const seen = new Set<string>([folder.id])
    let parentId = folder.parentId
    while (parentId) {
      if (seen.has(parentId)) {
        folder.parentId = null
        break
      }
      seen.add(parentId)
      parentId = folders.get(parentId)?.parentId ?? null
    }
  }
  const seenItems = new Set<string>()
  const items: ExportItem[] = []
  for (const item of file.items) {
    if (seenItems.has(item.id)) continue
    // A server without its settings can't be used; skip it.
    if (item.kind === 'server' && !item.server) continue
    seenItems.add(item.id)
    const { server, prompt, ...rest } = item
    items.push({
      ...rest,
      folderId: item.folderId && folders.has(item.folderId) ? item.folderId : null,
      language: item.kind === 'script' ? item.language : null,
      ...(item.kind === 'server' && server ? { server } : {}),
      // A prompt without its steps is sent as one step.
      ...(item.kind === 'prompt' ? { prompt: prompt ?? defaultPromptSettings(item.body) } : {})
    })
  }
  // Jump hosts must be servers of the same file (the import maps their IDs).
  const serverIds = new Set(items.filter((i) => i.kind === 'server').map((i) => i.id))
  for (const item of items) {
    if (item.server?.jumpServerId && !serverIds.has(item.server.jumpServerId)) {
      item.server = { ...item.server, jumpServerId: null }
    }
  }
  return { ...file, folders: [...folders.values()], items }
}

// ---- Markdown cheat sheet ------------------------------------------------------

const FENCE_LANGUAGE: Record<ScriptLanguage, string> = {
  powershell: 'powershell',
  cmd: 'bat',
  bash: 'bash',
  sh: 'sh',
  zsh: 'zsh'
}

const KIND_LABEL: Record<ItemKind, string> = {
  command: 'Command',
  snippet: 'Snippet',
  script: 'Script',
  server: 'SSH server',
  prompt: 'AI prompt'
}

function fence(body: string, language: string): string {
  const longest = Math.max(2, ...[...body.matchAll(/`+/g)].map((m) => m[0].length))
  const ticks = '`'.repeat(longest + 1)
  return `${ticks}${language}\n${body.replace(/\s+$/, '')}\n${ticks}`
}

function escapeInline(text: string): string {
  return text.replace(/([\\`*_[\]#<>|])/g, '\\$1')
}

/** "Variables: `host`, `user` (default `root`), ..." or null when there are none. */
function variablesLine(body: string): string | null {
  const code = (text: string) => `\`${text.replaceAll('`', "'")}\``
  const parts = findPlaceholders(body).map((p) => {
    const detail =
      p.type === 'choice'
        ? ` (one of ${p.choices.map(code).join(', ')})`
        : p.type === 'secret'
          ? ' (secret)'
          : p.defaultValue
            ? ` (default ${code(p.defaultValue)})`
            : ''
    return `${code(p.name)}${detail}`
  })
  parts.push(...findBuiltins(body).map((b) => `${code(`@${b}`)} (automatic)`))
  return parts.length ? `Variables: ${parts.join(', ')}` : null
}

/** A readable, printable cheat sheet of the same content, grouped by folder. */
export function libraryToMarkdown(file: LibraryFile, title = 'Shelltron library'): string {
  const childFolders = (parentId: string | null) =>
    file.folders.filter((f) => f.parentId === parentId).sort((a, b) => a.name.localeCompare(b.name))
  const folderItems = (folderId: string | null) =>
    file.items
      .filter((i) => i.folderId === folderId)
      .sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite) || a.title.localeCompare(b.title))

  const out: string[] = [`# ${escapeInline(title)}`, '']
  out.push(`Exported ${file.exportedAt.slice(0, 10)} · ${file.items.length} items`, '')

  const writeItems = (folderId: string | null, level: number) => {
    for (const item of folderItems(folderId)) {
      const heading = '#'.repeat(Math.min(level, 6))
      out.push(`${heading} ${item.isFavorite ? '★ ' : ''}${escapeInline(item.title)}`, '')
      const meta = [
        ((item.prompt?.steps.length ?? 0) > 1 ? 'AI workflow' : KIND_LABEL[item.kind]) +
          (item.language ? ` (${item.language})` : ''),
        ...item.labels.map((l) => `\`${l}\``),
        ...item.tags.map((t) => `\`#${t}\``)
      ]
      out.push(meta.join(' · '), '')
      if (item.description.trim()) out.push(item.description.trim(), '')
      if (item.kind !== 'server') {
        const variables = variablesLine(item.body)
        if (variables) out.push(variables, '')
      }
      const steps = item.kind === 'prompt' ? (item.prompt?.steps ?? []) : []
      if (steps.length > 1) {
        steps.forEach((step, i) => {
          out.push(`Step ${i + 1}${step.pause ? ' (waits for Continue)' : ''}`, '')
          out.push(fence(step.text, 'text'), '')
        })
        continue
      }
      const language = item.language
        ? FENCE_LANGUAGE[item.language]
        : item.kind === 'prompt'
          ? 'text'
          : 'sh'
      out.push(fence(item.body, language), '')
    }
  }

  const writeFolder = (parentId: string | null, level: number) => {
    for (const folder of childFolders(parentId)) {
      out.push(`${'#'.repeat(Math.min(level, 6))} ${escapeInline(folder.name)}`, '')
      writeItems(folder.id, level + 1)
      writeFolder(folder.id, level + 1)
    }
  }

  writeItems(null, 2)
  writeFolder(null, 2)
  return `${out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`
}
