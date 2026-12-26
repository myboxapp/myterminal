import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  existsSync
} from 'node:fs'
import { createServer, connect as netConnect, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import ssh2, { type Client as ClientType } from 'ssh2'
import { SftpSession, freeLocalName } from '../../src/main/ssh/sftp'
import { TunnelManager } from '../../src/main/ssh/tunnels'
import { openDatabase } from '../../src/main/db/connection'
import { LibraryRepository } from '../../src/main/library/repository'
import {
  describeForward,
  forwardToSshFlag,
  forwardUrl,
  formatBytes,
  formatMode,
  parseForward,
  parseMode,
  remoteParent,
  type Transfer,
  type TunnelStatus
} from '../../src/shared/remote'
import { startTestSshServer, type TestSshServer } from '../helpers/test-ssh-server'

const { Client } = ssh2

let dir: string
let server: TestSshServer
let client: ClientType

function connectClient(port: number): Promise<ClientType> {
  const c = new Client()
  return new Promise((resolve, reject) => {
    c.on('ready', () => resolve(c)).on('error', reject)
    c.connect({ host: '127.0.0.1', port, username: 'alice', password: 'secret' })
  })
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mt-remote-'))
  mkdirSync(join(dir, 'remote', 'home'), { recursive: true })
  mkdirSync(join(dir, 'local'))
  server = await startTestSshServer(join(dir, 'remote'))
  client = await connectClient(server.port)
})

afterEach(async () => {
  client.end()
  await server.close()
  rmSync(dir, { recursive: true, force: true })
})

const remote = (...p: string[]) => join(dir, 'remote', ...p)
const local = (...p: string[]) => join(dir, 'local', ...p)

function waitFor(transfers: Map<string, Transfer>, ids: string[]) {
  return expect
    .poll(() => ids.map((id) => transfers.get(id)?.state), { timeout: 5000 })
    .toEqual(ids.map(() => expect.stringMatching(/done|failed|cancelled/)))
}

