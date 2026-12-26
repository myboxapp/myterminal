import { z } from 'zod'
import { idSchema } from './library'

// ---- SFTP ---------------------------------------------------------------------------

/** A remote path. SFTP paths are POSIX style, even on Windows servers (`/C:/Users`). */
export const remotePathSchema = z.string().min(1).max(4_096)

export const remoteEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  type: z.enum(['file', 'dir', 'link', 'other']),
  /** For links: whether the target is a folder (links to folders can be opened). */
  linkToDir: z.boolean(),
  size: z.number(),
  /** Modified time, ms since the epoch. */
  mtime: z.number(),
  /** Permission bits (e.g. 0o644). */
  mode: z.number().int()
})
export type RemoteEntry = z.infer<typeof remoteEntrySchema>

export const TRANSFER_STATES = ['running', 'done', 'failed', 'cancelled'] as const
export type TransferState = (typeof TRANSFER_STATES)[number]

export const transferSchema = z.object({
  id: z.string(),
  sessionId: z.string(),
  direction: z.enum(['upload', 'download']),
  /** File or folder name shown in the list. */
  name: z.string(),
  /** Where it goes: a remote folder for uploads, a local folder for downloads. */
  destination: z.string(),
  files: z.number().int(),
  totalBytes: z.number(),
  doneBytes: z.number(),
  state: z.enum(TRANSFER_STATES),
  error: z.string().optional()
})
export type Transfer = z.infer<typeof transferSchema>

/** `rwxr-xr-x` for a mode like 0o755. */
export function formatMode(mode: number): string {
  const bits = 'rwxrwxrwx'
  let out = ''
  for (let i = 0; i < 9; i++) out += mode & (1 << (8 - i)) ? bits[i] : '-'
  return out
}

/** Parses `755`, `0755` or `rwxr-xr-x` into permission bits; null when invalid. */
export function parseMode(text: string): number | null {
  const t = text.trim()
  if (/^0?[0-7]{3}$/.test(t)) return parseInt(t, 8)
  if (/^[r-][w-][xsS-][r-][w-][xsS-][r-][w-][xtT-]$/.test(t)) {
    let mode = 0
    for (let i = 0; i < 9; i++)
      if ((t[i] as string) !== '-' && !/[ST]/.test(t[i] as string)) mode |= 1 << (8 - i)
    return mode
  }
  return null
}

/** Human-readable size: 0 B, 12 KB, 3.4 MB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

/** POSIX join for remote paths. */
export function remoteJoin(dir: string, name: string): string {
  if (dir === '/' || dir === '') return `/${name}`
  return `${dir.replace(/\/+$/, '')}/${name}`
}

/** Parent of a remote path (`/` stays `/`). */
export function remoteParent(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  if (index <= 0) return '/'
  return trimmed.slice(0, index)
}

/** A name that is safe to create in a folder: no slashes, not `.` or `..`. */
export const fileNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((n) => !n.includes('/') && n !== '.' && n !== '..', 'Not a valid file name')

// ---- port forwarding ----------------------------------------------------------------

/**
 * - local (ssh -L): listen on this computer, connect from the server to target.
 * - remote (ssh -R): the server listens, connections come back to target here.
 * - dynamic (ssh -D): a SOCKS5 proxy on this computer, exiting at the server.
 */
export const FORWARD_TYPES = ['local', 'remote', 'dynamic'] as const
export type ForwardType = (typeof FORWARD_TYPES)[number]

const hostSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^\s/\\@]+$/, 'Host cannot contain spaces, slashes or @')
const portSchema = z.number().int().min(1).max(65_535)
/** Port 0 asks the system (local) or the server (remote) to pick a free port. */
const bindPortSchema = z.number().int().min(0).max(65_535)

export const forwardSpecSchema = z
  .object({
    type: z.enum(FORWARD_TYPES),
    bindHost: hostSchema.default('127.0.0.1'),
    bindPort: bindPortSchema,
    /** Not used by dynamic forwards. */
    targetHost: hostSchema.nullable().default(null),
    targetPort: portSchema.nullable().default(null)
  })
  .refine((f) => f.type === 'dynamic' || (f.targetHost !== null && f.targetPort !== null), {
    message: 'Local and remote forwards need a target host and port',
    path: ['targetHost']
  })
export type ForwardSpec = z.output<typeof forwardSpecSchema>

export const savedForwardSchema = z.object({
  id: idSchema,
  serverId: idSchema,
  name: z.string(),
  spec: forwardSpecSchema,
  autoStart: z.boolean()
})
export type SavedForward = z.infer<typeof savedForwardSchema>

export const forwardInputSchema = z.object({
  id: idSchema.optional(),
  serverId: idSchema,
  name: z.string().trim().max(100).default(''),
  spec: forwardSpecSchema,
  autoStart: z.boolean().default(false)
})
export type ForwardInput = z.input<typeof forwardInputSchema>

