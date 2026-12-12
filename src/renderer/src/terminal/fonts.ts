/**
 * Whether a font is installed: text measured in the font (with a generic
 * fallback) differs in width from the fallback alone for at least one of the
 * two fallbacks. Works without the Local Font Access permission.
 */
export function isFontInstalled(family: string): boolean {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return true
  const sample = 'mmmmmmmmmmlli10OO@#WwQq'
  const width = (font: string): number => {
    ctx.font = `72px ${font}`
    return ctx.measureText(sample).width
  }
  const name = `'${family.replace(/'/g, '')}'`
  return ['monospace', 'serif'].some((base) => width(`${name}, ${base}`) !== width(base))
}

let cached: string[] | null = null

/** The subset of `candidates` installed on this machine (computed once). */
export function installedFonts(candidates: string[]): string[] {
  cached ??= candidates.filter(isFontInstalled)
  return cached
}
