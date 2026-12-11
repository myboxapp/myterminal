import type { SEND_KEYS } from '@shared/ai'

/** Pure helpers for the AI terminal tools (kept here so they can be unit tested). */

const KEY_SEQUENCES: Record<(typeof SEND_KEYS)[number], string> = {
  Enter: '\r',
  Tab: '\t',
  Escape: '\x1b',
  Backspace: '\x7f',
  Up: '\x1b[A',
  Down: '\x1b[B',
  Right: '\x1b[C',
  Left: '\x1b[D',
  Home: '\x1b[H',
  End: '\x1b[F',
  PageUp: '\x1b[5~',
  PageDown: '\x1b[6~',
  'Ctrl+C': '\x03',
  'Ctrl+D': '\x04',
  'Ctrl+Z': '\x1a',
  'Ctrl+L': '\x0c',
  'Ctrl+R': '\x12'
}

export function keySequence(keys: readonly (typeof SEND_KEYS)[number][]): string {
  return keys.map((key) => KEY_SEQUENCES[key]).join('')
}

/** Lines `from`..`to` (absolute buffer rows) as text, trailing blank lines dropped. */
export function bufferLines(
  buffer: {
    length: number
    getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined
  },
  from: number,
  to: number
): string {
  const lines: string[] = []
  for (let y = Math.max(0, from); y <= Math.min(to, buffer.length - 1); y++) {
    lines.push(buffer.getLine(y)?.translateToString(true) ?? '')
  }
  while (lines.length && !lines[lines.length - 1]?.trim()) lines.pop()
  return lines.join('\n')
}

export const MAX_OUTPUT_CHARS = 30_000

/** Keeps the end of long output. */
export function clip(text: string, max = MAX_OUTPUT_CHARS): string {
  return text.length > max
    ? `[...${text.length - max} earlier characters cut]\n` + text.slice(-max)
    : text
}
