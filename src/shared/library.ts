import { z } from 'zod'

/** Colours a label or tag badge can take (keys map to CSS variables in the renderer). */
export const BADGE_COLORS = [
  'red',
  'orange',
  'amber',
  'green',
  'teal',
  'blue',
  'indigo',
  'purple',
  'pink',
  'gray'
] as const
export type BadgeColor = (typeof BADGE_COLORS)[number]
export const badgeColorSchema = z.enum(BADGE_COLORS)

export const ITEM_KINDS = ['command', 'snippet', 'script', 'server', 'prompt'] as const
export type ItemKind = (typeof ITEM_KINDS)[number]
export const itemKindSchema = z.enum(ITEM_KINDS)

/** Kinds edited in the item editor. Servers have their own editor (see `shared/ssh.ts`). */
export const TEXT_ITEM_KINDS = ['command', 'snippet', 'script', 'prompt'] as const
export type TextItemKind = (typeof TEXT_ITEM_KINDS)[number]

/** Script languages, matching the shells ShellCraft runs (see shell profiles). */
export const SCRIPT_LANGUAGES = ['powershell', 'cmd', 'bash', 'sh', 'zsh'] as const
export type ScriptLanguage = (typeof SCRIPT_LANGUAGES)[number]
export const scriptLanguageSchema = z.enum(SCRIPT_LANGUAGES)

export const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const name = z.string().trim().min(1).max(64)

/**
 * AI prompts and workflows (kind "prompt"): one or more messages sent in order
 * to the AI sidebar. A prompt with more than one step is shown as a workflow.
 */
export const MAX_PROMPT_STEPS = 30
export const promptStepSchema = z.object({
  text: z.string().max(100_000),
  /** Wait for the person to press Continue before sending this step. */
  pause: z.boolean().default(false)
})
export type PromptStep = z.infer<typeof promptStepSchema>

export const promptSettingsSchema = z.object({
  /** AI connection to use; null for whichever is selected in the sidebar. */
  connectionId: idSchema.nullable().default(null),
  /** Model and thinking level for this prompt; empty for the connection's own. */
  model: z.string().max(200).default(''),
  effort: z.string().max(40).default(''),
  /** Start a fresh chat instead of continuing the current one. */
  newChat: z.boolean().default(false),
  steps: z.array(promptStepSchema).min(1).max(MAX_PROMPT_STEPS)
})
export type PromptSettings = z.infer<typeof promptSettingsSchema>
export type PromptSettingsInput = z.input<typeof promptSettingsSchema>

/** How a prompt's steps are joined into its body (for search, previews and variables). */
export const PROMPT_STEP_JOIN = '\n\n'

export function promptBody(steps: Pick<PromptStep, 'text'>[]): string {
  return steps
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(PROMPT_STEP_JOIN)
}

/** Settings for a prompt saved without any (its body as one step). */
export function defaultPromptSettings(body = ''): PromptSettings {
  return {
    connectionId: null,
    model: '',
    effort: '',
    newChat: false,
    steps: [{ text: body, pause: false }]
  }
}

export const labelSchema = z.object({
  id: idSchema,
  name: z.string(),
  color: badgeColorSchema,
  sortOrder: z.number().int()
})
export type Label = z.infer<typeof labelSchema>

export const tagSchema = z.object({ id: idSchema, name: z.string(), color: badgeColorSchema })
export type Tag = z.infer<typeof tagSchema>

export const folderSchema = z.object({
  id: idSchema,
  parentId: idSchema.nullable(),
  name: z.string(),
  sortOrder: z.number().int()
})
export type Folder = z.infer<typeof folderSchema>

/** What the sidebar tree and search results need; bodies can be long, so they're truncated. */
export const itemSummarySchema = z.object({
  id: idSchema,
  kind: itemKindSchema,
  folderId: idSchema.nullable(),
  title: z.string(),
  preview: z.string(),
  /** Names of the variables the body asks for (see `shared/placeholders.ts`). */
  variables: z.array(z.string()).default([]),
  language: scriptLanguageSchema.nullable(),
  isFavorite: z.boolean(),
  useCount: z.number().int(),
  labelIds: z.array(idSchema),
  tagIds: z.array(idSchema),
  sortOrder: z.number().int(),
  /** Number of steps, for kind "prompt" (more than one: a workflow). */
  steps: z.number().int().default(0)
})
export type ItemSummary = z.infer<typeof itemSummarySchema>

