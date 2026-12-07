import { randomBytes } from 'node:crypto'
import {
  createServer,
  connect as netConnect,
  type AddressInfo,
  type Server,
  type Socket
} from 'node:net'
import type { Duplex } from 'node:stream'
import type { Client, ClientChannel, TcpConnectionDetails } from 'ssh2'
import type { ForwardSpec, TunnelStatus } from '@shared/remote'

/*
 * Port forwards over a terminal session's connection (no second sign-in).
 * Plain Node + ssh2, unit tested against an in-process SSH server.
 */

export interface TunnelSink {
  update(status: TunnelStatus): void
}

interface Tunnel {
  status: TunnelStatus
  ownerId: number
  sockets: Set<Duplex>
  stop(): Promise<void>
}

type AcceptRemote = () => ClientChannel
type RejectRemote = () => void

/** Readable messages for listen and forward errors. */
export function describeTunnelError(error: unknown, spec: ForwardSpec): string {
  const e = error as (Error & { code?: string }) | undefined
  switch (e?.code) {
    case 'EADDRINUSE':
      return `Port ${spec.bindPort} is already in use on this computer.`
    case 'EACCES':
      return `Not allowed to listen on port ${spec.bindPort} (ports below 1024 need admin rights).`
    case 'EADDRNOTAVAIL':
      return `This computer has no address ${spec.bindHost}.`
  }
  if (spec.type === 'remote' && /forward|request/i.test(e?.message ?? '')) {
    return `The server refused to listen on ${spec.bindHost}:${spec.bindPort}. It may be in use, or forwarding may be disabled (AllowTcpForwarding / GatewayPorts).`
  }
  return e?.message ?? String(error)
}

function listen(server: Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve((server.address() as AddressInfo).port)
    })
  })
}

function pipeBoth(a: Duplex, b: Duplex, sockets: Set<Duplex>, done: () => void): void {
  sockets.add(a)
  sockets.add(b)
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    sockets.delete(a)
    sockets.delete(b)
    a.destroy()
    b.destroy()
    done()
  }
  a.on('error', finish).on('close', finish)
  b.on('error', finish).on('close', finish)
  a.pipe(b).pipe(a)
}

function forwardOut(client: Client, srcHost: string, srcPort: number, host: string, port: number) {
  return new Promise<ClientChannel>((resolve, reject) => {
    client.forwardOut(srcHost, srcPort, host, port, (error, stream) =>
      error ? reject(error) : resolve(stream)
    )
  })
}

/** All tunnels of all sessions. Remote forwards share one handler per connection. */
export class TunnelManager {
  private readonly tunnels = new Map<string, Tunnel>()
  /** Per connection: remote listeners by "host:port" → handler. */
  private readonly remoteRoutes = new WeakMap<
    Client,
    Map<string, (info: TcpConnectionDetails, accept: AcceptRemote, reject: RejectRemote) => void>
  >()

  constructor(private readonly sink: TunnelSink) {}

  private id(sessionId: string, key: string): string {
    return `${sessionId}\u0000${key}`
  }

  list(sessionId: string): TunnelStatus[] {
    return [...this.tunnels.values()]
      .filter((t) => t.status.sessionId === sessionId)
      .map((t) => ({ ...t.status }))
  }

  private emit(t: Tunnel): void {
    this.sink.update({ ...t.status })
  }

