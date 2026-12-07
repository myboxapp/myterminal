import { connect as netConnect, type AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import ssh2, { type Connection, type ServerConfig } from 'ssh2'
import { openDatabase } from '../../src/main/db/connection'
import { checkKey } from '../../src/main/ssh/keys'
import { hostKeyFromBlob, KnownHosts } from '../../src/main/ssh/known-hosts'
import { SshManager } from '../../src/main/ssh/manager'
import { CONNECTION_FAILED, type Hop, type SshDeps } from '../../src/main/ssh/session'

const { Server, Client, utils } = ssh2

const hostKey = utils.generateKeyPairSync('ed25519')
const otherHostKey = utils.generateKeyPairSync('ed25519')
const userKey = utils.generateKeyPairSync('ed25519', {
  passphrase: 'open sesame',
  cipher: 'aes256-ctr',
  rounds: 4
})

interface TestServer {
  port: number
  close(): Promise<void>
  connections: number
}

type AuthPolicy = (ctx: ssh2.AuthContext) => void

/** A tiny SSH server: echoes shell input, exits on "exit", runs `exit N` via exec. */
function startServer(auth: AuthPolicy, key = hostKey.private): Promise<TestServer> {
  let connections = 0
  const server = new Server({ hostKeys: [key] } as ServerConfig, (client: Connection) => {
    connections++
    client.on('error', () => {})
    client.on('authentication', auth)
    client.on('tcpip', (accept, _reject, info) => {
      // Jump host: forward to the requested port on localhost.
      const stream = accept()
      const socket = netConnect(info.destPort, '127.0.0.1')
      stream.pipe(socket).pipe(stream)
      socket.on('error', () => stream.close())
    })
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept()
        session.on('pty', (ok) => ok?.())
        session.on('shell', (ok) => {
          const stream = ok()
          stream.write('welcome to the test server\r\n$ ')
          stream.on('data', (data: Buffer) => {
            const text = data.toString()
            if (text.includes('exit 3')) {
              stream.exit(3)
              stream.end()
            } else if (text.includes('exit')) {
              stream.exit(0)
              stream.end()
            } else if (text.includes('drop')) {
              client.end()
            } else {
              stream.write(`echo:${text.replace(/\n/g, '\\n')}\r\n`)
            }
          })
        })
        session.on('exec', (ok, _reject, info) => {
          const stream = ok()
          stream.write(`ran: ${info.command}\r\n`)
          const code = /exit (\d+)/.exec(info.command)
          stream.exit(code ? Number(code[1]) : 0)
          stream.end()
        })
      })
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const result: TestServer = {
        port: (server.address() as AddressInfo).port,
        get connections() {
          return connections
        },
        close: () => new Promise<void>((done) => server.close(() => done()))
      }
      resolve(result)
    })
  })
}

class Terminal {
  output = ''
  exitCode: number | null = null
  private waiters: (() => void)[] = []
  readonly sink = {
    ownerId: 1,
    isDestroyed: () => false,
    data: (_id: string, data: string) => {
      this.output += data
      this.notify()
    },
    exit: (_id: string, code: number) => {
      this.exitCode = code
      this.notify()
    }
  }
  private notify() {
    for (const fn of this.waiters.splice(0)) fn()
  }
  /** Plain text without colour codes. */
  get text(): string {
    // eslint-disable-next-line no-control-regex
    return this.output.replace(/\x1b\[[0-9;]*m/g, '')
  }
  async waitFor(check: string | (() => boolean), timeout = 5_000): Promise<void> {
    const ok = typeof check === 'string' ? () => this.text.includes(check) : check
    const started = Date.now()
    while (!ok()) {
      if (Date.now() - started > timeout) {
        throw new Error(`Timed out waiting for ${String(check)}. Output:\n${this.text}`)
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve)
        setTimeout(resolve, 50)
      })
    }
  }
  waitForExit(): Promise<void> {
    return this.waitFor(() => this.exitCode !== null)
  }
}

let servers: TestServer[] = []
let known: KnownHosts
let files: Map<string, Buffer>
let manager: SshManager

function deps(): Omit<SshDeps, 'onClosed'> {
  return {
    createClient: () => new Client(),
    readFile: async (path) => {
      const data = files.get(path)
      if (!data) throw new Error('ENOENT')
      return data
    },
    expandPath: (p) => p,
    defaultKeyPaths: async () => [],
    agents: () => [],
    checkKey,
    hostKeys: {
      check: (h, p, k) => known.check(h, p, k),
      trust: (h, p, k) => known.trust(h, p, k),
      forget: (h, p) => void known.forget(h, p),
      knownToOpenSsh: async () => false
    }
  }
}