export const itemSchema = itemSummarySchema.extend({
  body: z.string(),
  description: z.string(),
  lastUsedAt: z.number().int().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  /** For kind "prompt". */
  prompt: promptSettingsSchema.optional()
})
export type Item = z.infer<typeof itemSchema>

export const MAX_BODY_LENGTH = 1_000_000

export const itemInputSchema = z.object({
  id: idSchema.optional(),
  kind: itemKindSchema,
  folderId: idSchema.nullable(),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(MAX_BODY_LENGTH),
  description: z.string().max(20_000).default(''),
  language: scriptLanguageSchema.nullable().default(null),
  isFavorite: z.boolean().default(false),
  labelIds: z.array(idSchema).max(50).default([]),
  tagNames: z.array(name).max(50).default([]),
  /** For kind "prompt"; without it the body is sent as one step. The body is rebuilt from the steps. */
  prompt: promptSettingsSchema.optional()
})
export type ItemInput = z.input<typeof itemInputSchema>

export const folderInputSchema = z.object({
  id: idSchema.optional(),
  name,
  parentId: idSchema.nullable()
})

export const labelInputSchema = z.object({ id: idSchema.optional(), name, color: badgeColorSchema })
export const tagInputSchema = z.object({
  id: idSchema,
  name: name.optional(),
  color: badgeColorSchema
})

export const searchRequestSchema = z.object({
  text: z.string().max(500).default(''),
  kinds: z.array(itemKindSchema).default([]),
  labelIds: z.array(idSchema).default([]),
  labelNames: z.array(z.string().max(64)).default([]),
  tagNames: z.array(z.string().max(64)).default([]),
  folderId: idSchema.nullable().optional(),
  favoritesOnly: z.boolean().default(false),
  limit: z.number().int().min(1).max(500).default(50)
})
export type SearchRequest = z.input<typeof searchRequestSchema>

export const snapshotSchema = z.object({
  folders: z.array(folderSchema),
  labels: z.array(labelSchema),
  tags: z.array(tagSchema),
  items: z.array(itemSummarySchema)
})
export type LibrarySnapshot = z.infer<typeof snapshotSchema>

/** Stable colour for a new tag, so the same name always starts with the same colour. */
export function defaultTagColor(tagName: string): BadgeColor {
  let hash = 0
  for (const ch of tagName.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return BADGE_COLORS[hash % (BADGE_COLORS.length - 1)] as BadgeColor
}

export interface ParsedQuery {
  text: string
  kinds: ItemKind[]
  labelNames: string[]
  tagNames: string[]
  favoritesOnly: boolean
}

const KIND_ALIASES: Record<string, ItemKind> = {
  command: 'command',
  commands: 'command',
  cmd: 'command',
  snippet: 'snippet',
  snippets: 'snippet',
  script: 'script',
  scripts: 'script',
  server: 'server',
  servers: 'server',
  host: 'server',
  ssh: 'server',
  prompt: 'prompt',
  prompts: 'prompt',
  workflow: 'prompt',
  workflows: 'prompt',
  ai: 'prompt'
}

/**
 * Splits a search box string into free text and filter chips:
 * `label:prod tag:docker type:script is:fav restart nginx`.
 * Values may be quoted: `tag:"my tag"`.
 */
export function parseSearchQuery(input: string): ParsedQuery {
  const result: ParsedQuery = {
    text: '',
    kinds: [],
    labelNames: [],
    tagNames: [],
    favoritesOnly: false
  }
  const words: string[] = []
  const pattern = /(\w+):(?:"([^"]*)"|(\S+))|(\S+)/g
  for (const match of input.matchAll(pattern)) {
    const [, key, quoted, bare, word] = match
    if (word !== undefined) {
      words.push(word)
      continue
    }
    const value = (quoted ?? bare ?? '').trim()
    const k = (key ?? '').toLowerCase()
    if (k === 'label' || k === 'l') result.labelNames.push(value)
    else if (k === 'tag' || k === 't') result.tagNames.push(value)
    else if ((k === 'type' || k === 'kind') && KIND_ALIASES[value.toLowerCase()]) {
      result.kinds.push(KIND_ALIASES[value.toLowerCase()] as ItemKind)
    } else if (
      k === 'is' &&
      ['fav', 'favorite', 'favourite', 'star'].includes(value.toLowerCase())
    ) {
      result.favoritesOnly = true
    } else words.push(match[0])
  }
  result.text = words.join(' ')
  return result
}
