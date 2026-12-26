import type { Client } from 'ssh2'
import { SshSession, type SessionOptions, type SshDeps } from './session'

type SessionListener = (session: SshSession) => void

/** Owns every SSH terminal session, keyed like local PTYs by session id. */
export class SshManager {
  private readonly sessions = new Map<string, SshSession>()
  private readonly readyListeners = new Set<SessionListener>()
  private readonly closedListeners = new Set<SessionListener>()

  constructor(private readonly deps: Omit<SshDeps, 'onClosed' | 'onReady'>) {}

  /** Called once a session's shell is up (its connection can carry SFTP and tunnels). */
  onSessionReady(listener: SessionListener): () => void {
    this.readyListeners.add(listener)
    return () => this.readyListeners.delete(listener)
  }

  /** Called when a session ends, for any reason. */
  onSessionClosed(listener: SessionListener): () => void {
    this.closedListeners.add(listener)
    return () => this.closedListeners.delete(listener)
  }

  /** The live connection of a session this window owns, or null. */
  connection(sessionId: string, ownerId: number): { session: SshSession; client: Client } | null {
    const session = this.owned(sessionId, ownerId)
    return session?.connection ? { session, client: session.connection } : null
  }

  get(sessionId: string): SshSession | undefined {
    return this.sessions.get(sessionId)
  }

  create(options: SessionOptions): void {
    if (this.sessions.has(options.sessionId)) {
      throw new Error(`Session ${options.sessionId} already exists`)
    }
    const session = new SshSession(options, {
      ...this.deps,
      onClosed: (id) => {
        if (this.sessions.get(id) === session) this.sessions.delete(id)
        for (const listener of this.closedListeners) listener(session)
      },
      onReady: () => {
        for (const listener of this.readyListeners) listener(session)
      }
    })
    // A session can fail synchronously-fast (e.g. no hops); only keep live ones.
    this.sessions.set(options.sessionId, session)
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }

  owns(sessionId: string, ownerId: number): boolean {
    return this.owned(sessionId, ownerId) !== null
  }

  private owned(sessionId: string, ownerId: number): SshSession | null {
    const session = this.sessions.get(sessionId)
    return session && session.sink.ownerId === ownerId ? session : null
  }

  write(sessionId: string, data: string, ownerId: number): void {
    this.owned(sessionId, ownerId)?.write(data)
  }

  resize(sessionId: string, cols: number, rows: number, ownerId: number): void {
    this.owned(sessionId, ownerId)?.resize(cols, rows)
  }

  kill(sessionId: string, ownerId: number): boolean {
    const session = this.owned(sessionId, ownerId)
    if (!session) return false
    session.kill()
    return true
  }

  killOwner(ownerId: number): void {
    for (const session of [...this.sessions.values()]) {
      if (session.sink.ownerId === ownerId) session.kill()
    }
  }

  killAll(): void {
    for (const session of [...this.sessions.values()]) session.kill()
  }

  get size(): number {
    return this.sessions.size
  }
}