describe('SftpSession', () => {
  it('lists the home folder with folders first', async () => {
    writeFileSync(remote('home', 'b.txt'), 'hello')
    mkdirSync(remote('home', 'zdir'))
    const sftp = new SftpSession('s1', client)
    const home = await sftp.home()
    expect(home).toBe('/home')
    const { path, entries } = await sftp.list(home)
    expect(path).toBe('/home')
    expect(entries.map((e) => [e.name, e.type])).toEqual([
      ['zdir', 'dir'],
      ['b.txt', 'file']
    ])
    expect(entries[1]).toMatchObject({ size: 5, path: '/home/b.txt' })
  })

  it('creates, renames, chmods and deletes (recursively)', async () => {
    const sftp = new SftpSession('s1', client)
    await sftp.mkdir('/home/new')
    writeFileSync(remote('home', 'new', 'f.txt'), 'x')
    mkdirSync(remote('home', 'new', 'sub'))
    writeFileSync(remote('home', 'new', 'sub', 'g.txt'), 'y')
    await sftp.rename('/home/new', '/home/renamed')
    expect(existsSync(remote('home', 'renamed', 'sub', 'g.txt'))).toBe(true)
    if (process.platform !== 'win32') {
      await sftp.chmod('/home/renamed/f.txt', 0o600)
      expect(statSync(remote('home', 'renamed', 'f.txt')).mode & 0o777).toBe(0o600)
    }
    await sftp.remove(['/home/renamed'])
    expect(existsSync(remote('home', 'renamed'))).toBe(false)
    await expect(sftp.remove(['/'])).rejects.toThrow(/root/)
  })

  it('uploads files and folders with progress', async () => {
    writeFileSync(local('a.bin'), Buffer.alloc(300_000, 7))
    mkdirSync(local('folder', 'inner'), { recursive: true })
    writeFileSync(local('folder', 'inner', 'c.txt'), 'deep')
    const sftp = new SftpSession('s1', client)
    const seen = new Map<string, Transfer>()
    const ids = sftp.upload([local('a.bin'), local('folder')], '/home', 1, {
      update: (t) => seen.set(t.id, t)
    })
    await waitFor(seen, ids)
    expect(seen.get(ids[0] as string)).toMatchObject({
      state: 'done',
      files: 1,
      totalBytes: 300_000,
      doneBytes: 300_000
    })
    expect(seen.get(ids[1] as string)).toMatchObject({ state: 'done', files: 1 })
    expect(readFileSync(remote('home', 'a.bin')).length).toBe(300_000)
    expect(readFileSync(remote('home', 'folder', 'inner', 'c.txt'), 'utf8')).toBe('deep')
  })

  it('downloads without overwriting local files', async () => {
    writeFileSync(remote('home', 'report.txt'), 'remote copy')
    mkdirSync(remote('home', 'logs'))
    writeFileSync(remote('home', 'logs', 'app.log'), 'log')
    writeFileSync(local('report.txt'), 'local copy')
    const sftp = new SftpSession('s1', client)
    const seen = new Map<string, Transfer>()
    const ids = sftp.download(['/home/report.txt', '/home/logs'], local(), 1, {
      update: (t) => seen.set(t.id, t)
    })
    await waitFor(seen, ids)
    expect(readFileSync(local('report.txt'), 'utf8')).toBe('local copy')
    expect(readFileSync(local('report (1).txt'), 'utf8')).toBe('remote copy')
    expect(readFileSync(local('logs', 'app.log'), 'utf8')).toBe('log')
  })

  it('reports a failed transfer and cancels a running one', { timeout: 20_000 }, async () => {
    const sftp = new SftpSession('s1', client)
    const seen = new Map<string, Transfer>()
    const sink = { update: (t: Transfer) => seen.set(t.id, t) }
    const [missing] = sftp.download(['/home/nope.txt'], local(), 1, sink)
    await waitFor(seen, [missing as string])
    expect(seen.get(missing as string)).toMatchObject({
      state: 'failed',
      error: 'No such file or folder.'
    })

    writeFileSync(local('big.bin'), Buffer.alloc(20_000_000, 1))
    // Without this a fast machine can finish the upload before it is cancelled.
    server.writeDelayMs = 5
    const [big] = sftp.upload([local('big.bin')], '/home', 1, sink)
    await expect.poll(() => seen.get(big as string)?.doneBytes ?? 0).toBeGreaterThan(0)
    expect(sftp.cancel(big as string, 2)).toBe(false) // another window
    expect(sftp.cancel(big as string, 1)).toBe(true)
    await waitFor(seen, [big as string])
    expect(seen.get(big as string)?.state).toBe('cancelled')
    await expect.poll(() => existsSync(remote('home', 'big.bin'))).toBe(false)
  })

  it('picks free local names', async () => {
    writeFileSync(local('a.txt'), '')
    writeFileSync(local('a (1).txt'), '')
    expect(await freeLocalName(local(), 'a.txt')).toBe(local('a (2).txt'))
    expect(await freeLocalName(local(), '..')).toBe(local('_'))
  })
})

