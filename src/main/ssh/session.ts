import { StringDecoder } from 'node:string_decoder'
import type { Duplex } from 'node:stream'
import type { AuthenticationType, Client, ClientChannel, ConnectConfig } from 'ssh2'
import type { AuthMethod } from '@shared/ssh'
import { shellQuote } from '@shared/ssh'
import { hostKeyFromBlob, type HostKey, type HostKeyStatus } from './known-hosts'
import { LineReader } from './line-reader'

/** One server on the way to the target (jump hosts first). */
export interface Hop {
  /** Name shown in messages: the saved server's name, or user@host. */
  label: string
  host: string
  port: number
  /** Asked in the terminal when missing (quick connect without a user name). */
  username: string | null
  authMethod: AuthMethod
  keyPath: string | null
  /** Saved password or key passphrase, decrypted. */
  secret: string | null
  defaultDir: string
  startupCommand: string
}

/** Where output goes; the same shape as a local PTY's sink. */
export interface SessionSink {
  ownerId: number
  isDestroyed(): boolean
  data(sessionId: string, data: string): void
  exit(sessionId: string, exitCode: number): void
}

/** Private key, as found on disk, before ssh2 parses it. */
export type KeyCheck = 'ok' | 'needs-passphrase' | 'bad-passphrase' | 'not-private' | 'invalid'

export interface SshDeps {
  createClient(): Client
  readFile(path: string): Promise<Buffer>
  /** Expands `~` and returns the default key files that exist (id_ed25519, ...). */
  expandPath(path: string): string
  defaultKeyPaths(): Promise<string[]>
  /** ssh-agent endpoints to try, in order (socket path, Windows pipe, 'pageant'). */
  agents(): string[]
  checkKey(data: Buffer, passphrase?: string): KeyCheck
  hostKeys: {
    check(host: string, port: number, key: HostKey): HostKeyStatus
    trust(host: string, port: number, key: HostKey): void
    forget(host: string, port: number): void
    /** True when OpenSSH's own known_hosts already lists this key. */
    knownToOpenSsh(host: string, port: number, key: HostKey): Promise<boolean>
  }
  /** Ends the session's lifetime in the manager. */
  onClosed(sessionId: string): void
  /** The shell (or command) is up; the target connection can carry SFTP and tunnels. */
  onReady?(sessionId: string): void
}

export interface SessionOptions {
  sessionId: string
  /** Jump hosts first, target last. */
  hops: Hop[]
  cols: number
  rows: number
  sink: SessionSink
  /** Run this command instead of a login shell. */
  run?: { title: string; command: string }
  /** The saved server this session connects to (absent for quick connect). */
  serverId?: string
}

/** OpenSSH exits with 255 when the connection itself fails. */
export const CONNECTION_FAILED = 255
/** Time allowed to reach a server and start the handshake (prompts don't count). */
export const CONNECT_TIMEOUT_MS = 20_000
const MAX_PASSWORD_TRIES = 3

const dim = (s: string) => `\x1b[90m${s}\x1b[0m`
const red = (s: string) => `\x1b[31m${s}\x1b[0m`
const yellow = (s: string) => `\x1b[33m${s}\x1b[0m`
const bold = (s: string) => `\x1b[1m${s}\x1b[0m`

class Cancelled extends Error {
  constructor() {
    super('Cancelled')
  }
}

interface AuthAttempt {
  type: AuthenticationType | 'none'
  build: () => Promise<Record<string, unknown> | null>
}

/**
 * One SSH terminal: connects through any jump hosts, asks for whatever the
 * servers need (host key confirmation, passwords, passphrases, 2FA codes)
 * inside the terminal itself, then pipes a shell (or a command) to the tab.
 */
export class SshSession {
  readonly id: string
  readonly sink: SessionSink
  readonly serverId: string | null
  /** The connection to the target server, once the shell is open. */
  connection: Client | null = null
  private readonly hops: Hop[]
  private readonly reader: LineReader
  private readonly clients: Client[] = []
  private channel: ClientChannel | null = null
  private cols: number
  private rows: number
  private closed = false
  private exitCode: number | null = null
  private lastError: Error | null = null

  constructor(
    options: SessionOptions,
    private readonly deps: SshDeps
  ) {
    this.id = options.sessionId
    this.sink = options.sink
    this.serverId = options.serverId ?? null
    this.hops = options.hops
    this.cols = options.cols
    this.rows = options.rows
    this.reader = new LineReader((text) => this.print(text))
    void this.start(options.run)
  }

