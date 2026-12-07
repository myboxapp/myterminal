import ssh2 from 'ssh2'
import type { KeyCheck } from './session'

/** Checks a private key file's content (and passphrase) before offering it to a server. */
export function checkKey(data: Buffer, passphrase?: string): KeyCheck {
  const parsed = ssh2.utils.parseKey(data, passphrase)
  if (parsed instanceof Error) {
    if (/no passphrase given/i.test(parsed.message)) return 'needs-passphrase'
    if (/passphrase|integrity check|decrypt/i.test(parsed.message)) return 'bad-passphrase'
    return 'invalid'
  }
  const key = Array.isArray(parsed) ? parsed[0] : parsed
  if (!key) return 'invalid'
  return key.isPrivateKey() ? 'ok' : 'not-private'
}
