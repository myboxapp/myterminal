import { DEFAULT_SSH_PORT } from '@shared/ssh'

/** A concrete host from an OpenSSH client config file. */
export interface ConfigHost {
  alias: string
  host: string
  port: number
  username: string
  keyPath: string | null
  /** ProxyJump target: the alias (or host) of the first jump host. */
  jump: string | null
}

interface Block {
  patterns: string[]
  options: Map<string, string>
}

function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replaceAll('*', '.*').replaceAll('?', '.')}$`, 'i').test(value)
}

function blockMatches(patterns: string[], alias: string): boolean {
  let matched = false
  for (const raw of patterns) {
    const negated = raw.startsWith('!')
    if (globMatch(negated ? raw.slice(1) : raw, alias)) {
      if (negated) return false
      matched = true
    }
  }
  return matched
}

function unquote(value: string): string {
  const v = value.trim()
  return v.length >= 2 && v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v
}

/** Splits a config into Host blocks. `Match` blocks are skipped (they need runtime facts). */
function parseBlocks(text: string): Block[] {
  const blocks: Block[] = []
  let current: Block | null = { patterns: ['*'], options: new Map() } // options before any Host
  blocks.push(current)
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(\S+?)(?:\s*=\s*|\s+)(.*)$/.exec(line)
    if (!match) continue
    const key = (match[1] as string).toLowerCase()
    const value = (match[2] as string).trim()
    if (key === 'host') {
      current = { patterns: value.split(/\s+/).map(unquote).filter(Boolean), options: new Map() }
      blocks.push(current)
    } else if (key === 'match') {
      current = null
    } else if (current && !current.options.has(key)) {
      // First value wins inside a block, as in OpenSSH.
      current.options.set(key, value)
    }
  }
  return blocks
}

/**
 * Lists the concrete hosts of an OpenSSH config (`Host` entries without
 * wildcards), with their effective settings. As in OpenSSH, for each option
 * the first matching block that sets it wins, so `Host *` defaults at the end
 * fill in what a host leaves out.
 */
export function parseSshConfig(text: string, defaultUser: string): ConfigHost[] {
  const blocks = parseBlocks(text)
  const aliases: string[] = []
  for (const block of blocks.slice(1)) {
    for (const pattern of block.patterns) {
      if (pattern.startsWith('!') || /[*?]/.test(pattern)) continue
      if (!aliases.some((a) => a.toLowerCase() === pattern.toLowerCase())) aliases.push(pattern)
    }
  }

  return aliases.map((alias) => {
    const options = new Map<string, string>()
    for (const block of blocks) {
      if (!blockMatches(block.patterns, alias)) continue
      for (const [key, value] of block.options) if (!options.has(key)) options.set(key, value)
    }
    const hostName = unquote(options.get('hostname') ?? alias).replaceAll('%h', alias)
    const port = Number(options.get('port'))
    const jump = options.get('proxyjump')
    const firstJump = jump && jump.toLowerCase() !== 'none' ? (jump.split(',')[0] ?? '').trim() : ''
    const identity = options.get('identityfile')
    return {
      alias,
      host: hostName,
      port: Number.isInteger(port) && port > 0 && port < 65_536 ? port : DEFAULT_SSH_PORT,
      username: unquote(options.get('user') ?? defaultUser),
      keyPath: identity ? unquote(identity) : null,
      jump: firstJump || null
    }
  })
}
