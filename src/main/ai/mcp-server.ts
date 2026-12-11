import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ToolDefinition } from '@shared/ai'

/**
 * A minimal MCP server (Streamable HTTP transport, JSON responses only) bound
 * to 127.0.0.1. It serves ShellCraft's terminal tools to AI CLIs.
 *
 * Every request needs a bearer token. Requests that carry an Origin header are
 * refused (a web page can't reach it, even through DNS rebinding), and the Host
 * header must be the loopback address.
 */

export const MCP_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const MAX_BODY = 1024 * 1024

export interface McpCaller {
  /** Shown to the user next to the tool call ("Claude Code", "External client"). */
  label: string
}

export interface McpToolResult {
  text: string
  isError: boolean
}

export interface McpServerOptions<C extends McpCaller> {
  tools: () => ToolDefinition[]
  /** Returns the caller a token belongs to, or null. */
  authorize: (token: string) => C | null
  call: (caller: C, name: string, args: Record<string, unknown>) => Promise<McpToolResult>
  serverName?: string
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

type JsonRpcId = string | number

export class McpHttpServer<C extends McpCaller> {
  private server: Server | null = null

  constructor(private readonly options: McpServerOptions<C>) {}

  get port(): number | null {
    const address = this.server?.address() as AddressInfo | null | undefined
    return address?.port ?? null
  }

  get url(): string | null {
    return this.port ? `http://127.0.0.1:${this.port}/mcp` : null
  }

  /** Listens on `port` (0 = any free port). Falls back to any port if it is taken. */
  async listen(port = 0): Promise<void> {
    if (this.server) return
    const server = createServer((req, res) => void this.onRequest(req, res))
    server.requestTimeout = 0 // a tool call can wait for the user's approval
    server.headersTimeout = 10_000
    const tryListen = (p: number): Promise<void> =>
      new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(p, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
    try {
      await tryListen(port)
    } catch (error) {
      if (port === 0) throw error
      await tryListen(0)
    }
    this.server = server
  }

  async close(): Promise<void> {
    const server = this.server
    this.server = null
    if (!server) return
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body?: unknown): void => {
      if (res.headersSent || res.destroyed) return
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store'
      })
      res.end(body === undefined ? undefined : JSON.stringify(body))
    }

    const port = this.port
    const host = req.headers.host ?? ''
    if (req.headers.origin || (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)) {
      return send(403, { error: 'forbidden' })
    }
    const path = (req.url ?? '').split('?')[0]
    if (path !== '/mcp') return send(404, { error: 'not found' })

    const auth = req.headers.authorization ?? ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    const caller = token ? this.options.authorize(token) : null
    if (!caller) {
      res.setHeader('WWW-Authenticate', 'Bearer')
      return send(401, { error: 'unauthorized' })
    }

    if (req.method === 'DELETE') return send(200, {})
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return send(405, { error: 'method not allowed' })
    }

    let message: { jsonrpc?: string; id?: JsonRpcId; method?: string; params?: unknown }
    try {
      let body = ''
      let size = 0
      req.setEncoding('utf8')
      for await (const chunk of req) {
        size += Buffer.byteLength(chunk as string)
        if (size > MAX_BODY) return send(413, { error: 'too large' })
        body += chunk as string
      }
      message = JSON.parse(body) as typeof message
    } catch {
      return send(400, rpcError(null, -32700, 'Parse error'))
    }
    if (!message || Array.isArray(message) || message.jsonrpc !== '2.0') {
      return send(400, rpcError(null, -32600, 'Invalid request'))
    }
    // Notifications and responses need no answer.
    if (message.id === undefined || typeof message.method !== 'string') return send(202)

    const id = message.id
    const params = (message.params ?? {}) as Record<string, unknown>
    switch (message.method) {
      case 'initialize': {
        const asked = typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : ''
        return send(
          200,
          rpcResult(id, {
            protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked)
              ? asked
              : MCP_PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: this.options.serverName ?? 'shellcraft', version: '1.0.0' },
            instructions: 'Tools for the terminals open in ShellCraft. Call list_terminals first.'
          })
        )
      }
      case 'ping':
        return send(200, rpcResult(id, {}))
      case 'tools/list':
        return send(200, rpcResult(id, { tools: this.options.tools() }))
      case 'tools/call': {
        const name = typeof params['name'] === 'string' ? params['name'] : ''
        if (!this.options.tools().some((tool) => tool.name === name)) {
          return send(200, rpcError(id, -32602, `Unknown tool: ${name}`))
        }
        const args =
          params['arguments'] && typeof params['arguments'] === 'object'
            ? (params['arguments'] as Record<string, unknown>)
            : {}
        let result: McpToolResult
        try {
          result = await this.options.call(caller, name, args)
        } catch (error) {
          result = { text: error instanceof Error ? error.message : String(error), isError: true }
        }
        return send(
          200,
          rpcResult(id, { content: [{ type: 'text', text: result.text }], isError: result.isError })
        )
      }
      default:
        return send(200, rpcError(id, -32601, 'Method not found'))
    }
  }
}

function rpcResult(id: JsonRpcId, result: unknown): unknown {
  return { jsonrpc: '2.0', id, result }
}

function rpcError(id: JsonRpcId | null, code: number, message: string): unknown {
  return { jsonrpc: '2.0', id, error: { code, message } }
}