function hop(port: number, overrides: Partial<Hop> = {}): Hop {
  return {
    label: `test:${port}`,
    host: '127.0.0.1',
    port,
    username: 'alice',
    authMethod: 'password',
    keyPath: null,
    secret: null,
    defaultDir: '',
    startupCommand: '',
    ...overrides
  }
}

let counter = 0
function open(hops: Hop[], run?: { title: string; command: string }): Terminal {
  const term = new Terminal()
  manager.create({
    sessionId: `s${++counter}`,
    hops,
    cols: 80,
    rows: 24,
    sink: term.sink,
    ...(run ? { run } : {})
  })
  return term
}
const input = (text: string) => manager.write(`s${counter}`, text, 1)

const passwordOnly: AuthPolicy = (ctx) => {
  if (ctx.method === 'password' && ctx.username === 'alice' && ctx.password === 'secret') {
    ctx.accept()
  } else ctx.reject(['password'])
}

beforeEach(() => {
  known = new KnownHosts(openDatabase(':memory:'))
  files = new Map()
  manager = new SshManager(deps())
})

afterEach(async () => {
  manager.killAll()
  await Promise.all(servers.map((s) => s.close()))
  servers = []
})

async function server(auth: AuthPolicy, key?: string): Promise<TestServer> {
  const s = await startServer(auth, key)
  servers.push(s)
  return s
}

