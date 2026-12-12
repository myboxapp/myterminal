import type { ITheme } from '@xterm/xterm'
import type { TerminalColors } from '../lib/appearance'

/** TerminalColors is a structural subset of xterm's ITheme. */
export function toXtermTheme(colors: TerminalColors): ITheme {
  return { ...colors }
}