  /**
   * Starts a forward. `forwardId` names a saved forward (one instance per
   * session); without it the tunnel is temporary and gets its own key.
   */
  async start(options: {
    sessionId: string
    ownerId: number
    client: Client
    spec: ForwardSpec
    forwardId: string | null
    name: string
  }): Promise<TunnelStatus> {
    const key = options.forwardId ?? `tmp_${randomBytes(6).toString('hex')}`
    const existing = this.tunnels.get(this.id(options.sessionId, key))
    if (existing && (existing.status.state === 'active' || existing.status.state === 'starting')) {
      return { ...existing.status }
    }
    const tunnel: Tunnel = {
      ownerId: options.ownerId,
      sockets: new Set(),
      stop: async () => {},
      status: {
        key,
        sessionId: options.sessionId,
        forwardId: options.forwardId,
        name: options.name,
        spec: options.spec,
        state: 'starting',
        boundPort: null,
        connections: 0,
        totalConnections: 0
      }
    }
    this.tunnels.set(this.id(options.sessionId, key), tunnel)
    this.emit(tunnel)

    const opened = () => {
      tunnel.status.connections++
      tunnel.status.totalConnections++
      this.emit(tunnel)
    }
    const closed = () => {
      tunnel.status.connections = Math.max(0, tunnel.status.connections - 1)
      this.emit(tunnel)
    }

    try {
      const { client, spec } = options
      if (spec.type === 'remote') {
        await this.startRemote(client, spec, tunnel, opened, closed)
      } else {
        const server = createServer((socket) => {
          if (spec.type === 'local') {
            this.connectLocal(client, spec, socket, tunnel, opened, closed)
          } else {
            void this.socks(client, socket, tunnel, opened, closed)
          }
        })
        tunnel.status.boundPort = await listen(server, spec.bindHost, spec.bindPort)
        tunnel.stop = () =>
          new Promise((resolve) => {
            server.close(() => resolve())
            for (const s of tunnel.sockets) s.destroy()
          })
      }
      tunnel.status.state = 'active'
    } catch (error) {
      tunnel.status.state = 'failed'
      tunnel.status.error = describeTunnelError(error, options.spec)
    }
    this.emit(tunnel)
    return { ...tunnel.status }
  }

  private connectLocal(
    client: Client,
    spec: ForwardSpec,
    socket: Socket,
    tunnel: Tunnel,
    opened: () => void,
    closed: () => void
  ): void {
    socket.pause()
    forwardOut(
      client,
      socket.remoteAddress ?? '127.0.0.1',
      socket.remotePort ?? 0,
      spec.targetHost as string,
      spec.targetPort as number
    ).then(
      (stream) => {
        opened()
        pipeBoth(socket, stream, tunnel.sockets, closed)
        socket.resume()
      },
      (error: Error) => {
        tunnel.status.error = `Could not reach ${spec.targetHost}:${spec.targetPort} from the server (${error.message}).`
        this.emit(tunnel)
        socket.destroy()
      }
    )
  }

  private async startRemote(
    client: Client,
    spec: ForwardSpec,
    tunnel: Tunnel,
    opened: () => void,
    closed: () => void
  ): Promise<void> {
    const port = await new Promise<number>((resolve, reject) => {
      client.forwardIn(spec.bindHost, spec.bindPort, (error, bound) =>
        error ? reject(error) : resolve(bound || spec.bindPort)
      )
    })
    tunnel.status.boundPort = port
    let routes = this.remoteRoutes.get(client)
    if (!routes) {
      const table = new Map<
        string,
        (info: TcpConnectionDetails, accept: AcceptRemote, reject: RejectRemote) => void
      >()
      routes = table
      this.remoteRoutes.set(client, table)
      client.on('tcp connection', (info, accept, reject) => {
        const route =
          table.get(`${info.destIP}:${info.destPort}`) ?? table.get(`*:${info.destPort}`)
        if (route) route(info, accept, reject)
        else reject()
      })
    }
    const handler = (_info: TcpConnectionDetails, accept: AcceptRemote) => {
      const socket = netConnect(spec.targetPort as number, spec.targetHost as string)
      socket.once('connect', () => {
        const stream = accept()
        opened()
        pipeBoth(socket, stream, tunnel.sockets, closed)
      })
      socket.once('error', (error) => {
        tunnel.status.error = `Could not reach ${spec.targetHost}:${spec.targetPort} on this computer (${error.message}).`
        this.emit(tunnel)
      })
    }
    // Servers report the bind address back as given; match by port as a fallback.
    const routeKeys = [`${spec.bindHost}:${port}`, `*:${port}`]
    for (const k of routeKeys) routes.set(k, handler)
    tunnel.stop = () =>
      new Promise((resolve) => {
        for (const k of routeKeys) routes.delete(k)
        for (const s of tunnel.sockets) s.destroy()
        try {
          client.unforwardIn(spec.bindHost, port, () => resolve())
        } catch {
          resolve() // connection already gone
        }
      })
  }