  /** user@host of the target, for titles and messages. */
  get targetLabel(): string {
    return (this.hops.at(-1) as Hop).label
  }

  // ---- terminal I/O ------------------------------------------------------------

  private print(text: string): void {
    if (!this.closed && !this.sink.isDestroyed()) this.sink.data(this.id, text)
  }

  private line(text: string): void {
    this.print(`${text}\r\n`)
  }

  write(data: string): void {
    if (this.closed) return
    if (this.channel) {
      this.channel.write(data)
      return
    }
    if (this.reader.input(data)) return
    // Ctrl+C while connecting gives up.
    if (data.includes('\x03')) this.fail(new Cancelled())
  }

  resize(cols: number, rows: number): void {
    this.cols = cols
    this.rows = rows
    this.channel?.setWindow(rows, cols, 0, 0)
  }

  kill(): void {
    this.close(null)
  }

  // ---- lifecycle -------------------------------------------------------------------

  private async start(run?: { title: string; command: string }): Promise<void> {
    try {
      const client = await this.connectChain()
      if (run) await this.runCommand(client, run)
      else await this.openShell(client)
      if (this.closed) return
      this.connection = client
      this.deps.onReady?.(this.id)
    } catch (error) {
      this.fail(error)
    }
  }

  private fail(error: unknown): void {
    if (this.closed) return
    this.reader.cancel()
    if (error instanceof Cancelled) this.line(`\r\n${yellow('Cancelled.')}`)
    else this.line(`\r\n${red(describeError(error))}`)
    this.close(CONNECTION_FAILED)
  }

  private close(exitCode: number | null): void {
    if (this.closed) return
    this.reader.cancel()
    this.closed = true
    this.connection = null
    try {
      this.channel?.close()
    } catch {
      // Already closed.
    }
    for (const client of [...this.clients].reverse()) client.end()
    this.deps.onClosed(this.id)
    if (exitCode !== null && !this.sink.isDestroyed()) this.sink.exit(this.id, exitCode)
  }

  // ---- connecting -------------------------------------------------------------------

  private async connectChain(): Promise<Client> {
    let sock: Duplex | undefined
    let client: Client | undefined
    for (let i = 0; i < this.hops.length; i++) {
      const hop = this.hops[i] as Hop
      const via = i > 0 ? ` via ${(this.hops[i - 1] as Hop).label}` : ''
      if (!hop.username) {
        const name = await this.reader.ask(`Login as for ${hop.host}: `, true)
        if (!name?.trim()) throw new Cancelled()
        hop.username = name.trim()
      }
      this.line(dim(`Connecting to ${hop.username}@${hostLabel(hop)}${via}...`))
      client = await this.connectHop(hop, sock)
      this.clients.push(client)
      const next = this.hops[i + 1]
      if (next) sock = await forwardOut(client, next.host, next.port)
    }
    if (!client) throw new Error('Nothing to connect to')
    return client
  }

