/**
 * `{{name}}` and `{{name:default value}}` placeholders in saved commands.
 * `{{{{` escapes to a literal `{{`.
 */

export interface Placeholder {
  name: string
  defaultValue: string
}

const PATTERN = /\{\{\s*([A-Za-z_][\w.-]{0,63})\s*(?::([^}]*))?\}\}/g

export function findPlaceholders(body: string): Placeholder[] {
  const seen = new Map<string, Placeholder>()
  for (const match of body.replaceAll('{{{{', '').matchAll(PATTERN)) {
    const name = match[1] as string
    if (!seen.has(name)) seen.set(name, { name, defaultValue: (match[2] ?? '').trim() })
  }
  return [...seen.values()]
}

export function fillPlaceholders(body: string, values: Record<string, string>): string {
  const ESC = '\u0000LBRACE\u0000'
  return body
    .replaceAll('{{{{', ESC)
    .replace(PATTERN, (whole, name: string, fallback?: string) =>
      Object.hasOwn(values, name) ? (values[name] as string) : (fallback?.trim() ?? whole)
    )
    .replaceAll(ESC, '{{')
}
