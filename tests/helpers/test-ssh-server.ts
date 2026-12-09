import * as fs from 'node:fs'
import {
  createServer,
  connect as netConnect,
  type AddressInfo,
  type Server as NetServer
} from 'node:net'
import { join, posix } from 'node:path'
import ssh2, { type Connection, type ServerConfig, type SFTPWrapper } from 'ssh2'
import { generateEd25519 } from './ssh-keys'

const { Server, utils } = ssh2
const { OPEN_MODE, STATUS_CODE } = utils.sftp

export interface TestSshServer {
  port: number
  /** Local folder that the server's SFTP "/" maps to. */
  root: string
  /**
   * Delays each SFTP write's reply, so a test can catch an upload mid-way
   * however fast the machine is. 0 answers at once.
   */
  writeDelayMs: number
  close(): Promise<void>
}

const hostKey = generateEd25519()

function attrsOf(st: fs.Stats) {
  return {
    mode: st.mode,
    uid: 0,
    gid: 0,
    size: st.size,
    atime: Math.floor(st.atimeMs / 1000),
    mtime: Math.floor(st.mtimeMs / 1000)
  }
}

/**
 * Serves SFTP from a local folder. Only what ShellCraft uses, kept simple:
 * paths are resolved inside `root` and can't climb out of it.
 */
function serveSftp(sftp: SFTPWrapper, root: string, control: { writeDelayMs: number }): void {
  const local = (remote: string) => {
    const clean = posix.normalize(posix.join('/', remote))
    return join(root, ...clean.split('/').filter(Boolean))
  }
  const handles = new Map<number, { fd?: number; dir?: string[]; path: string }>()
  let next = 1
  const newHandle = (value: { fd?: number; dir?: string[]; path: string }) => {
    const id = next++
    handles.set(id, value)
    const buf = Buffer.alloc(4)
    buf.writeUInt32BE(id)
    return buf
  }
  const getHandle = (buf: Buffer) => handles.get(buf.readUInt32BE(0))
  const fail = (reqid: number, error: unknown) => {
    const code = (error as { code?: string }).code
    sftp.status(
      reqid,
      code === 'ENOENT'
        ? STATUS_CODE.NO_SUCH_FILE
        : code === 'EACCES' || code === 'EPERM'
          ? STATUS_CODE.PERMISSION_DENIED
          : STATUS_CODE.FAILURE,
      String((error as Error).message ?? error)
    )
  }
  const ok = (reqid: number) => sftp.status(reqid, STATUS_CODE.OK)

  sftp.on('REALPATH', (reqid, path) => {
    const p = path === '.' || path === '' ? '/home' : posix.normalize(posix.join('/', path))
    sftp.name(reqid, [{ filename: p, longname: p, attrs: {} as never }])
  })
  const statLike = (fn: 'stat' | 'lstat') => (reqid: number, path: string) => {
    try {
      sftp.attrs(reqid, attrsOf(fs[`${fn}Sync`](local(path))))
    } catch (e) {
      fail(reqid, e)
    }
  }
  sftp.on('STAT', statLike('stat'))
  sftp.on('LSTAT', statLike('lstat'))
  sftp.on('FSTAT', (reqid, handle) => {
    const h = getHandle(handle)
    if (!h?.fd) return sftp.status(reqid, STATUS_CODE.FAILURE)
    sftp.attrs(reqid, attrsOf(fs.fstatSync(h.fd)))
  })
  sftp.on('OPENDIR', (reqid, path) => {
    try {
      const dir = fs.readdirSync(local(path))
      sftp.handle(reqid, newHandle({ dir, path }))
    } catch (e) {
      fail(reqid, e)
    }
  })
  sftp.on('READDIR', (reqid, handle) => {
    const h = getHandle(handle)
    if (!h?.dir) return sftp.status(reqid, STATUS_CODE.FAILURE)
    if (h.dir.length === 0) return sftp.status(reqid, STATUS_CODE.EOF)
    const names = h.dir.splice(0, h.dir.length).map((name) => {
      const st = fs.lstatSync(join(local(h.path), name))
      return { filename: name, longname: name, attrs: attrsOf(st) }
    })
    sftp.name(reqid, names)
  })
  sftp.on('OPEN', (reqid, filename, flags) => {
    try {
      let mode = 'r'
      if (flags & OPEN_MODE.WRITE) mode = flags & OPEN_MODE.APPEND ? 'a' : 'w'
      if (flags & OPEN_MODE.READ && flags & OPEN_MODE.WRITE) mode = 'r+'
      if (flags & OPEN_MODE.TRUNC || (flags & OPEN_MODE.CREAT && mode === 'r+')) mode = 'w+'
      const fd = fs.openSync(local(filename), mode)
      sftp.handle(reqid, newHandle({ fd, path: filename }))
    } catch (e) {
      fail(reqid, e)
    }
  })
  sftp.on('READ', (reqid, handle, offset, length) => {
    const h = getHandle(handle)
    if (h?.fd === undefined) return sftp.status(reqid, STATUS_CODE.FAILURE)
    const buf = Buffer.alloc(length)
    const n = fs.readSync(h.fd, buf, 0, length, offset)
    if (n === 0) sftp.status(reqid, STATUS_CODE.EOF)
    else sftp.data(reqid, buf.subarray(0, n))
  })
  sftp.on('WRITE', (reqid, handle, offset, data) => {
    const h = getHandle(handle)
    if (h?.fd === undefined) return sftp.status(reqid, STATUS_CODE.FAILURE)
    fs.writeSync(h.fd, data, 0, data.length, offset)
    if (control.writeDelayMs > 0) setTimeout(() => ok(reqid), control.writeDelayMs)
    else ok(reqid)
  })
  sftp.on('CLOSE', (reqid, handle) => {
    const h = getHandle(handle)
    if (h?.fd !== undefined) fs.closeSync(h.fd)
    handles.delete(handle.readUInt32BE(0))
    ok(reqid)
  })
  const simple =
    (fn: (...args: string[]) => void) =>
    (reqid: number, ...paths: unknown[]) => {
      try {
        fn(...paths.filter((p): p is string => typeof p === 'string').map(local))
        ok(reqid)
      } catch (e) {
        fail(reqid, e)
      }
    }
  sftp.on(
    'MKDIR',
    simple((p) => fs.mkdirSync(p as string))
  )
  sftp.on(
    'RMDIR',
    simple((p) => fs.rmdirSync(p as string))
  )
  sftp.on(
    'REMOVE',
    simple((p) => fs.unlinkSync(p as string))
  )
  sftp.on(
    'RENAME',
    simple((a, b) => fs.renameSync(a as string, b as string))
  )
  sftp.on('SETSTAT', (reqid, path, attrs) => {
    try {
      if (attrs.mode !== undefined) fs.chmodSync(local(path), attrs.mode & 0o7777)
      ok(reqid)
    } catch (e) {
      fail(reqid, e)
    }
  })
}

