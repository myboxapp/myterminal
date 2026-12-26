import { homedir } from 'node:os'
import type { IPty } from 'node-pty'
import type { ShellProfile } from '@shared/ipc-contract'

export interface PtyFactory {
  spawn(
    file: string,
    args: string[],
    options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }
  ): IPty
}

export interface PtySink {
  /** Owner id (the window's webContents id). */
  ownerId: number
  isDestroyed(): boolean
  data(sessionId: string, data: string): void
  exit(sessionId: string, exitCode: number, signal?: number): void
}

interface Session {
  id: string
  pty: IPty
  sink: PtySink
  buffer: string
  flushTimer: ReturnType<typeof setTimeout> | null
  /** The page that opened it is gone: send nothing more. */
  orphaned: boolean
}

/** Flush output after this many ms, or sooner once the buffer reaches FLUSH_BYTES. */
export const FLUSH_MS = 8
export const FLUSH_BYTES = 64 * 1024

function cleanEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    // Don't leak Electron/Node internals into user shells.
    if (key.startsWith('ELECTRON_') || key === 'NODE_OPTIONS') continue
    out[key] = value
  }
  out['TERM'] = 'xterm-256color'
  out['COLORTERM'] = 'truecolor'
  out['TERM_PROGRAM'] = 'Shelltron'
  return out
}

/**
 * Owns every local PTY. Output is batched per session so the renderer gets a
 * few messages per frame instead of one per chunk.
 */
export class PtyManager {
  private readonly sessions = new Map<string, Session>()

  constructor(
    private readonly factory: PtyFactory,
    private readonly env: NodeJS.ProcessEnv = process.env
  ) {}

  create(options: {
    sessionId: string
    profile: ShellProfile
    cols: number
    rows: number
    cwd?: string
    sink: PtySink
  }): { pid: number } {
    if (this.sessions.has(options.sessionId)) {
      throw new Error(`Session ${options.sessionId} already exists`)
    }
    const pty = this.factory.spawn(options.profile.command, options.profile.args, {
      name: 'xterm-256color',
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd ?? homedir(),
      env: cleanEnv(this.env)
    })
    const session: Session = {
      id: options.sessionId,
      pty,
      sink: options.sink,
      buffer: '',
      flushTimer: null,
      orphaned: false
    }
    this.sessions.set(session.id, session)

    pty.onData((data) => this.push(session, data))
    pty.onExit(({ exitCode, signal }) => {
      if (session.orphaned) return
      this.flush(session)
      this.sessions.delete(session.id)
      if (!session.sink.isDestroyed()) session.sink.exit(session.id, exitCode, signal)
    })
    return { pid: pty.pid }
  }

  private push(session: Session, data: string): void {
    if (session.orphaned) return
    session.buffer += data
    if (session.buffer.length >= FLUSH_BYTES) {
      this.flush(session)
    } else if (!session.flushTimer) {
      session.flushTimer = setTimeout(() => this.flush(session), FLUSH_MS)
    }
  }

  private flush(session: Session): void {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer)
      session.flushTimer = null
    }
    if (!session.buffer) return
    const data = session.buffer
    session.buffer = ''
    if (!session.sink.isDestroyed()) session.sink.data(session.id, data)
  }

  private owned(sessionId: string, ownerId: number): Session | null {
    const session = this.sessions.get(sessionId)
    return session && session.sink.ownerId === ownerId ? session : null
  }

  owns(sessionId: string, ownerId: number): boolean {
    return this.owned(sessionId, ownerId) !== null
  }

  write(sessionId: string, data: string, ownerId: number): void {
    this.owned(sessionId, ownerId)?.pty.write(data)
  }

  resize(sessionId: string, cols: number, rows: number, ownerId: number): void {
    const session = this.owned(sessionId, ownerId)
    if (!session) return
    try {
      session.pty.resize(cols, rows)
    } catch {
      // The process may have exited between the check and the call.
    }
  }

  kill(sessionId: string, ownerId: number): boolean {
    const session = this.owned(sessionId, ownerId)
    if (!session) return false
    this.terminate(session)
    return true
  }

  /**
   * Kills every session belonging to a window (called when it closes or reloads).
   * Their exits are not reported: on a reload the outgoing page would see its last
   * shell end, close its last tab and with it the window.
   */
  killOwner(ownerId: number): void {
    for (const session of [...this.sessions.values()]) {
      if (session.sink.ownerId !== ownerId) continue
      session.orphaned = true
      this.terminate(session)
    }
  }

  killAll(): void {
    for (const session of [...this.sessions.values()]) this.terminate(session)
  }

  private terminate(session: Session): void {
    if (session.flushTimer) clearTimeout(session.flushTimer)
    this.sessions.delete(session.id)
    try {
      session.pty.kill()
    } catch {
      // Already gone.
    }
  }

  get size(): number {
    return this.sessions.size
  }
}