  /** A minimal SOCKS5 server (no auth, CONNECT only), exiting at the SSH server. */
  private async socks(
    client: Client,
    socket: Socket,
    tunnel: Tunnel,
    opened: () => void,
    closed: () => void
  ): Promise<void> {
    socket.on('error', () => socket.destroy())
    let buffer = Buffer.alloc(0)
    const need = (n: number) =>
      new Promise<Buffer>((resolve, reject) => {
        const check = () => {
          if (buffer.length >= n) {
            const out = buffer.subarray(0, n)
            buffer = buffer.subarray(n)
            socket.off('data', onData)
            socket.off('close', onClose)
            resolve(out)
          }
        }
        const onData = (chunk: Buffer) => {
          buffer = Buffer.concat([buffer, chunk])
          check()
        }
        const onClose = () => reject(new Error('closed'))
        socket.on('data', onData)
        socket.on('close', onClose)
        check()
      })
    try {
      const [version, methodCount] = await need(2)
      if (version !== 5) throw new Error('Only SOCKS5 is supported')
      const methods = await need(methodCount as number)
      if (!methods.includes(0)) {
        socket.end(Buffer.from([5, 0xff]))
        return
      }
      socket.write(Buffer.from([5, 0]))
      const [, command, , addressType] = await need(4)
      let host: string
      if (addressType === 1) host = [...(await need(4))].join('.')
      else if (addressType === 3) host = (await need((await need(1))[0] as number)).toString('utf8')
      else if (addressType === 4) {
        const raw = await need(16)
        host = Array.from({ length: 8 }, (_, i) => raw.readUInt16BE(i * 2).toString(16)).join(':')
      } else throw new Error('Bad address type')
      const port = (await need(2)).readUInt16BE(0)
      const reply = (code: number) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0])
      if (command !== 1) {
        socket.end(reply(7)) // command not supported
        return
      }
      socket.pause()
      let stream: ClientChannel
      try {
        stream = await forwardOut(client, '127.0.0.1', 0, host, port)
      } catch {
        socket.end(reply(5)) // connection refused
        return
      }
      socket.write(reply(0))
      if (buffer.length) stream.write(buffer)
      opened()
      pipeBoth(socket, stream, tunnel.sockets, closed)
      socket.resume()
    } catch {
      socket.destroy()
    }
  }

  async stop(sessionId: string, key: string, ownerId: number): Promise<boolean> {
    const tunnel = this.tunnels.get(this.id(sessionId, key))
    if (!tunnel || tunnel.ownerId !== ownerId) return false
    await this.shutdown(tunnel, 'stopped')
    return true
  }

  private async shutdown(tunnel: Tunnel, state: 'stopped' | 'failed', error?: string) {
    this.tunnels.delete(this.id(tunnel.status.sessionId, tunnel.status.key))
    if (tunnel.status.state === 'active') await tunnel.stop().catch(() => {})
    tunnel.status.state = state
    tunnel.status.connections = 0
    if (error) tunnel.status.error = error
    else delete tunnel.status.error
    this.emit(tunnel)
  }

  /** The session ended: its tunnels go with it. */
  async closeSession(sessionId: string, reason?: string): Promise<void> {
    const ended = [...this.tunnels.values()].filter((t) => t.status.sessionId === sessionId)
    await Promise.all(ended.map((t) => this.shutdown(t, reason ? 'failed' : 'stopped', reason)))
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.tunnels.values()].map((t) => this.shutdown(t, 'stopped')))
  }
}