/**
 * An SSH server for tests: user "alice", password "secret". It has a shell
 * that echoes, SFTP over `root`, and port forwarding both ways.
 */
export function startTestSshServer(root: string): Promise<TestSshServer> {
  const listeners = new Set<NetServer>()
  const control = { writeDelayMs: 0 }
  const server = new Server(
    { hostKeys: [hostKey.private] } as ServerConfig,
    (client: Connection) => {
      client.on('error', () => {})
      client.on('authentication', (ctx) => {
        if (ctx.method === 'password' && ctx.username === 'alice' && ctx.password === 'secret') {
          ctx.accept()
        } else ctx.reject(['password'])
      })
      client.on('tcpip', (accept, reject, info) => {
        const socket = netConnect(info.destPort, info.destIP)
        socket.once('connect', () => {
          const stream = accept()
          stream.pipe(socket).pipe(stream)
          stream.on('close', () => socket.destroy())
        })
        socket.once('error', () => reject?.())
      })
      const forwards = new Map<string, NetServer>()
      client.on('request', (accept, reject, name, info) => {
        const i = info as { bindAddr: string; bindPort: number }
        if (name === 'tcpip-forward') {
          const listener = createServer((socket) => {
            client.forwardOut(
              i.bindAddr,
              (listener.address() as AddressInfo).port,
              socket.remoteAddress ?? '127.0.0.1',
              socket.remotePort ?? 0,
              (error, stream) => {
                if (error) return socket.destroy()
                stream.pipe(socket).pipe(stream)
                stream.on('close', () => socket.destroy())
                socket.on('error', () => stream.close())
              }
            )
          })
          listener.on('error', () => reject?.())
          listener.listen(i.bindPort, '127.0.0.1', () => {
            const port = (listener.address() as AddressInfo).port
            forwards.set(`${i.bindAddr}:${port}`, listener)
            listeners.add(listener)
            accept?.(port)
          })
        } else if (name === 'cancel-tcpip-forward') {
          const key = `${i.bindAddr}:${i.bindPort}`
          forwards.get(key)?.close()
          forwards.delete(key)
          accept?.()
        } else reject?.()
      })
      client.on('close', () => forwards.forEach((l) => l.close()))
      client.on('ready', () => {
        client.on('session', (acceptSession) => {
          const session = acceptSession()
          session.on('pty', (ok) => ok?.())
          session.on('shell', (ok) => {
            const stream = ok()
            stream.write('welcome to the test server\r\n$ ')
            stream.on('data', (data: Buffer) => stream.write(data))
          })
          session.on('sftp', (ok) => serveSftp(ok(), root, control))
        })
      })
    }
  )
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: (server.address() as AddressInfo).port,
        root,
        get writeDelayMs() {
          return control.writeDelayMs
        },
        set writeDelayMs(ms) {
          control.writeDelayMs = ms
        },
        close: () =>
          new Promise((done) => {
            listeners.forEach((l) => l.close())
            server.close(() => done())
          })
      })
    })
  })
}
