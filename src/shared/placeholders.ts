/**
 * Variables (placeholders) in saved commands, snippets and scripts.
 *
 *   {{name}}              a value you type when running
 *   {{name:default}}      ... with a default
 *   {{name|a|b|c}}        pick one of a list (the first is the default)
 *   {{*name}}             a secret: masked, never remembered, hidden in previews
 *   {{@date}} ...         filled in automatically (see BUILTIN_VARIABLES)
 *   {{{{                  a literal `{{`
 *
 * The body is the only place variables live, so they survive copy and paste,
 * export and import unchanged. The item editor rewrites tokens to edit them.
 */

export const PLACEHOLDER_TYPES = ['text', 'choice', 'secret'] as const
export type PlaceholderType = (typeof PLACEHOLDER_TYPES)[number]

export interface Placeholder {
  name: string
  type: PlaceholderType
  /** For choices, the first choice. */
  defaultValue: string
  /** Only for type "choice". */
  choices: string[]
}

/** Values ShellCraft fills in itself, without asking. */
export const BUILTIN_VARIABLES = {
  date: 'Today, as YYYY-MM-DD',
  time: 'The time now, as HH:MM:SS',
  datetime: 'Date and time, as YYYY-MM-DD_HH-MM-SS (safe in file names)',
  timestamp: 'Seconds since 1970 (Unix time)',
  clipboard: 'The clipboard text',
  selection: 'The text selected in the terminal'
} as const
export type BuiltinVariable = keyof typeof BUILTIN_VARIABLES

export const SECRET_MASK = '••••••'
const ESCAPE = '{{{{'
const NAME = String.raw`[A-Za-z_][\w.-]{0,63}`
const TOKEN = new RegExp(
  String.raw`\{\{\s*(\*)?\s*(${NAME}|@[A-Za-z]+)\s*(?:\|([^}]*)|:([^}]*))?\}\}`,
  'g'
)

interface Token {
  raw: string
  name: string
  builtin: boolean
  secret: boolean
  choices: string[] | null
  defaultValue: string | null
}

/** A `{{{{` in the body: literal `{{` when filled, kept as `{{{{` when rewritten. */
const ESCAPED = Symbol('escaped')
type Segment = string | Token | typeof ESCAPED

function isBuiltin(name: string): name is BuiltinVariable {
  return Object.hasOwn(BUILTIN_VARIABLES, name)
}

function splitChoices(list: string): string[] {
  const seen = new Set<string>()
  for (const choice of list.split('|')) {
    const trimmed = choice.trim()
    if (trimmed) seen.add(trimmed)
  }
  return [...seen]
}

/** Splits a body into literal text and variable tokens. Escapes become literal `{{`. */
function tokenize(body: string): Segment[] {
  const out: Segment[] = []
  const pieces = body.split(ESCAPE)
  pieces.forEach((piece, index) => {
    if (index > 0) out.push(ESCAPED)
    let last = 0
    for (const match of piece.matchAll(TOKEN)) {
      const [raw, star, rawName, choiceList, fallback] = match as unknown as [
        string,
        string | undefined,
        string,
        string | undefined,
        string | undefined
      ]
      const builtin = rawName.startsWith('@')
      // Unknown built-ins (and starred ones) stay as text.
      if (builtin && (!isBuiltin(rawName.slice(1)) || star || choiceList !== undefined)) continue
      const start = match.index ?? 0
      if (start > last) out.push(piece.slice(last, start))
      out.push({
        raw,
        name: builtin ? rawName.slice(1) : rawName,
        builtin,
        secret: !!star,
        choices: choiceList !== undefined ? splitChoices(choiceList) : null,
        defaultValue: fallback !== undefined ? fallback.trim() : null
      })
      last = start + raw.length
    }
    if (last < piece.length) out.push(piece.slice(last))
  })
  return out
}

function isToken(segment: Segment): segment is Token {
  return typeof segment === 'object'
}

/**
 * The variables to ask for, in order of first use. A variable used more than
 * once takes the first default or list it's given, and is secret if any use is.
 */
