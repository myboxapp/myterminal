import { z } from 'zod'
import { idSchema, itemSchema } from './library'

/**
 * How MyTerminal signs in to a server.
 *
 * - auto: ssh-agent, then the default key files (~/.ssh/id_ed25519, id_ecdsa, id_rsa),
 *   then keyboard-interactive / password, like OpenSSH.
 * - key: one key file on disk (the path is stored, never the key).
 * - agent: ssh-agent only (OpenSSH agent or Pageant on Windows).
 * - password: password or keyboard-interactive (2FA codes are asked in the terminal).
 */
export const AUTH_METHODS = ['auto', 'key', 'agent', 'password'] as const
export type AuthMethod = (typeof AUTH_METHODS)[number]
export const authMethodSchema = z.enum(AUTH_METHODS)

export const DEFAULT_SSH_PORT = 22
/** Longest jump-host chain we follow (also guards against loops). */
export const MAX_JUMP_HOPS = 5

const hostSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^\s@/\\]+$/, 'Host cannot contain spaces, @ or slashes')
const usernameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^\s@:]+$/, 'User name cannot contain spaces, @ or :')
const portSchema = z.number().int().min(1).max(65_535)

/** Connection settings of a saved server (everything except its library fields). */
export const serverSettingsSchema = z.object({
  host: hostSchema,
  port: portSchema.default(DEFAULT_SSH_PORT),
  username: usernameSchema,
  authMethod: authMethodSchema.default('auto'),
  /** Private key file on disk. Only the path is stored. */
  keyPath: z.string().trim().max(4_096).nullable().default(null),
  /** Another saved server to connect through (ProxyJump). */
  jumpServerId: idSchema.nullable().default(null),
  /** Folder to `cd` into after login. */
  defaultDir: z.string().trim().max(4_096).default(''),
  /** Command to run after login. */
  startupCommand: z.string().max(10_000).default('')
})
export type ServerSettings = z.output<typeof serverSettingsSchema>

/** A saved server, as the editor sees it. Secrets never leave the main process. */
export const serverSchema = itemSchema.extend({
  settings: serverSettingsSchema,
  /** A password or key passphrase is saved for this server. */
  hasSavedSecret: z.boolean()
})
export type Server = z.infer<typeof serverSchema>

/** keep: leave a saved secret as it is; set: replace it; clear: forget it. */
export const secretChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('keep') }),
  z.object({ action: z.literal('clear') }),
  z.object({ action: z.literal('set'), value: z.string().min(1).max(4_096) })
])
export type SecretChange = z.infer<typeof secretChangeSchema>

export const serverInputSchema = z.object({
  id: idSchema.optional(),
  folderId: idSchema.nullable(),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(20_000).default(''),
  isFavorite: z.boolean().default(false),
  labelIds: z.array(idSchema).max(50).default([]),
  tagNames: z.array(z.string().trim().min(1).max(64)).max(50).default([]),
  settings: serverSettingsSchema,
  secret: secretChangeSchema.default({ action: 'keep' })
})
export type ServerInput = z.input<typeof serverInputSchema>

/** Where a new SSH tab connects to: a saved server, or a one-off `user@host:port`. */
export const sshTargetSchema = z.union([
  z.object({ serverId: idSchema }),
  z.object({
    quick: z.object({
      host: hostSchema,
      port: portSchema.default(DEFAULT_SSH_PORT),
      username: usernameSchema.optional()
    })
  })
])
export type SshTarget = z.input<typeof sshTargetSchema>

/** Runs a command or script instead of an interactive login shell. */
export const sshRunSchema = z.object({
  /** Shown in the terminal before the output. */
  title: z.string().max(200),
  /** The remote command line, already resolved (placeholders filled). */
  command: z.string().min(1).max(1_000_000)
})
export type SshRun = z.infer<typeof sshRunSchema>

