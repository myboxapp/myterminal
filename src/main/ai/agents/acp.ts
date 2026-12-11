import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { AI_SYSTEM_PROMPT } from '@shared/ai'
import { killTree, onLines, spawnCli, stderrSummary } from './process'
import { isShellCraftTool, MCP_SERVER_NAME, type Agent, type TurnContext } from './types'

/**
 * Agents that speak the Agent Client Protocol over stdio (JSON-RPC lines):
 * Antigravity (`agy acp --stdio`) and Gemini CLI (`gemini --experimental-acp`).
 * One process per chat, kept between messages.
 */

const PROTOCOL_VERSION = 1

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | null
}

interface PermissionOption {
  optionId?: string
  kind?: string
}

/** Picks the answer to an ACP permission request. Exported for tests. */
export function choosePermission(params: unknown): string | null {
  const p = params as {
    toolCall?: { title?: string; rawInput?: unknown; kind?: string; toolCallId?: string }
    options?: PermissionOption[]
  }
  const options = Array.isArray(p?.options) ? p.options : []
  const title = `${p?.toolCall?.title ?? ''} ${p?.toolCall?.toolCallId ?? ''}`
  // Our own tools ask the user in ShellCraft; anything else the agent wants to do itself is refused.
  const wanted = isShellCraftTool(title) ? 'allow_once' : 'reject_once'
  return options.find((o) => o.kind === wanted && o.optionId)?.optionId ?? null
}

class AcpConnection {
  private nextId = 0
  private readonly pending = new Map<number, Pending>()
  private stderr = ''
  closed = false
  onNotification: (method: string, params: unknown) => void = () => {}

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly name: string
  ) {
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-8_000)
    })
    child.stdin.on('error', () => {})
    onLines(child.stdout, (line) => this.receive(line))
    child.once('error', (error) => this.fail(error))
    child.once('close', (code) =>
      this.fail(
        new Error(
          `${this.name} exited (${code ?? 'killed'})${this.stderr ? `: ${stderrSummary(this.stderr)}` : ''}`
        )
      )
    )
  }

  private fail(error: Error): void {
    this.closed = true
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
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
              reject(new Error(`${this.name} did not answer ${method}`))
            }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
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
    if (message.method === undefined && typeof message.id === 'number') {
      const entry = this.pending.get(message.id)
      if (!entry) return
      this.pending.delete(message.id)
      if (entry.timer) clearTimeout(entry.timer)
      if (message.error) entry.reject(new Error(message.error.message ?? 'ACP error'))
      else entry.resolve(message.result)
      return
    }
    if (typeof message.method !== 'string') return
    if (message.id !== undefined) {
      // A request from the agent to us.
      if (message.method === 'session/request_permission') {
        const optionId = choosePermission(message.params)
        this.write({
          jsonrpc: '2.0',
          id: message.id,
          result: {
            outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' }
          }
        })
      } else {
        this.write({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32601, message: 'Not supported by ShellCraft' }
        })
      }
      return
    }
    this.onNotification(message.method, message.params)
  }

  kill(): void {
    this.closed = true
    killTree(this.child)
  }
}

export class AcpAgent implements Agent {
  private connection: AcpConnection | null = null
  private executable = ''
  private sessionId: string | null = null
  private loadSession = false
  private emit: TurnContext['emit'] = () => {}
  private replaying = false
  private readonly ownCalls = new Set<string>()

  constructor(
    private readonly name: string,
    private readonly args: string[]
  ) {}

  private async connect(ctx: TurnContext): Promise<AcpConnection> {
    if (this.connection && !this.connection.closed && this.executable === ctx.executable) {
      return this.connection
    }
    this.close()
    const child = spawnCli(ctx.executable, this.args, { cwd: ctx.cwd, env: ctx.env })
    const connection = new AcpConnection(child, this.name)
    connection.onNotification = (method, params) => this.notification(method, params)
    this.connection = connection
    this.executable = ctx.executable
    this.sessionId = null
    const info = await connection.request<{
      protocolVersion?: number
      agentCapabilities?: { loadSession?: boolean }
    }>(
      'initialize',
      {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'shellcraft', title: 'ShellCraft', version: '1.0.0' }
      },
      30_000
    )
    this.loadSession = !!info?.agentCapabilities?.loadSession
    return connection
  }

  private mcpServers(ctx: TurnContext): unknown[] {
    return [
      {
        type: 'http',
        name: MCP_SERVER_NAME,
        url: ctx.mcp.url,
        headers: [{ name: 'Authorization', value: `Bearer ${ctx.mcp.token}` }]
      }
    ]
  }

  private notification(method: string, params: unknown): void {
    if (method !== 'session/update' || this.replaying) return
    const p = params as { sessionId?: string; update?: Record<string, unknown> }
    if (p.sessionId && p.sessionId !== this.sessionId) return
    const update = p.update ?? {}
    const kind = update['sessionUpdate']
    if (kind === 'agent_message_chunk') {
      const content = update['content'] as { type?: string; text?: string } | undefined
      if (content?.type === 'text' && content.text) this.emit({ type: 'text', text: content.text })
      return
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const title = String(update['title'] ?? '')
      const id = String(update['toolCallId'] ?? title)
      // ShellCraft's own tools are shown by the sidebar already.
      if (kind === 'tool_call' && isShellCraftTool(`${title} ${id}`)) this.ownCalls.add(id)
      if (this.ownCalls.has(id)) return
      const status = update['status']
      this.emit({
        type: 'activity',
        id,
        title,
        status: status === 'completed' ? 'done' : status === 'failed' ? 'failed' : 'running'
      })
    }
  }

  async turn(ctx: TurnContext): Promise<void> {
    this.emit = ctx.emit
    const connection = await this.connect(ctx)
    let first = false
    if (!this.sessionId) {
      if (ctx.resume && this.loadSession) {
        try {
          this.replaying = true
          this.sessionId = ctx.resume
          await connection.request(
            'session/load',
            { sessionId: ctx.resume, cwd: ctx.cwd, mcpServers: this.mcpServers(ctx) },
            60_000
          )
        } catch {
          this.sessionId = null
        } finally {
          this.replaying = false
        }
      }
      if (!this.sessionId) {
        const session = await connection.request<{ sessionId: string }>(
          'session/new',
          { cwd: ctx.cwd, mcpServers: this.mcpServers(ctx) },
          60_000
        )
        this.sessionId = session.sessionId
        first = true
      }
      ctx.emit({ type: 'session', sessionId: this.sessionId })
    }
    const sessionId = this.sessionId
    const cancel = (): void => connection.notify('session/cancel', { sessionId })
    ctx.signal.addEventListener('abort', cancel, { once: true })
    try {
      const text = first ? `${AI_SYSTEM_PROMPT}\n\n---\n\n${ctx.text}` : ctx.text
      const result = await connection.request<{ stopReason?: string }>(
        'session/prompt',
        { sessionId, prompt: [{ type: 'text', text }] },
        null
      )
      if (result?.stopReason === 'refusal') throw new Error(`${this.name} refused the request.`)
    } catch (error) {
      if (ctx.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      if (/auth|log ?in|credential/i.test(message)) {
        throw new Error(`${this.name} is not signed in. Sign in with its CLI first. (${message})`, {
          cause: error
        })
      }
      throw error instanceof Error ? error : new Error(message)
    } finally {
      ctx.signal.removeEventListener('abort', cancel)
    }
  }

  close(): void {
    this.connection?.kill()
    this.connection = null
    this.sessionId = null
  }
}