export function findPlaceholders(body: string): Placeholder[] {
  const seen = new Map<string, Placeholder>()
  for (const token of tokenize(body).filter(isToken)) {
    if (token.builtin) continue
    let p = seen.get(token.name)
    if (!p) {
      p = { name: token.name, type: 'text', defaultValue: '', choices: [] }
      seen.set(token.name, p)
    }
    if (token.secret) p.type = 'secret'
    if (token.choices !== null && p.type === 'text') {
      // `{{name|}}` is a list still waiting for its choices.
      p.type = 'choice'
      p.choices = token.choices
      if (!p.defaultValue) p.defaultValue = token.choices[0] ?? ''
    } else if (token.defaultValue && !p.defaultValue) {
      p.defaultValue = token.defaultValue
    }
  }
  for (const p of seen.values()) if (p.type !== 'choice') p.choices = []
  return [...seen.values()]
}

/** The built-in variables a body uses. */
export function findBuiltins(body: string): BuiltinVariable[] {
  const names = new Set<BuiltinVariable>()
  for (const token of tokenize(body).filter(isToken)) {
    if (token.builtin) names.add(token.name as BuiltinVariable)
  }
  return [...names]
}

export function hasVariables(body: string): boolean {
  return tokenize(body).some(isToken)
}

export interface FillOptions {
  /** Values for `{{@name}}`, keyed without the `@`. */
  builtins?: Partial<Record<BuiltinVariable, string>>
  /** Show secrets as dots (for previews and confirmations). */
  maskSecrets?: boolean
}

/**
 * Substitutes values. A variable with no value uses its default; one with
 * neither is left as written.
 */
export function fillPlaceholders(
  body: string,
  values: Record<string, string>,
  options: FillOptions = {}
): string {
  const secrets = new Set(
    findPlaceholders(body)
      .filter((p) => p.type === 'secret')
      .map((p) => p.name)
  )
  return tokenize(body)
    .map((segment) => {
      if (segment === ESCAPED) return '{{'
      if (!isToken(segment)) return segment
      if (segment.builtin) {
        const value = options.builtins?.[segment.name as BuiltinVariable]
        return value ?? segment.raw
      }
      const value = Object.hasOwn(values, segment.name)
        ? (values[segment.name] as string)
        : (segment.defaultValue ?? segment.choices?.[0] ?? null)
      if (value === null) return segment.raw
      return options.maskSecrets && secrets.has(segment.name) && value !== '' ? SECRET_MASK : value
    })
    .join('')
}

/** The canonical token for a variable. */
export function formatPlaceholder(p: Placeholder): string {
  const star = p.type === 'secret' ? '*' : ''
  if (p.type === 'choice') {
    const choices = p.choices.map((c) => c.replace(/[|}]/g, '').trim()).filter(Boolean)
    return `{{${p.name}|${choices.join('|')}}}`
  }
  const value = p.defaultValue.replace(/}/g, '').trim()
  return `{{${star}${p.name}${value ? `:${value}` : ''}}}`
}

/**
 * Rewrites every use of variable `name` to `next` (which may rename it).
 * Text, escapes and other variables are left exactly as they were.
 */
export function rewritePlaceholder(body: string, name: string, next: Placeholder): string {
  const token = formatPlaceholder(next)
  return tokenize(body)
    .map((segment) => {
      if (segment === ESCAPED) return ESCAPE
      if (!isToken(segment)) return segment
      return !segment.builtin && segment.name === name ? token : segment.raw
    })
    .join('')
}

export function isValidPlaceholderName(name: string): boolean {
  return new RegExp(`^${NAME}$`).test(name)
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Date and time built-ins for `now`, in local time. */
export function timeBuiltins(
  now: Date
): Pick<Record<BuiltinVariable, string>, 'date' | 'time' | 'datetime' | 'timestamp'> {
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`
  return {
    date,
    time,
    datetime: `${date}_${time.replaceAll(':', '-')}`,
    timestamp: String(Math.floor(now.getTime() / 1000))
  }
}
