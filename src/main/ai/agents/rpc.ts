import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { killTree, onLines, spawnCli, stderrSummary } from './process'

/**
 * JSON-RPC 2.0 over a child process's stdin/stdout, one message per line.
 * Used for the Agent Client Protocol (Antigravity, Gemini CLI) and the Codex
 * app-server. Requests from the process are answered by `onRequest`.
 */

interface Pending {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | null
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined
  ) {
    super(message)
  }
}

export class JsonRpcProcess {
  private nextId = 0
  private readonly pending = new Map<number, Pending>()
  private stderr = ''
  closed = false
  onNotification: (method: string, params: unknown) => void = () => {}
  onRequest: (method: string, params: unknown) => Promise<unknown> | unknown = () => {
    throw new RpcError('Not supported by ShellCraft', -32601)
  }
  onClose: (error: Error) => void = () => {}

  private readonly child: ChildProcessWithoutNullStreams

  constructor(
    executable: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv },
    private readonly name: string
  ) {
    this.child = spawnCli(executable, args, options)
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-8_000)
    })
    this.child.stdin.on('error', () => {})
    onLines(this.child.stdout, (line) => this.receive(line))
    this.child.once('error', (error) => this.fail(error))
    this.child.once('close', (code) => {
      const detail = stderrSummary(this.stderr)
      this.fail(
        new Error(`${this.name} exited (${code ?? 'killed'})${detail ? `: ${detail}` : ''}`)
      )
    })
  }

  /** The last lines the process wrote to stderr (for error messages). */
  get diagnostics(): string {
    return stderrSummary(this.stderr)
  }

  private fail(error: Error): void {
    if (this.closed && this.pending.size === 0) return
    this.closed = true
    const reason =
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? new Error(`${this.name} could not be started: the program was not found.`)
        : error
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(reason)
    }
    this.pending.clear()
    this.onClose(reason)
  }

  private write(message: unknown): void {
    if (!this.closed && this.child.stdin.writable) {
      this.child.stdin.write(JSON.stringify(message) + '\n')
    }
  }

  request<T>(method: string, params: unknown, timeoutMs: number | null = 60_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error(`${this.name} is not running`))
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs === null
          ? null
          : setTimeout(() => {
              this.pending.delete(id)
              const detail = this.diagnostics
              reject(
                new Error(`${this.name} did not answer ${method}${detail ? `: ${detail}` : ''}`)
              )
            }, timeoutMs)
      this.pending.set(id, { method, resolve: resolve as (v: unknown) => void, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params?: unknown): void {
    this.write({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
  }

  private receive(line: string): void {
    if (!line.startsWith('{')) return
    let message: {
      id?: number | string
      method?: string
      params?: unknown
      result?: unknown
      error?: { message?: string; code?: number }
    }
    try {
      message = JSON.parse(line) as typeof message
    } catch {
      return
    }
    if (message.method === undefined && message.id !== undefined) {
      const id = Number(message.id)
      const entry = this.pending.get(id)
      if (!entry) return
      this.pending.delete(id)
      if (entry.timer) clearTimeout(entry.timer)
      if (message.error) {
        entry.reject(
          new RpcError(message.error.message ?? `${entry.method} failed`, message.error.code)
        )
      } else {
        entry.resolve(message.result)
      }
      return
    }
    if (typeof message.method !== 'string') return
    if (message.id !== undefined) {
      const id = message.id
      const method = message.method
      void (async () => {
        try {
          const result = await this.onRequest(method, message.params)
          this.write({ jsonrpc: '2.0', id, result: result ?? null })
        } catch (error) {
          this.write({
            jsonrpc: '2.0',
            id,
            error: {
              code: error instanceof RpcError && error.code !== undefined ? error.code : -32603,
              message: error instanceof Error ? error.message : String(error)
            }
          })
        }
      })()
      return
    }
    this.onNotification(message.method, message.params)
  }

  kill(): void {
    this.closed = true
    killTree(this.child)
  }
}
