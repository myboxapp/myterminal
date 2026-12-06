import { describe, expect, it } from 'vitest'
import { detectShellProfiles, type ShellEnv } from '../../src/main/pty/shells'

function sys(partial: Partial<ShellEnv> & { files?: string[] }): ShellEnv {
  const files = new Set(partial.files ?? [])
  return {
    platform: 'linux',
    env: {},
    exists: (p) => files.has(p),
    readFile: () => null,
    ...partial
  }
}

describe('detectShellProfiles', () => {
  it('offers PowerShell (default) and cmd on Windows', () => {
    const profiles = detectShellProfiles(
      sys({
        platform: 'win32',
        env: { SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\system32\\cmd.exe', PATH: '' },
        files: ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe']
      })
    )
    expect(profiles.map((p) => [p.id, p.isDefault])).toEqual([
      ['powershell', true],
      ['cmd', false]
    ])
    expect(profiles[0]?.command).toContain('powershell.exe')
  })

  it('prefers PowerShell 7 when pwsh is on PATH', () => {
    const profiles = detectShellProfiles(
      sys({
        platform: 'win32',
        env: { SystemRoot: 'C:\\Windows', PATH: 'C:\\Program Files\\PowerShell\\7' },
        files: ['C:\\Program Files\\PowerShell\\7\\pwsh.exe']
      })
    )
    expect(profiles[0]).toMatchObject({
      name: 'PowerShell 7',
      command: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
    })
  })

  it('lists bash, zsh and sh on Linux and defaults to the login shell', () => {
    const profiles = detectShellProfiles(
      sys({
        env: { SHELL: '/usr/bin/zsh', PATH: '/usr/bin:/bin' },
        readFile: () => '# comment\n/bin/sh\n/bin/bash\n/usr/bin/zsh\n',
        files: ['/bin/sh', '/bin/bash', '/usr/bin/zsh']
      })
    )
    expect(profiles.map((p) => p.id)).toEqual(['bash', 'zsh', 'sh'])
    expect(profiles.find((p) => p.isDefault)?.id).toBe('zsh')
    expect(profiles.find((p) => p.id === 'bash')?.args).toEqual(['-l'])
  })

  it('falls back to bash when the login shell is not listed', () => {
    const profiles = detectShellProfiles(
      sys({ env: { SHELL: '/usr/bin/fish', PATH: '/bin' }, files: ['/bin/bash', '/bin/sh'] })
    )
    expect(profiles.find((p) => p.isDefault)?.id).toBe('bash')
  })
})
