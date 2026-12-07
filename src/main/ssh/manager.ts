import { SshSession, type SessionOptions, type SshDeps } from './session'

/** Owns every SSH terminal session, keyed like local PTYs by session id. */
export class SshManager {
  private readonly sessions = new Map<string, SshSession>()

  constructor(private readonly deps: Omit<SshDeps, 'onClosed'>) {}

  create(options: SessionOptions): void {
    if (this.sessions.has(options.sessionId)) {
      throw new Error(`Session ${options.sessionId} already exists`)
    }
    const session = new SshSession(options, {
      ...this.deps,
      onClosed: (id) => {
        if (this.sessions.get(id) === session) this.sessions.delete(id)
      }
    })
    // A session can fail synchronously-fast (e.g. no hops); only keep live ones.
    this.sessions.set(options.sessionId, session)
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId)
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