export const TUNNEL_STATES = ['starting', 'active', 'failed', 'stopped'] as const
export type TunnelState = (typeof TUNNEL_STATES)[number]

export const tunnelStatusSchema = z.object({
  /** Unique per session: the saved forward's id, or a temporary id. */
  key: z.string(),
  sessionId: z.string(),
  forwardId: idSchema.nullable(),
  name: z.string(),
  spec: forwardSpecSchema,
  state: z.enum(TUNNEL_STATES),
  /** The port actually listened on (when bindPort was 0). */
  boundPort: z.number().int().nullable(),
  connections: z.number().int(),
  totalConnections: z.number().int(),
  error: z.string().optional()
})
export type TunnelStatus = z.infer<typeof tunnelStatusSchema>

const bracket = (host: string) => (host.includes(':') ? `[${host}]` : host)

/** `L 127.0.0.1:5433 → db:5432`, `R 0.0.0.0:8080 → localhost:3000`, `D 127.0.0.1:1080`. */
export function describeForward(spec: ForwardSpec, boundPort?: number | null): string {
  const bind = `${bracket(spec.bindHost)}:${boundPort ?? spec.bindPort}`
  if (spec.type === 'dynamic') return `SOCKS ${bind}`
  return `${bind} → ${bracket(spec.targetHost ?? '')}:${spec.targetPort ?? ''}`
}

/** True when a listener would be reachable from other machines. */
export function isPublicBind(host: string): boolean {
  return !['127.0.0.1', 'localhost', '::1'].includes(host.toLowerCase())
}

/**
 * The http:// address that reaches a local forward from this computer. Null for
 * other types, which have nothing here to open, and while the port is unknown.
 */
export function forwardUrl(spec: ForwardSpec, boundPort?: number | null): string | null {
  const port = boundPort ?? spec.bindPort
  if (spec.type !== 'local' || port === 0) return null
  // "All interfaces" is an address to listen on, not one to visit.
  const host =
    spec.bindHost === '0.0.0.0' || spec.bindHost === '*'
      ? '127.0.0.1'
      : spec.bindHost === '::'
        ? '::1'
        : spec.bindHost
  try {
    return new URL(`http://${bracket(host)}:${port}/`).href
  } catch {
    return null
  }
}

/** The matching OpenSSH option, for people who think in `ssh -L`. */
export function forwardToSshFlag(spec: ForwardSpec): string {
  const bind = `${bracket(spec.bindHost)}:${spec.bindPort}`
  if (spec.type === 'dynamic') return `-D ${bind}`
  const target = `${bracket(spec.targetHost ?? '')}:${spec.targetPort ?? ''}`
  return `${spec.type === 'local' ? '-L' : '-R'} ${bind}:${target}`
}

/**
 * Parses an OpenSSH-style forward: `5433:db:5432`, `127.0.0.1:5433:db:5432`,
 * `-L 8080:localhost:80`, `-R 9000:localhost:3000`, `-D 1080`.
 * `type` is used when the text has no -L/-R/-D flag.
 */
export function parseForward(text: string, type: ForwardType): ForwardSpec | null {
  let t = text.trim()
  const flag = /^-([LRD])\s*/.exec(t)
  if (flag) {
    type = flag[1] === 'L' ? 'local' : flag[1] === 'R' ? 'remote' : 'dynamic'
    t = t.slice(flag[0].length)
  }
  // Split on colons outside [brackets].
  const parts: string[] = []
  let current = ''
  let depth = 0
  for (const ch of t) {
    if (ch === '[') depth++
    else if (ch === ']') depth--
    else if (ch === ':' && depth === 0) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  parts.push(current)
  for (let i = 0; i < parts.length; i++) parts[i] = (parts[i] as string).replace(/^\[(.*)\]$/, '$1')
  const port = (s: string | undefined) => (s && /^\d{1,5}$/.test(s) ? Number(s) : null)

  let bindHost = '127.0.0.1'
  let bindPort: number | null
  let targetHost: string | null = null
  let targetPort: number | null = null
  if (type === 'dynamic') {
    if (parts.length === 1) bindPort = port(parts[0])
    else if (parts.length === 2) {
      bindHost = parts[0] as string
      bindPort = port(parts[1])
    } else return null
  } else {
    if (parts.length === 3) {
      bindPort = port(parts[0])
      targetHost = parts[1] as string
      targetPort = port(parts[2])
    } else if (parts.length === 4) {
      bindHost = parts[0] as string
      bindPort = port(parts[1])
      targetHost = parts[2] as string
      targetPort = port(parts[3])
    } else return null
    if (targetPort === null) return null
  }
  if (bindPort === null) return null
  const parsed = forwardSpecSchema.safeParse({ type, bindHost, bindPort, targetHost, targetPort })
  return parsed.success ? parsed.data : null
}