describe('SSH sessions', () => {
  it('asks to trust a new host key, then for the password, and opens a shell', async () => {
    const s = await server(passwordOnly)
    const term = open([hop(s.port)])
    await term.waitFor('continue connecting (yes/no)?')
    expect(term.text).toContain(`The authenticity of host 127.0.0.1:${s.port}`)
    expect(term.text).toMatch(/ssh-ed25519 key fingerprint is SHA256:/)
    input('yes\r')
    await term.waitFor("alice@127.0.0.1's password:")
    input('wrong\r')
    await term.waitFor('Permission denied, please try again.')
    input('secret\r')
    await term.waitFor('welcome to the test server')
    input('ls\r')
    await term.waitFor('echo:ls')
    input('exit\r')
    await term.waitForExit()
    expect(term.exitCode).toBe(0)
    // The password was never echoed.
    expect(term.text).not.toContain('secret')
  })

  it('uses a saved password and a trusted key without asking', async () => {
    const s = await server(passwordOnly)
    const blob = utils.parseKey(hostKey.public)
    if (blob instanceof Error) throw blob
    const key = Array.isArray(blob) ? blob[0] : blob
    known.trust('127.0.0.1', s.port, hostKeyFromBlob(key.getPublicSSH()))
    const term = open([hop(s.port, { secret: 'secret' })])
    await term.waitFor('welcome to the test server')
    expect(term.text).not.toContain('yes/no')
    expect(term.text).not.toContain('password:')
  })

  it('warns loudly when the host key changed and disconnects unless told to replace', async () => {
    const s = await server(passwordOnly, otherHostKey.private)
    const blob = utils.parseKey(hostKey.public)
    if (blob instanceof Error) throw blob
    const key = Array.isArray(blob) ? blob[0] : blob
    known.trust('127.0.0.1', s.port, hostKeyFromBlob(key.getPublicSSH()))
    const term = open([hop(s.port, { secret: 'secret' })])
    await term.waitFor('REMOTE HOST IDENTIFICATION HAS CHANGED')
    input('\r')
    await term.waitForExit()
    expect(term.exitCode).toBe(CONNECTION_FAILED)
    expect(term.text).toContain('Cancelled.')

    const again = open([hop(s.port, { secret: 'secret' })])
    await again.waitFor('to trust the new key')
    input('replace\r')
    await again.waitFor('welcome to the test server')
  })

  it('answers keyboard-interactive prompts (2FA) in the terminal', async () => {
    const s = await server((ctx) => {
      if (ctx.method !== 'keyboard-interactive') return ctx.reject(['keyboard-interactive'])
      ctx.prompt(
        [
          { prompt: 'Password: ', echo: false },
          { prompt: 'Verification code: ', echo: true }
        ],
        'Two-step login',
        (answers) => {
          if (answers[0] === 'secret' && answers[1] === '123456') ctx.accept()
          else ctx.reject()
        }
      )
    })
    const term = open([hop(s.port)])
    await term.waitFor('(yes/no)?')
    input('yes\r')
    await term.waitFor('Password: ')
    input('secret\r')
    await term.waitFor('Verification code: ')
    input('123456\r')
    await term.waitFor('welcome to the test server')
    expect(term.text).toContain('Two-step login')
    expect(term.text).toContain('123456') // echoed: the server asked for echo
  })

  it('signs in with a passphrase-protected key file', async () => {
    const parsedUser = utils.parseKey(userKey.public)
    if (parsedUser instanceof Error) throw parsedUser
    const s = await server((ctx) => {
      if (ctx.method === 'publickey' && ctx.key.algo === 'ssh-ed25519') {
        const allowed = Array.isArray(parsedUser) ? parsedUser[0] : parsedUser
        if (Buffer.compare(ctx.key.data, allowed.getPublicSSH()) !== 0) return ctx.reject()
        if (!ctx.signature) return ctx.accept() // key check before signing
        return allowed.verify(ctx.blob as Buffer, ctx.signature, ctx.hashAlgo)
          ? ctx.accept()
          : ctx.reject()
      }
      ctx.reject(['publickey'])
    })
    files.set('/keys/id_ed25519', Buffer.from(userKey.private))
    const term = open([hop(s.port, { authMethod: 'key', keyPath: '/keys/id_ed25519' })])
    await term.waitFor('(yes/no)?')
    input('yes\r')
    await term.waitFor("Enter passphrase for key '/keys/id_ed25519':")
    input('nope\r')
    await term.waitFor('Wrong passphrase.')
    input('open sesame\r')
    await term.waitFor('welcome to the test server')
  })

  it('connects through a jump host', async () => {
    const target = await server(passwordOnly)
    const jump = await server(passwordOnly)
    const term = open([
      hop(jump.port, { label: 'bastion', secret: 'secret' }),
      hop(target.port, { label: 'app', secret: 'secret' })
    ])
    await term.waitFor('(yes/no)?')
    input('yes\r')
    await term.waitFor('via bastion')
    await term.waitFor(() => (term.text.match(/\(yes\/no\)\?/g) ?? []).length === 2)
    input('yes\r')
    await term.waitFor('welcome to the test server')
    expect(target.connections).toBe(1)
    expect(jump.connections).toBe(1)
  })

  it('runs a command instead of a shell and reports its exit code', async () => {
    const s = await server(passwordOnly)
    const term = open([hop(s.port, { secret: 'secret', defaultDir: '~/app' })], {
      title: 'deploy',
      command: 'deploy.sh; exit 3'
    })
    await term.waitFor('(yes/no)?')
    input('yes\r')
    await term.waitForExit()
    expect(term.exitCode).toBe(3)
    expect(term.text).toContain("ran: cd ~/'app' && deploy.sh; exit 3")
    expect(term.text).toContain('[Finished with exit code 3]')
  })

  it('reports a dropped connection with exit code 255', async () => {
    const s = await server(passwordOnly)
    const term = open([hop(s.port, { secret: 'secret' })])
    await term.waitFor('(yes/no)?')
    input('yes\r')
    await term.waitFor('welcome to the test server')
    input('drop\r')
    await term.waitForExit()
    expect(term.exitCode).toBe(CONNECTION_FAILED)
    expect(term.text).toContain('lost')
  })

  it('reports a refused connection and Ctrl+C cancels a prompt', async () => {
    const s = await server(passwordOnly)
    const port = s.port
    await s.close()
    servers = []
    const refused = open([hop(port)])
    await refused.waitForExit()
    expect(refused.exitCode).toBe(CONNECTION_FAILED)
    expect(refused.text).toContain('Connection refused')

    const live = await server(passwordOnly)
    const term = open([hop(live.port)])
    await term.waitFor('(yes/no)?')
    input('\x03')
    await term.waitForExit()
    expect(term.text).toContain('Cancelled.')
  })

  it('asks for a user name when quick-connecting without one', async () => {
    const s = await server(passwordOnly)
    const term = open([hop(s.port, { username: null, secret: 'secret' })])
    await term.waitFor('Login as for 127.0.0.1:')
    input('alice\r')
    await term.waitFor('(yes/no)?')
    input('yes\r')
    await term.waitFor('welcome to the test server')
  })
})
