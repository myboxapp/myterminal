import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, posix, win32 } from 'node:path'

/**
 * Finding AI CLIs. Apps started from a desktop launcher often get a shorter PATH
 * than a terminal (no nvm, ~/.local/bin, npm's global folder...), so the login
 * shell's PATH and the usual install folders are searched too.
 */

let loginPath: Promise<string> | null = null

/** PATH as the user's login shell sets it (Linux/macOS). Empty on failure; cached. */
export function loginShellPath(): Promise<string> {
  if (process.platform === 'win32') return Promise.resolve('')
  loginPath ??= new Promise((resolve) => {
    const shell = process.env['SHELL'] || '/bin/bash'
    execFile(
      shell,
      ['-ilc', 'printf "__SC_PATH__%s__SC_END__" "$PATH"'],
      { timeout: 4_000, encoding: 'utf8', env: { ...process.env, TERM: 'dumb' } },
      (_error, stdout) => {
        const match = /__SC_PATH__(.*)__SC_END__/s.exec(stdout ?? '')
        resolve(match?.[1]?.trim() ?? '')
      }
    )
  })
  return loginPath
}

export function extraDirs(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  if (process.platform === 'win32') {
    const appData = env['APPDATA'] ?? join(home, 'AppData', 'Roaming')
    const local = env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local')
    return [
      join(appData, 'npm'),
      join(home, '.local', 'bin'),
      join(local, 'agy', 'bin'),
      join(local, 'Programs', 'claude'),
      join(home, '.bun', 'bin'),
      join(local, 'Volta', 'bin'),
      join(home, 'scoop', 'shims')
    ]
  }
  return [
    join(home, '.local', 'bin'),
    join(home, '.claude', 'local'),
    join(home, '.npm-global', 'bin'),
    join(home, '.bun', 'bin'),
    join(home, '.volta', 'bin'),
    join(home, '.cargo', 'bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin',
    '/snap/bin'
  ]
}

/** The PATH given to AI CLIs: ours, then the login shell's, then common install folders. */
export async function cliPath(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const parts = [
    ...(env['PATH'] ?? env['Path'] ?? '').split(delimiter),
    ...(await loginShellPath()).split(delimiter),
    ...extraDirs(env)
  ].filter(Boolean)
  return [...new Set(parts)].join(delimiter)
}

/** Environment for a CLI child process: no Electron internals, a fuller PATH. */
export async function cliEnv(extra: Record<string, string> = {}): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (key.startsWith('ELECTRON_') || key === 'NODE_OPTIONS' || key.startsWith('SHELLCRAFT_')) {
      continue
    }
    env[key] = value
  }
  const path = await cliPath()
  if (process.platform === 'win32') {
    delete env['PATH']
    env['Path'] = path
  } else {
    env['PATH'] = path
  }
  return { ...env, ...extra }
}

function isFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    if (process.platform !== 'win32') accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Finds a command on a PATH. On Windows npm installs `name.cmd` shims, so
 * PATHEXT extensions are tried (an extensionless file is a Unix shell script there).
 */
export function findOnPath(
  command: string,
  path: string,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = isFile
): string | null {
  if (!command) return null
  const paths = platform === 'win32' ? win32 : posix
  const exts =
    platform === 'win32'
      ? (process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD')
          .split(';')
          .filter((ext) => ['.exe', '.cmd', '.bat', '.com'].includes(ext.toLowerCase()))
      : ['']
  const candidates = (base: string): string[] =>
    platform === 'win32' && /\.[a-z0-9]+$/i.test(base)
      ? [base]
      : exts.map((ext) => base + ext.toLowerCase())

  if (paths.isAbsolute(command) || command.includes('/') || command.includes('\\')) {
    return candidates(command).find(exists) ?? null
  }
  for (const dir of path.split(platform === 'win32' ? ';' : ':')) {
    if (!dir) continue
    for (const candidate of candidates(paths.join(dir, command))) {
      if (exists(candidate)) return candidate
    }
  }
  return null
}

/** Resolves a configured executable (blank = the default command) to a full path. */
export async function resolveExecutable(
  configured: string,
  fallbackCommand: string
): Promise<string | null> {
  const wanted = configured.trim() || fallbackCommand
  const expanded = wanted.startsWith('~') ? join(homedir(), wanted.slice(1)) : wanted
  return findOnPath(expanded, await cliPath())
}
