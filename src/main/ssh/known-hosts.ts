import { createHash, createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Db } from '../db/connection'

/** A server's public host key, as received during the SSH handshake. */
export interface HostKey {
  type: string
  /** Base64 of the SSH wire-format key blob (as in known_hosts files). */
  data: string
  /** OpenSSH-style `SHA256:...` fingerprint. */
  fingerprint: string
}

export function hostKeyFromBlob(blob: Buffer): HostKey {
  let type = 'unknown'
  if (blob.length >= 4) {
    const length = blob.readUInt32BE(0)
    if (length > 0 && length < 64 && blob.length >= 4 + length) {
      type = blob.subarray(4, 4 + length).toString('latin1')
    }
  }
  return { type, data: blob.toString('base64'), fingerprint: fingerprintOf(blob) }
}

export function fingerprintOf(blob: Buffer): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}

export type HostKeyStatus =
  /** The same key was trusted before. */
  | { status: 'trusted' }
  /** Never seen: ask the user (trust on first use). */
  | { status: 'unknown'; otherTypes: string[] }
  /** A different key of the same type was trusted before: possible attack. */
  | { status: 'changed'; previous: { fingerprint: string; firstSeenAt: number } }

/** Host keys MyTerminal trusts, stored in the library database. */
export class KnownHosts {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now
  ) {}

  check(host: string, port: number, key: HostKey): HostKeyStatus {
    const rows = this.db
      .prepare(
        'SELECT key_type, key_data, fingerprint, first_seen_at FROM known_hosts WHERE host = ? AND port = ?'
      )
      .all(host, port) as {
      key_type: string
      key_data: string
      fingerprint: string
      first_seen_at: number
    }[]
    const sameType = rows.find((r) => r.key_type === key.type)
    if (!sameType) return { status: 'unknown', otherTypes: rows.map((r) => r.key_type) }
    if (sameType.key_data === key.data) return { status: 'trusted' }
    return {
      status: 'changed',
      previous: { fingerprint: sameType.fingerprint, firstSeenAt: sameType.first_seen_at }
    }
  }

  trust(host: string, port: number, key: HostKey): void {
    this.db
      .prepare(
        `INSERT INTO known_hosts (host, port, key_type, key_data, fingerprint, first_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(host, port, key_type) DO UPDATE SET key_data = excluded.key_data,
           fingerprint = excluded.fingerprint, first_seen_at = excluded.first_seen_at`
      )
      .run(host, port, key.type, key.data, key.fingerprint, this.now())
  }

  /** Forgets every key of a host (after the user confirms a legitimate key change). */
  forget(host: string, port: number): number {
    return this.db.prepare('DELETE FROM known_hosts WHERE host = ? AND port = ?').run(host, port)
      .changes
  }
}

/** The name a host goes by in known_hosts files: `host`, or `[host]:port` off port 22. */
export function knownHostsName(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replaceAll('*', '.*').replaceAll('?', '.')}$`, 'i')
}

function hostMatches(field: string, name: string): boolean {
  if (field.startsWith('|1|')) {
    const [, , salt, hash] = field.split('|')
    if (!salt || !hash) return false
    const digest = createHmac('sha1', Buffer.from(salt, 'base64')).update(name).digest('base64')
    return digest === hash
  }
  let matched = false
  for (const raw of field.split(',')) {
    const negated = raw.startsWith('!')
    const pattern = negated ? raw.slice(1) : raw
    if (globToRegExp(pattern).test(name)) {
      if (negated) return false
      matched = true
    }
  }
  return matched
}

/**
 * True when an OpenSSH known_hosts file already lists this exact key for the
 * host, so servers you already use with OpenSSH don't prompt again. Only
 * positive matches count; a mismatch there is left to MyTerminal's own check.
 */
export function matchesOpenSshKnownHosts(
  content: string,
  host: string,
  port: number,
  key: HostKey
): boolean {
  const name = knownHostsName(host, port)
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('@')) continue
    const [hosts, type, data] = trimmed.split(/\s+/)
    if (!hosts || type !== key.type || data !== key.data) continue
    if (hostMatches(hosts, name)) return true
  }
  return false
}

export async function readOpenSshKnownHosts(): Promise<string> {
  try {
    return await readFile(join(homedir(), '.ssh', 'known_hosts'), 'utf8')
  } catch {
    return ''
  }
}
