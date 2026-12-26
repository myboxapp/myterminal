import { z } from 'zod'

/**
 * Session logging: a terminal's output recorded to a file, per tab.
 *
 * - `text`: escape sequences stripped, carriage-return overwrites applied, so
 *   the file reads like the screen did (progress bars keep their last state).
 * - `raw`: every byte as the shell sent it, colours included; replay it with
 *   `cat` / `type` in a terminal.
 */
export const LOG_FORMATS = ['text', 'raw'] as const
export type LogFormat = (typeof LOG_FORMATS)[number]

export const logSettingsSchema = z.object({
  /** Folder for new logs; empty means the default (Documents/ShellCraft/logs). */
  directory: z.string().max(4_096),
  format: z.enum(LOG_FORMATS),
  /** Prefix each line with the time it was written (text format only). */
  timestamps: z.boolean(),
  /** Start logging every new terminal (local and SSH) automatically. */
  autoStart: z.boolean()
})
export type LogSettings = z.infer<typeof logSettingsSchema>

export function defaultLogSettings(): LogSettings {
  return { directory: '', format: 'text', timestamps: false, autoStart: false }
}

export const activeLogSchema = z.object({
  sessionId: z.string(),
  path: z.string()
})
export type ActiveLog = z.infer<typeof activeLogSchema>

export const logStateSchema = z.object({
  settings: logSettingsSchema,
  /** The folder logs go to right now (the default when `directory` is empty). */
  resolvedDirectory: z.string(),
  /** Logs running in the asking window. */
  active: z.array(activeLogSchema)
})
export type LogState = z.infer<typeof logStateSchema>

/** Safe file name part from a tab title: no path separators or reserved characters. */
export function logFileStem(title: string): string {
  const cleaned = title
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 60)
  return cleaned || 'terminal'
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** `2026-12-15_17-53-51`, local time, sorts by name. */
export function logTimestamp(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_` +
    `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
  )
}

export function logFileName(title: string, date: Date): string {
  return `${logFileStem(title)}_${logTimestamp(date)}.log`
}

/** `[17:53:51] ` */
export function lineTime(date: Date): string {
  return `[${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}] `
}

type State = 'normal' | 'esc' | 'csi' | 'osc' | 'oscEsc' | 'charset'

/**
 * Turns a stream of terminal output into plain lines. Chunks may split escape
 * sequences anywhere; the state machine carries over between `feed` calls.
 * Cursor movement is not emulated: a lone CR restarts the line (progress
 * bars), BS removes a character, everything else in ESC sequences is dropped.
 */
export class PlainTextLogFilter {
  private state: State = 'normal'
  private line = ''
  private pendingCr = false

  constructor(private readonly prefix: () => string = () => '') {}

  /** Returns the lines completed by this chunk, each ending in `\n`. */
  feed(data: string): string {
    let out = ''
    for (const ch of data) {
      switch (this.state) {
        case 'esc':
          if (ch === '[') this.state = 'csi'
          else if (ch === ']' || ch === 'P' || ch === '_' || ch === '^' || ch === 'X')
            this.state = 'osc' // OSC, DCS, APC, PM, SOS: all end with BEL or ST
          else if (ch === '(' || ch === ')' || ch === '*' || ch === '+' || ch === '#' || ch === '%')
            this.state = 'charset'
          else this.state = 'normal'
          continue
        case 'csi':
          // Parameters and intermediates are 0x20-0x3f; a final byte ends it.
          if (ch >= '@' && ch <= '~') this.state = 'normal'
          continue
        case 'osc':
          if (ch === '\x07') this.state = 'normal'
          else if (ch === '\x1b') this.state = 'oscEsc'
          continue
        case 'oscEsc':
          this.state = ch === '\\' ? 'normal' : 'osc'
          continue
        case 'charset':
          this.state = 'normal'
          continue
      }
      if (ch === '\x1b') {
        this.state = 'esc'
      } else if (ch === '\n') {
        out += this.prefix() + this.line + '\n'
        this.line = ''
        this.pendingCr = false
      } else if (ch === '\r') {
        this.pendingCr = true
      } else if (ch === '\b') {
        this.line = this.line.slice(0, -1)
      } else if (ch === '\t' || ch >= ' ') {
        if (ch === '\x7f') continue
        if (this.pendingCr) {
          this.line = ''
          this.pendingCr = false
        }
        this.line += ch
      }
      // Other C0 controls (BEL, SI/SO...) are dropped.
    }
    return out
  }

  /** The unfinished last line, if any (called when the log closes). */
  flush(): string {
    if (!this.line) return ''
    const rest = this.prefix() + this.line + '\n'
    this.line = ''
    this.pendingCr = false
    return rest
  }
}
