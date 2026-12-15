import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import {
  PlainTextLogFilter,
  lineTime,
  logFileName,
  type ActiveLog,
  type LogFormat
} from '@shared/logging'

export interface StartOptions {
  sessionId: string
  ownerId: number
  title: string
  directory: string
  format: LogFormat
  timestamps: boolean
}

interface OpenLog {
  sessionId: string
  ownerId: number
  path: string
  fd: number
  filter: PlainTextLogFilter | null
  pending: string
  timer: ReturnType<typeof setTimeout> | null
}

/** Write to disk at most this often, or sooner once this much is buffered. */
export const LOG_FLUSH_MS = 250
export const LOG_FLUSH_BYTES = 64 * 1024

export type LogListener = (ownerId: number, sessionId: string, path: string | null) => void

/**
 * Records terminal output to files, one per session. Output is buffered and
 * written with sync calls, so a log is complete even when the app quits
 * right after the last chunk.
 */
export class SessionLogger {
  private readonly logs = new Map<string, OpenLog>()

  constructor(
    private readonly onChange: LogListener = () => {},
    private readonly now: () => Date = () => new Date()
  ) {}

  start(options: StartOptions): string {
    const existing = this.logs.get(options.sessionId)
    if (existing) return existing.path
    mkdirSync(options.directory, { recursive: true })
    const started = this.now()
    let path = join(options.directory, logFileName(options.title, started))
    // Two tabs with the same title started in the same second.
    for (let n = 2; this.isOpenPath(path); n++) {
      path = join(options.directory, logFileName(`${options.title} ${n}`, started))
    }
    const fd = openSync(path, 'a')
    const log: OpenLog = {
      sessionId: options.sessionId,
      ownerId: options.ownerId,
      path,
      fd,
      filter:
        options.format === 'text'
          ? new PlainTextLogFilter(options.timestamps ? () => lineTime(this.now()) : undefined)
          : null,
      pending: '',
      timer: null
    }
    this.logs.set(options.sessionId, log)
    if (log.filter) {
      log.pending += `--- ShellCraft log: ${options.title} - started ${started.toLocaleString()} ---\n`
      this.flush(log)
    }
    this.onChange(log.ownerId, log.sessionId, path)
    return path
  }

  private isOpenPath(path: string): boolean {
    for (const log of this.logs.values()) if (log.path === path) return true
    return false
  }

  /** Called with every chunk of output a session produces. Cheap when not logging. */
  write(sessionId: string, data: string): void {
    const log = this.logs.get(sessionId)
    if (!log) return
    log.pending += log.filter ? log.filter.feed(data) : data
    if (log.pending.length >= LOG_FLUSH_BYTES) this.flush(log)
    else if (!log.timer && log.pending) log.timer = setTimeout(() => this.flush(log), LOG_FLUSH_MS)
  }

  private flush(log: OpenLog): void {
    if (log.timer) {
      clearTimeout(log.timer)
      log.timer = null
    }
    if (!log.pending) return
    const text = log.pending
    log.pending = ''
    try {
      writeSync(log.fd, text)
    } catch (error) {
      // Disk full or the folder vanished: stop rather than fail on every chunk.
      console.error(`[log] cannot write ${log.path}`, error)
      this.close(log, null)
    }
  }

  /** Stops a log; `reason` is written as the last line (text format). */
  stop(sessionId: string, reason = 'stopped'): string | null {
    const log = this.logs.get(sessionId)
    if (!log) return null
    this.close(log, reason)
    return log.path
  }

  private close(log: OpenLog, reason: string | null): void {
    if (this.logs.get(log.sessionId) !== log) return
    this.logs.delete(log.sessionId)
    if (reason !== null) {
      if (log.filter) {
        log.pending += log.filter.flush()
        log.pending += `--- ${reason} ${this.now().toLocaleString()} ---\n`
      }
      try {
        if (log.timer) clearTimeout(log.timer)
        log.timer = null
        if (log.pending) writeSync(log.fd, log.pending)
      } catch {
        // Nothing more we can do; the file has what it had.
      }
    }
    if (log.timer) clearTimeout(log.timer)
    try {
      closeSync(log.fd)
    } catch {
      // Already closed.
    }
    this.onChange(log.ownerId, log.sessionId, null)
  }

  get(sessionId: string): ActiveLog | null {
    const log = this.logs.get(sessionId)
    return log ? { sessionId, path: log.path } : null
  }

  owner(sessionId: string): number | null {
    return this.logs.get(sessionId)?.ownerId ?? null
  }

  list(ownerId: number): ActiveLog[] {
    return [...this.logs.values()]
      .filter((log) => log.ownerId === ownerId)
      .map((log) => ({ sessionId: log.sessionId, path: log.path }))
  }

  stopOwner(ownerId: number): void {
    for (const log of [...this.logs.values()]) {
      if (log.ownerId === ownerId) this.close(log, 'window closed')
    }
  }

  stopAll(): void {
    for (const log of [...this.logs.values()]) this.close(log, 'ShellCraft closed')
  }

  get size(): number {
    return this.logs.size
  }
}
