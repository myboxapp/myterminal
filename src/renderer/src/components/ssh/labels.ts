import type { AuthMethod } from '@shared/ssh'

export const AUTH_LABELS: Record<AuthMethod, string> = {
  auto: 'Automatic (agent, keys, then password)',
  key: 'Key file',
  agent: 'SSH agent (OpenSSH agent or Pageant)',
  password: 'Password or 2FA prompt'
}