/** Body text of a server item: what the sidebar shows and search indexes. */
export function serverAddress(settings: Pick<ServerSettings, 'host' | 'port' | 'username'>) {
  const host = settings.host.includes(':') ? `[${settings.host}]` : settings.host
  const port = settings.port && settings.port !== DEFAULT_SSH_PORT ? `:${settings.port}` : ''
  return `${settings.username}@${host}${port}`
}

export interface QuickTarget {
  host: string
  port: number
  username?: string
}

/**
 * Parses what people type into a quick-connect box:
 * `host`, `user@host`, `user@host:2222`, `[::1]:22`, `ssh -p 2222 user@host`,
 * `ssh://user@host:2222`. Returns null when it doesn't look like a host.
 */
export function parseQuickConnect(input: string): QuickTarget | null {
  let text = input.trim()
  if (!text) return null
  let port: number | undefined
  text = text.replace(/^ssh:\/\//i, '')
  if (/^ssh\s/i.test(text)) {
    const words = text.split(/\s+/).slice(1)
    let target: string | undefined
    for (let i = 0; i < words.length; i++) {
      const word = words[i] as string
      if (word === '-p') port = Number(words[++i])
      else if (word.startsWith('-p') && /^\d+$/.test(word.slice(2))) port = Number(word.slice(2))
      else if (word.startsWith('-')) {
        // Options with a value we don't use.
        if (/^-[lioJFLRDEcmOQSWwb]$/.test(word)) i++
      } else target ??= word
    }
    if (!target) return null
    text = target
  }
  text = text.replace(/\/$/, '')

  let username: string | undefined
  const at = text.lastIndexOf('@')
  if (at >= 0) {
    username = text.slice(0, at)
    text = text.slice(at + 1)
    if (!username || /[\s:]/.test(username)) return null
  }

  let host = text
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(text)
  if (bracketed) {
    host = bracketed[1] as string
    if (bracketed[2]) port ??= Number(bracketed[2])
  } else {
    const colons = text.split(':').length - 1
    if (colons === 1) {
      const [h, p] = text.split(':') as [string, string]
      if (!/^\d+$/.test(p)) return null
      host = h
      port ??= Number(p)
    }
    // More than one colon: a bare IPv6 address without a port.
  }
  if (!host || /[\s@/\\]/.test(host)) return null
  const finalPort = port ?? DEFAULT_SSH_PORT
  if (!Number.isInteger(finalPort) || finalPort < 1 || finalPort > 65_535) return null
  return { host, port: finalPort, ...(username ? { username } : {}) }
}

/** One `Host` entry found in ~/.ssh/config, ready to become a saved server. */
export const sshConfigHostSchema = z.object({
  alias: z.string(),
  host: z.string(),
  port: z.number().int(),
  username: z.string(),
  keyPath: z.string().nullable(),
  /** Alias of the jump host, when it is another entry of the same file. */
  jumpAlias: z.string().nullable(),
  /** Already in the library (same user, host and port). */
  exists: z.boolean()
})
export type SshConfigHost = z.infer<typeof sshConfigHostSchema>

/**
 * POSIX single-quote escaping, for building remote command lines:
 * `it's` becomes `'it'\''s'`.
 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

/** Script languages that can run on a (POSIX) server over SSH. */
export const REMOTE_LANGUAGES = ['bash', 'sh', 'zsh'] as const

/**
 * The command line that runs a saved item on a server. Commands go to the login
 * shell as typed; scripts run with their interpreter. Returns null for scripts that
 * can't run on a POSIX server (PowerShell, cmd).
 */
export function remoteCommandFor(
  kind: 'command' | 'snippet' | 'script',
  body: string,
  language: string | null
): string | null {
  if (kind !== 'script') return body
  const interpreter = language ?? 'sh'
  if (!(REMOTE_LANGUAGES as readonly string[]).includes(interpreter)) return null
  return `${interpreter} -c ${shellQuote(body)} ${interpreter}`
}
