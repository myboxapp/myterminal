import { existsSync, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { ShellProfile } from '@shared/ipc-contract'

export interface ShellEnv {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  exists: (path: string) => boolean
  readFile: (path: string) => string | null
}

const defaultEnv: ShellEnv = {
  platform: process.platform,
  env: process.env,
  exists: existsSync,
  readFile: (path) => {
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  }
}

function findOnPath(command: string, sys: ShellEnv): string | null {
  const pathVar = sys.env['PATH'] ?? sys.env['Path'] ?? ''
  const sep = sys.platform === 'win32' ? ';' : delimiter
  for (const dir of pathVar.split(sep)) {
    if (!dir) continue
    const candidate = sys.platform === 'win32' ? `${dir}\\${command}` : join(dir, command)
    if (sys.exists(candidate)) return candidate
  }
  return null
}

function windowsProfiles(sys: ShellEnv): ShellProfile[] {
  const systemRoot = sys.env['SystemRoot'] ?? sys.env['SYSTEMROOT'] ?? 'C:\\Windows'
  const profiles: ShellProfile[] = []

  // Prefer PowerShell 7 (pwsh) when installed, else Windows PowerShell 5.1.
  const pwsh = findOnPath('pwsh.exe', sys)
  const winPs = `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
  const powershell = pwsh ?? (sys.exists(winPs) ? winPs : 'powershell.exe')
  profiles.push({
    id: 'powershell',
    name: pwsh ? 'PowerShell 7' : 'PowerShell',
    command: powershell,
    args: ['-NoLogo'],
    isDefault: true
  })

  const cmd = sys.env['ComSpec'] ?? sys.env['COMSPEC'] ?? `${systemRoot}\\System32\\cmd.exe`
  profiles.push({ id: 'cmd', name: 'Command Prompt', command: cmd, args: [], isDefault: false })

  return profiles
}

const UNIX_SHELLS: { id: string; name: string; binary: string }[] = [
  { id: 'bash', name: 'bash', binary: 'bash' },
  { id: 'zsh', name: 'zsh', binary: 'zsh' },
  { id: 'sh', name: 'sh', binary: 'sh' }
]

function unixProfiles(sys: ShellEnv): ShellProfile[] {
  const listed = (sys.readFile('/etc/shells') ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('/'))

  const loginShell = sys.env['SHELL'] ?? ''
  const profiles: ShellProfile[] = []

  for (const shell of UNIX_SHELLS) {
    const path =
      listed.find((p) => p.endsWith(`/${shell.binary}`) && sys.exists(p)) ??
      findOnPath(shell.binary, sys)
    if (!path) continue
    profiles.push({
      id: shell.id,
      name: shell.name,
      command: path,
      // bash and zsh start as login shells so the user's profile files load.
      args: shell.id === 'sh' ? [] : ['-l'],
      isDefault: false
    })
  }

  const loginName = loginShell.split('/').pop()
  const preferred =
    profiles.find((p) => p.id === loginName) ?? profiles.find((p) => p.id === 'bash') ?? profiles[0]
  if (preferred) preferred.isDefault = true
  return profiles
}

/** Shell profiles available on this machine. The first default is used for new tabs. */
export function detectShellProfiles(sys: ShellEnv = defaultEnv): ShellProfile[] {
  return sys.platform === 'win32' ? windowsProfiles(sys) : unixProfiles(sys)
}