  private connectHop(hop: Hop, sock: Duplex | undefined): Promise<Client> {
    const client = this.deps.createClient()
    return new Promise<Client>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(() => {
        settle(new Error(`Timed out connecting to ${hostLabel(hop)}`))
      }, CONNECT_TIMEOUT_MS)
      const stopTimer = () => {
        clearTimeout(timer)
        timer = undefined
      }
      const settle = (error: Error | null) => {
        if (settled) return
        settled = true
        stopTimer()
        if (error) {
          client.end()
          reject(error)
        } else resolve(client)
      }

      client.on('ready', () => settle(null))
      client.on('error', (error: Error & { level?: string }) => {
        // ssh2 reports a missing agent this way, then tries the next method.
        if (error.level === 'agent') {
          if (hop.authMethod === 'agent') this.line(yellow(`ssh-agent: ${error.message}`))
          return
        }
        if (settled) this.lastError = error
        settle(error)
      })
      client.on('close', () => {
        if (!settled) settle(new Error(`Connection to ${hostLabel(hop)} closed`))
        else if (!this.closed) this.onConnectionLost(hop)
      })
      client.on('banner', (message: string) => this.print(message.replace(/\r?\n/g, '\r\n')))

      const auth = this.authPlan(hop)
      const config: ConnectConfig = {
        host: hop.host,
        port: hop.port,
        username: hop.username ?? '',
        readyTimeout: 0, // our own timer covers reaching the server; prompts can take a while
        keepaliveInterval: 15_000,
        keepaliveCountMax: 4,
        ...(sock ? { sock } : {}),
        hostVerifier: (blob: Buffer, verify: (ok: boolean) => void) => {
          stopTimer()
          this.verifyHost(hop, hostKeyFromBlob(blob)).then(verify, (error: unknown) => {
            if (error instanceof Cancelled) settle(error)
            verify(false)
          })
        },
        authHandler: (
          methodsLeft: AuthenticationType[] | null,
          _partialSuccess: boolean | null,
          next: (attempt: unknown) => void
        ) => {
          void auth(methodsLeft).then(next, (error: unknown) => {
            if (error instanceof Cancelled) settle(error)
            next(false)
          })
        }
      } as ConnectConfig
      try {
        client.connect(config)
      } catch (error) {
        settle(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private onConnectionLost(hop: Hop): void {
    if (this.closed) return
    const reason = this.lastError ? ` (${describeError(this.lastError)})` : ''
    this.line(`\r\n${yellow(`Connection to ${hop.label} lost${reason}.`)}`)
    this.close(CONNECTION_FAILED)
  }

  // ---- host keys -------------------------------------------------------------------

  private async verifyHost(hop: Hop, key: HostKey): Promise<boolean> {
    const known = this.deps.hostKeys.check(hop.host, hop.port, key)
    if (known.status === 'trusted') return true
    if (
      known.status === 'unknown' &&
      (await this.deps.hostKeys.knownToOpenSsh(hop.host, hop.port, key))
    ) {
      this.deps.hostKeys.trust(hop.host, hop.port, key)
      return true
    }

    if (known.status === 'changed') {
      const banner = '@'.repeat(59)
      this.line(red(banner))
      this.line(red('@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @'))
      this.line(red(banner))
      this.line(`The ${key.type} key of ${bold(hostLabel(hop))} is not the one you trusted before.`)
      this.line('Someone could be intercepting this connection (man-in-the-middle attack),')
      this.line('or the server was reinstalled or its key was replaced.')
      this.line(`  Trusted before: ${known.previous.fingerprint}`)
      this.line(`  Offered now:    ${key.fingerprint}`)
      this.line("Check the new fingerprint with the server's administrator.")
      const answer = await this.reader.ask(
        `Type ${bold('replace')} to trust the new key, or press Enter to disconnect: `,
        true
      )
      if (answer?.trim().toLowerCase() !== 'replace') throw new Cancelled()
      this.deps.hostKeys.forget(hop.host, hop.port)
      this.deps.hostKeys.trust(hop.host, hop.port, key)
      return true
    }

    this.line(`The authenticity of host ${bold(hostLabel(hop))} can't be established.`)
    if (known.otherTypes.length > 0) {
      this.line(dim(`(A ${known.otherTypes.join(', ')} key is known for this host.)`))
    }
    this.line(`${key.type} key fingerprint is ${key.fingerprint}.`)
    for (;;) {
      const answer = await this.reader.ask(
        'Are you sure you want to continue connecting (yes/no)? ',
        true
      )
      const word = answer?.trim().toLowerCase()
      if (word === 'yes' || word === 'y') {
        this.deps.hostKeys.trust(hop.host, hop.port, key)
        this.line(dim(`Saved the ${key.type} key of ${hostLabel(hop)} to the trusted hosts.`))
        return true
      }
      if (answer === null || word === 'no' || word === 'n') throw new Cancelled()
    }
  }

  // ---- authentication -------------------------------------------------------------

  /**
   * Builds the sequence of sign-in attempts for one server, like OpenSSH:
   * none (to learn the allowed methods), agent, key files, keyboard-interactive,
   * then password. Each call returns the next attempt the server accepts.
   */
  private authPlan(hop: Hop): (methodsLeft: AuthenticationType[] | null) => Promise<unknown> {
    const username = (): string => hop.username ?? ''
    const attempts: AuthAttempt[] = [
      { type: 'none', build: async () => ({ type: 'none', username: username() }) }
    ]
    let savedSecretUnused = hop.secret !== null

    const agentAttempts = (): AuthAttempt[] =>
      this.deps.agents().map((agent) => ({
        type: 'publickey' as const,
        build: async () => ({ type: 'agent', username: username(), agent })
      }))

    const keyAttempt = (path: string, explicit: boolean): AuthAttempt => ({
      type: 'publickey',
      build: async () => {
        const file = this.deps.expandPath(path)
        let data: Buffer
        try {
          data = await this.deps.readFile(file)
        } catch {
          if (explicit) this.line(yellow(`Key file not found: ${file}`))
          return null
        }
        let passphrase: string | undefined
        let check = this.deps.checkKey(data)
        if (check === 'needs-passphrase' && savedSecretUnused && hop.secret) {
          savedSecretUnused = false
          passphrase = hop.secret
          check = this.deps.checkKey(data, passphrase)
        }
        for (let tries = 0; check === 'needs-passphrase' || check === 'bad-passphrase'; tries++) {
          if (check === 'bad-passphrase') this.line(yellow('Wrong passphrase.'))
          if (tries >= MAX_PASSWORD_TRIES) return null
          const answer = await this.reader.ask(`Enter passphrase for key '${file}': `, false)
          if (answer === null) throw new Cancelled()
          if (answer === '' && !explicit) return null // skip this default key, like OpenSSH
          passphrase = answer
          check = this.deps.checkKey(data, passphrase)
        }
        if (check !== 'ok') {
          if (explicit) {
            this.line(
              yellow(
                check === 'not-private'
                  ? `${file} is a public key. Choose the private key file (without .pub).`
                  : `${file} is not a private key MyTerminal can read.`
              )
            )
          }
          return null
        }
        return {
          type: 'publickey',
          username: username(),
          key: data,
          ...(passphrase ? { passphrase } : {})
        }
      }
    })

    const keyboardAttempt: AuthAttempt = {
      type: 'keyboard-interactive',
      build: async () => ({
        type: 'keyboard-interactive',
        username: username(),
        prompt: (
          name: string,
          instructions: string,
          _lang: string,
          prompts: { prompt: string; echo?: boolean }[],
          finish: (answers: string[]) => void
        ) => {
          void (async () => {
            if (name) this.line(name)
            if (instructions) this.line(instructions.replace(/\r?\n/g, '\r\n'))
            const answers: string[] = []
            for (const p of prompts) {
              const isPassword = !p.echo && /password/i.test(p.prompt)
              if (isPassword && prompts.length === 1 && savedSecretUnused && hop.secret) {
                savedSecretUnused = false
                answers.push(hop.secret)
                continue
              }
              const answer = await this.reader.ask(p.prompt, p.echo ?? false)
              if (answer === null) {
                this.fail(new Cancelled())
                finish([])
                return
              }
              answers.push(answer)
            }
            finish(answers)
          })()
        }
      })
    }

    let passwordTries = 0
    const passwordAttempt = (): AuthAttempt => ({
      type: 'password',
      build: async () => {
        if (savedSecretUnused && hop.secret) {
          savedSecretUnused = false
          return { type: 'password', username: username(), password: hop.secret }
        }
        if (passwordTries > 0) this.line('Permission denied, please try again.')
        passwordTries++
        const answer = await this.reader.ask(`${username()}@${hop.host}'s password: `, false)
        if (answer === null) throw new Cancelled()
        return { type: 'password', username: username(), password: answer }
      }
    })
    const passwords = Array.from({ length: MAX_PASSWORD_TRIES + 1 }, passwordAttempt)

    let defaultKeys: AuthAttempt[] | null = null
    const lazyDefaultKeys: AuthAttempt = {
      type: 'publickey',
      build: async () => {
        // Expand into one attempt per existing default key, then continue.
        defaultKeys ??= (await this.deps.defaultKeyPaths()).map((p) => keyAttempt(p, false))
        attempts.splice(index, 0, ...defaultKeys)
        return null
      }
    }

    switch (hop.authMethod) {
      case 'agent':
        attempts.push(...agentAttempts(), keyboardAttempt)
        break
      case 'key':
        if (hop.keyPath) attempts.push(keyAttempt(hop.keyPath, true))
        else this.line(yellow('No key file is set for this server; trying the defaults.'))
        if (!hop.keyPath) attempts.push(lazyDefaultKeys)
        attempts.push(keyboardAttempt)
        break
      case 'password':
        attempts.push(keyboardAttempt, ...passwords)
        break
      default:
        attempts.push(...agentAttempts())
        if (hop.keyPath) attempts.push(keyAttempt(hop.keyPath, true))
        attempts.push(lazyDefaultKeys, keyboardAttempt, ...passwords)
    }

    let index = 0
    let triedKeyboard = false
    return async (methodsLeft) => {
      while (index < attempts.length) {
        const attempt = attempts[index++] as AuthAttempt
        if (attempt.type !== 'none' && methodsLeft && !methodsLeft.includes(attempt.type)) continue
        // keyboard-interactive and password ask the same thing; one prompt round is enough
        // before falling back, except when the server needs both (2FA after a key).
        if (attempt.type === 'keyboard-interactive') {
          if (triedKeyboard) continue
          triedKeyboard = true
        }
        const built = await attempt.build()
        if (built) return built
      }
      return false
    }
  }

  // ---- shell and commands ------------------------------------------------------------

  private openShell(client: Client): Promise<void> {
    return new Promise((resolve, reject) => {
      client.shell(
        { term: 'xterm-256color', cols: this.cols, rows: this.rows },
        (error, channel) => {
          if (error) return reject(error)
          this.attach(channel, false)
          const target = this.hops.at(-1) as Hop
          const startup: string[] = []
          if (target.defaultDir) startup.push(`cd ${quotePath(target.defaultDir)}`)
          if (target.startupCommand.trim()) startup.push(target.startupCommand.trim())
          if (startup.length) channel.write(`${startup.join('\n')}\n`)
          resolve()
        }
      )
    })
  }

  private runCommand(client: Client, run: { title: string; command: string }): Promise<void> {
    const target = this.hops.at(-1) as Hop
    this.line(dim(`Running ${run.title} on ${target.label}...`))
    let command = run.command
    if (target.defaultDir) command = `cd ${quotePath(target.defaultDir)} && ${command}`
    return new Promise((resolve, reject) => {
      client.exec(
        command,
        { pty: { term: 'xterm-256color', cols: this.cols, rows: this.rows } },
        (error, channel) => {
          if (error) return reject(error)
          this.attach(channel, true)
          resolve()
        }
      )
    })
  }

  private attach(channel: ClientChannel, isCommand: boolean): void {
    this.channel = channel
    const out = new StringDecoder('utf8')
    const err = new StringDecoder('utf8')
    channel.on('data', (chunk: Buffer) => this.print(out.write(chunk)))
    channel.stderr.on('data', (chunk: Buffer) => this.print(err.write(chunk)))
    channel.on('exit', (code: number | null, signal?: string) => {
      this.exitCode = typeof code === 'number' ? code : signal ? 128 + signalNumber(signal) : 0
    })
    channel.on('close', () => {
      this.print(out.end() + err.end())
      this.channel = null
      if (this.exitCode === null) {
        // Closed without an exit status: the connection dropped.
        this.onConnectionLost(this.hops.at(-1) as Hop)
        return
      }
      const code = this.exitCode
      if (isCommand) {
        const colour = code === 0 ? dim : red
        this.line(`\r\n${colour(`[Finished with exit code ${code}]`)}`)
      }
      this.close(code)
    })
  }
}

function hostLabel(hop: Pick<Hop, 'host' | 'port'>): string {
  const host = hop.host.includes(':') ? `[${hop.host}]` : hop.host
  return hop.port === 22 ? host : `${host}:${hop.port}`
}

/** `~/x` stays expandable by the remote shell; everything else is quoted. */
function quotePath(path: string): string {
  if (path === '~') return '~'
  if (path.startsWith('~/')) return `~/${shellQuote(path.slice(2))}`
  return shellQuote(path)
}

function forwardOut(client: Client, host: string, port: number): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    client.forwardOut('127.0.0.1', 0, host, port, (error, stream) => {
      if (error)
        reject(new Error(`The jump host could not reach ${host}:${port} (${error.message})`))
      else resolve(stream)
    })
  })
}

const SIGNALS: Record<string, number> = { HUP: 1, INT: 2, QUIT: 3, KILL: 9, TERM: 15, PIPE: 13 }
function signalNumber(signal: string): number {
  return SIGNALS[signal.replace(/^SIG/, '')] ?? 1
}

/** Turns network and ssh2 errors into one readable line. */
export function describeError(error: unknown): string {
  const e = error as (Error & { code?: string; level?: string }) | undefined
  const message = e?.message ?? String(error)
  switch (e?.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Could not resolve host name (${message.split(' ').at(-1) ?? ''}).`
    case 'ECONNREFUSED':
      return 'Connection refused. Is the SSH server running, and is the port right?'
    case 'ETIMEDOUT':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'The server could not be reached.'
    case 'ECONNRESET':
      return 'The server closed the connection.'
  }
  if (e?.level === 'client-authentication' || /authentication methods failed/i.test(message)) {
    return 'Permission denied: no sign-in method was accepted.'
  }
  if (/host key|hostkey/i.test(message) && /verif/i.test(message)) {
    return 'Host key not trusted; disconnected.'
  }
  return message
}