describe('TunnelManager', () => {
  let echo: Server
  let echoPort: number
  const statuses: TunnelStatus[] = []
  let tunnels: TunnelManager

  beforeEach(async () => {
    statuses.length = 0
    tunnels = new TunnelManager({ update: (s) => statuses.push(s) })
    echo = createServer((s) => s.on('data', (d) => s.write(`echo:${d.toString()}`)))
    await new Promise<void>((r) => echo.listen(0, '127.0.0.1', () => r()))
    echoPort = (echo.address() as AddressInfo).port
  })
  afterEach(async () => {
    await tunnels.closeAll()
    echo.close()
  })

  const talk = (port: number, prelude?: Buffer) =>
    new Promise<string>((resolve, reject) => {
      const socket = netConnect(port, '127.0.0.1')
      let got = ''
      let greeted = !prelude
      socket.on('data', (d) => {
        if (!greeted) {
          greeted = true
          return
        }
        got += d.toString()
        if (got.includes('echo:hi')) {
          socket.destroy()
          resolve(got.slice(got.indexOf('echo:')))
        }
      })
      socket.on('error', reject)
      socket.on('connect', () => {
        if (prelude) socket.write(prelude)
        else socket.write('hi')
      })
      if (prelude) {
        // After the SOCKS handshake replies, send the payload.
        let replies = 0
        socket.on('data', () => {
          if (++replies === 2) socket.write('hi')
        })
      }
    })

  it('forwards a local port to a host the server can reach', async () => {
    const status = await tunnels.start({
      sessionId: 's1',
      ownerId: 1,
      client,
      forwardId: null,
      name: 'echo',
      spec: {
        type: 'local',
        bindHost: '127.0.0.1',
        bindPort: 0,
        targetHost: '127.0.0.1',
        targetPort: echoPort
      }
    })
    expect(status.state).toBe('active')
    expect(await talk(status.boundPort as number)).toBe('echo:hi')
    await expect.poll(() => tunnels.list('s1')[0]?.totalConnections).toBe(1)
    expect(await tunnels.stop('s1', status.key, 2)).toBe(false)
    expect(await tunnels.stop('s1', status.key, 1)).toBe(true)
    expect(tunnels.list('s1')).toEqual([])
    expect(statuses.at(-1)?.state).toBe('stopped')
  })

  it('reports a port that is already taken', async () => {
    const status = await tunnels.start({
      sessionId: 's1',
      ownerId: 1,
      client,
      forwardId: null,
      name: '',
      spec: {
        type: 'local',
        bindHost: '127.0.0.1',
        bindPort: echoPort,
        targetHost: 'x',
        targetPort: 1
      }
    })
    expect(status).toMatchObject({
      state: 'failed',
      error: expect.stringContaining('already in use')
    })
  })

  it('forwards a server port back to this computer (remote)', async () => {
    const status = await tunnels.start({
      sessionId: 's1',
      ownerId: 1,
      client,
      forwardId: 'fwd_1',
      name: '',
      spec: {
        type: 'remote',
        bindHost: '127.0.0.1',
        bindPort: 0,
        targetHost: '127.0.0.1',
        targetPort: echoPort
      }
    })
    expect(status).toMatchObject({ state: 'active', key: 'fwd_1' })
    expect(await talk(status.boundPort as number)).toBe('echo:hi')
  })

  it('runs a SOCKS5 proxy through the server (dynamic)', async () => {
    const status = await tunnels.start({
      sessionId: 's1',
      ownerId: 1,
      client,
      forwardId: null,
      name: '',
      spec: {
        type: 'dynamic',
        bindHost: '127.0.0.1',
        bindPort: 0,
        targetHost: null,
        targetPort: null
      }
    })
    const port = Buffer.alloc(2)
    port.writeUInt16BE(echoPort)
    const host = Buffer.from('localhost')
    const request = Buffer.concat([
      Buffer.from([5, 1, 0]),
      Buffer.from([5, 1, 0, 3, host.length]),
      host,
      port
    ])
    expect(await talk(status.boundPort as number, request)).toBe('echo:hi')
  })

  it('stops a session’s tunnels when it closes', async () => {
    await tunnels.start({
      sessionId: 's1',
      ownerId: 1,
      client,
      forwardId: null,
      name: '',
      spec: {
        type: 'local',
        bindHost: '127.0.0.1',
        bindPort: 0,
        targetHost: '127.0.0.1',
        targetPort: echoPort
      }
    })
    await tunnels.closeSession('s1')
    expect(tunnels.list('s1')).toEqual([])
  })
})

