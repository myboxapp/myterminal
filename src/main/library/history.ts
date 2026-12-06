import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export type HistoryShell = 'bash' | 'zsh' | 'powershell'

export interface HistoryEntry {
  command: string
  shell: HistoryShell
  /** How many times the line appears in the history. */
  count: number
}

/** Lines not worth saving. */
const TRIVIAL = new Set([
  'ls',
  'll',
  'la',
  'l',
  'cd',
  'cd ..',
  'pwd',
  'clear',
  'cls',
  'exit',
  'history',
  'whoami',
  'dir',
  'gs',
  'git status'
])

const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_COMMAND_LENGTH = 4_000

/** Bash: one command per line; `#1700000000` timestamp lines (HISTTIMEFORMAT) are skipped. */
export function parseBashHistory(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^#\d{9,}$/.test(line))
    .map((line) => line.trim())
    .filter(Boolean)
}

/**
 * Zsh: plain lines, or `: <start>:<elapsed>;<command>` with EXTENDED_HISTORY.
 * Multi-line commands continue with a trailing backslash.
 */
export function parseZshHistory(text: string): string[] {
  const commands: string[] = []
  let current: string | null = null
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine
    if (current === null) line = line.replace(/^: \d+:\d+;/, '')
    if (line.endsWith('\\')) {
      current = (current === null ? '' : `${current}\n`) + line.slice(0, -1)
      continue
    }
    const full = current === null ? line : `${current}\n${line}`
    current = null
    if (full.trim()) commands.push(full.trim())
  }
  if (current?.trim()) commands.push(current.trim())
  return commands
}

/** PowerShell (PSReadLine): one command per line; a trailing backtick continues it. */
export function parsePowerShellHistory(text: string): string[] {
  const commands: string[] = []
  let current: string | null = null
  for (const line of text.split(/\r?\n/)) {
    if (line.endsWith('`')) {
      current = (current === null ? '' : `${current}\n`) + line
      continue
    }
    const full = current === null ? line : `${current}\n${line}`
    current = null
    if (full.trim()) commands.push(full.trim())
  }
  if (current?.trim()) commands.push(current.trim())
  return commands
}

/**
 * Most recent first, one entry per distinct command, with how often it was used.
 * Trivial and very long lines are left out.
 */
export function summariseHistory(
  commands: string[],
  shell: HistoryShell,
  limit = 2_000
): HistoryEntry[] {
  const counts = new Map<string, number>()
  for (const command of commands) counts.set(command, (counts.get(command) ?? 0) + 1)
  const seen = new Set<string>()
  const entries: HistoryEntry[] = []
  for (let i = commands.length - 1; i >= 0 && entries.length < limit; i--) {
    const command = commands[i] as string
    if (seen.has(command)) continue
    seen.add(command)
    if (TRIVIAL.has(command.toLowerCase()) || command.length > MAX_COMMAND_LENGTH) continue
    entries.push({ command, shell, count: counts.get(command) ?? 1 })
  }
  return entries
}

export interface HistorySource {
  shell: HistoryShell
  path: string
}

/** History files that exist for this user on this platform. */
export function historySources(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir()
): HistorySource[] {
  const candidates: HistorySource[] = []
  if (platform === 'win32') {
    const appData = env['APPDATA'] ?? join(home, 'AppData', 'Roaming')
    candidates.push({
      shell: 'powershell',
      path: join(
        appData,
        'Microsoft',
        'Windows',
        'PowerShell',
        'PSReadLine',
        'ConsoleHost_history.txt'
      )
    })
    // Git Bash keeps its history in the user's home folder.
    candidates.push({ shell: 'bash', path: join(home, '.bash_history') })
  } else {
    const histFile = env['HISTFILE']
    const shellName = (env['SHELL'] ?? '').split('/').pop()
    candidates.push({
      shell: 'bash',
      path: histFile && shellName === 'bash' ? histFile : join(home, '.bash_history')
    })
    candidates.push({
      shell: 'zsh',
      path: histFile && shellName === 'zsh' ? histFile : join(home, '.zsh_history')
    })
    candidates.push({
      shell: 'powershell',
      path: join(home, '.local', 'share', 'powershell', 'PSReadLine', 'ConsoleHost_history.txt')
    })
  }
  return candidates.filter((c) => {
    try {
      return existsSync(c.path) && statSync(c.path).isFile()
    } catch {
      return false
    }
  })
}

const PARSERS: Record<HistoryShell, (text: string) => string[]> = {
  bash: parseBashHistory,
  zsh: parseZshHistory,
  powershell: parsePowerShellHistory
}

/** Reads every available history file. Unreadable files are skipped. */
export function readShellHistory(sources = historySources()): {
  sources: { shell: HistoryShell; count: number }[]
  entries: HistoryEntry[]
} {
  const result: ReturnType<typeof readShellHistory> = { sources: [], entries: [] }
  for (const source of sources) {
    try {
      if (statSync(source.path).size > MAX_FILE_BYTES) continue
      const text = readFileSync(source.path, 'utf8')
      const entries = summariseHistory(PARSERS[source.shell](text), source.shell)
      result.sources.push({ shell: source.shell, count: entries.length })
      result.entries.push(...entries)
    } catch {
      // Permission problems and the like: just leave that shell out.
    }
  }
  return result
}