describe('saved forwards', () => {
  it('saves, lists, exports and imports forwards with their server', () => {
    const repo = new LibraryRepository(openDatabase(':memory:'))
    const srv = repo.saveServer({
      folderId: null,
      title: 'db host',
      settings: { host: 'db.example.com', username: 'me' }
    })
    const fwd = repo.saveForward({
      serverId: srv.id,
      name: 'postgres',
      spec: { type: 'local', bindPort: 5433, targetHost: 'localhost', targetPort: 5432 },
      autoStart: true
    })
    expect(repo.listForwards(srv.id)).toEqual([fwd])
    expect(fwd.spec.bindHost).toBe('127.0.0.1')
    repo.saveForward({ id: fwd.id, serverId: srv.id, spec: { type: 'dynamic', bindPort: 1080 } })
    expect(repo.getForward(fwd.id)?.spec).toMatchObject({ type: 'dynamic', targetHost: null })

    const file = repo.exportLibrary()
    expect(file.items[0]?.forwards).toEqual([
      expect.objectContaining({
        spec: expect.objectContaining({ type: 'dynamic', bindPort: 1080 })
      })
    ])
    const other = new LibraryRepository(openDatabase(':memory:'))
    other.importLibrary(file, 'merge')
    expect(other.listForwards(srv.id)).toHaveLength(1)

    expect(repo.deleteForward(fwd.id)).toBe(true)
    expect(repo.listForwards(srv.id)).toEqual([])
    expect(() =>
      repo.saveForward({ serverId: 'itm_missing', spec: { type: 'dynamic', bindPort: 1 } })
    ).toThrow(/Server not found/)
  })
})

describe('remote helpers', () => {
  it('formats and parses modes, sizes and paths', () => {
    expect(formatMode(0o754)).toBe('rwxr-xr--')
    expect(parseMode('755')).toBe(0o755)
    expect(parseMode('0640')).toBe(0o640)
    expect(parseMode('rw-r-----')).toBe(0o640)
    expect(parseMode('999')).toBeNull()
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(50 * 1024 * 1024)).toBe('50 MB')
    expect(remoteParent('/a/b/')).toBe('/a')
    expect(remoteParent('/a')).toBe('/')
  })

  it('parses OpenSSH-style forwards', () => {
    expect(parseForward('5433:db:5432', 'local')).toEqual({
      type: 'local',
      bindHost: '127.0.0.1',
      bindPort: 5433,
      targetHost: 'db',
      targetPort: 5432
    })
    expect(parseForward('-R 0.0.0.0:8080:localhost:3000', 'local')).toMatchObject({
      type: 'remote',
      bindHost: '0.0.0.0',
      bindPort: 8080
    })
    expect(parseForward('-D 1080', 'local')).toMatchObject({ type: 'dynamic', bindPort: 1080 })
    expect(parseForward('[::1]:8080:[fe80::1]:80', 'local')).toMatchObject({
      bindHost: '::1',
      targetHost: 'fe80::1'
    })
    expect(parseForward('nonsense', 'local')).toBeNull()
    const spec = parseForward('5433:db:5432', 'local')!
    expect(forwardToSshFlag(spec)).toBe('-L 127.0.0.1:5433:db:5432')
    expect(describeForward(spec, 6000)).toBe('127.0.0.1:6000 → db:5432')
  })

  it('gives the local address of a forward as a URL', () => {
    const url = (text: string, port?: number) => forwardUrl(parseForward(text, 'local')!, port)
    // The listening side, not the target, which only the server can reach.
    expect(url('5433:db:5432')).toBe('http://127.0.0.1:5433/')
    expect(url('0:db:5432')).toBeNull()
    expect(url('0:db:5432', 6000)).toBe('http://127.0.0.1:6000/')
    expect(url('0.0.0.0:8080:web:80')).toBe('http://127.0.0.1:8080/')
    expect(url('[::]:8080:web:80')).toBe('http://[::1]:8080/')
    expect(url('[::1]:8080:web:80')).toBe('http://[::1]:8080/')
    expect(url('-R 8080:localhost:3000')).toBeNull()
    expect(url('-D 1080')).toBeNull()
  })
})
