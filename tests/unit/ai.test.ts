import { request } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TERMINAL_TOOLS, toolArgSchemas, type AiChatEvent } from '@shared/ai'
import { openDatabase } from '../../src/main/db/connection'
import { LibraryRepository } from '../../src/main/library/repository'
import { McpHttpServer } from '../../src/main/ai/mcp-server'
import { findOnPath } from '../../src/main/ai/detect'
import { AiSettingsStore, defaultSettings } from '../../src/main/ai/settings'
import { ClaudeStreamParser } from '../../src/main/ai/agents/claude-code'
import { CodexEventParser, codexArgs } from '../../src/main/ai/agents/codex'
import { choosePermission } from '../../src/main/ai/agents/acp'
import { OpenAiAgent } from '../../src/main/ai/agents/openai'
import { bufferLines, clip, keySequence } from '../../src/renderer/src/lib/ai-text'
import { parseInline, parseMarkdown } from '../../src/renderer/src/lib/markdown-lite'

// ---- MCP server ---------------------------------------------------------------------

function post(
  url: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: unknown }> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => (text += chunk))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            json: text ? (JSON.parse(text) as unknown) : null
          })
        )
      }
    )
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

describe('MCP server', () => {
  const calls: { name: string; args: Record<string, unknown> }[] = []
  const server = new McpHttpServer<{ label: string }>({
    tools: () => TERMINAL_TOOLS,
    authorize: (token) => (token === 'secret' ? { label: 'test' } : null),
    call: async (_caller, name, args) => {
      calls.push({ name, args })
      return { text: `ran ${name}`, isError: false }
    }
  })
  const auth = { Authorization: 'Bearer secret' }

  beforeEach(async () => {
    calls.length = 0
    await server.listen()
  })
  afterEach(() => server.close())

  it('refuses requests without the token or from a web page', async () => {
    const url = server.url ?? ''
    const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
    expect((await post(url, ping)).status).toBe(401)
    expect((await post(url, ping, { Authorization: 'Bearer wrong' })).status).toBe(401)
    expect((await post(url, ping, { ...auth, Origin: 'https://evil.example' })).status).toBe(403)
    expect((await post(url, ping, { ...auth, Host: 'evil.example' })).status).toBe(403)
    expect((await post(url, ping, auth)).status).toBe(200)
  })

  it('initializes, lists and calls tools', async () => {
    const url = server.url ?? ''
    const init = await post(
      url,
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      auth
    )
    expect(init.json).toMatchObject({ result: { protocolVersion: '2025-06-18' } })
    const note = await post(url, { jsonrpc: '2.0', method: 'notifications/initialized' }, auth)
    expect(note.status).toBe(202)

    const list = (await post(url, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, auth)).json as {
      result: { tools: { name: string }[] }
    }
    expect(list.result.tools.map((t) => t.name)).toContain('run_command')

    const call = await post(
      url,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'read_terminal', arguments: { terminal_id: 'pty_1' } }
      },
      auth
    )
    expect(call.json).toMatchObject({
      result: { content: [{ type: 'text', text: 'ran read_terminal' }], isError: false }
    })
    expect(calls).toEqual([{ name: 'read_terminal', args: { terminal_id: 'pty_1' } }])

    const unknown = await post(
      url,
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'rm_rf' } },
      auth
    )
    expect(unknown.json).toMatchObject({ error: { code: -32602 } })
  })
})

// ---- detection ------------------------------------------------------------------------

describe('findOnPath', () => {
  it('finds Linux executables', () => {
    const exists = (p: string): boolean => p === '/home/u/.local/bin/claude'
    expect(findOnPath('claude', '/usr/bin:/home/u/.local/bin', 'linux', exists)).toBe(
      '/home/u/.local/bin/claude'
    )
    expect(findOnPath('codex', '/usr/bin', 'linux', exists)).toBeNull()
  })

  it('finds npm .cmd shims on Windows, not the extensionless script', () => {
    const files = new Set(['C:\\npm\\codex', 'C:\\npm\\codex.cmd'])
    const found = findOnPath('codex', 'C:\\Windows;C:\\npm', 'win32', (p) =>
      files.has(p.replace(/\//g, '\\'))
    )
    expect(found?.replace(/\//g, '\\')).toBe('C:\\npm\\codex.cmd')
  })
})

// ---- settings ---------------------------------------------------------------------------

describe('AI settings', () => {
  let repo: LibraryRepository
  let store: AiSettingsStore
  beforeEach(() => {
    repo = new LibraryRepository(openDatabase(':memory:'))
    store = new AiSettingsStore(() => repo, {
      canSaveSecrets: () => true,
      seal: async (text) => ({ scheme: 'test', data: Buffer.from(text).reverse() }),
      unseal: async (sealed) => (sealed ? Buffer.from(sealed.data).reverse().toString() : null)
    })
  })

  it('starts with the CLI connections and Ollama', () => {
    expect(store.load()).toEqual(defaultSettings())
    expect(store.load().connections.map((c) => c.kind)).toEqual([
      'claude-code',
      'codex',
      'antigravity',
      'gemini',
      'openai'
    ])
  })

  it('keeps API keys sealed in the secrets table, never in settings', async () => {
    const settings = await store.saveConnection({
      name: 'OpenAI',
      kind: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5',
      apiKey: 'sk-test-123'
    })
    const saved = settings.connections.at(-1)
    expect(saved).toMatchObject({ name: 'OpenAI', hasApiKey: true })
    expect(repo.getSetting('ai.settings')).not.toContain('sk-test-123')
    expect(repo.allSecrets().some((s) => s.data.toString().includes('sk-test-123'))).toBe(false)
    expect(await store.apiKey(saved?.id ?? '')).toBe('sk-test-123')

    // Saving without a key keeps it; null removes it.
    await store.saveConnection({
      id: saved?.id,
      name: 'OpenAI 2',
      kind: 'openai',
      baseUrl: 'https://api.openai.com/v1'
    })
    expect(await store.apiKey(saved?.id ?? '')).toBe('sk-test-123')
    await store.saveConnection({
      id: saved?.id,
      name: 'OpenAI',
      kind: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: null
    })
    expect(await store.apiKey(saved?.id ?? '')).toBeNull()
  })

  it('needs an endpoint for OpenAI-compatible connections', async () => {
    await expect(store.saveConnection({ name: 'x', kind: 'openai' })).rejects.toThrow(/endpoint/)
  })

  it('deletes a connection with its key and default', async () => {
    const settings = await store.saveConnection({
      name: 'Local',
      kind: 'openai',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: 'k'
    })
    const id = settings.connections.at(-1)?.id ?? ''
    store.update({ defaultConnectionId: id })
    const after = store.deleteConnection(id)
    expect(after.connections.some((c) => c.id === id)).toBe(false)
    expect(after.defaultConnectionId).toBeNull()
    expect(repo.getSecret(`aikey_${id}`)).toBeNull()
  })

  it('saves the external MCP token sealed and reuses it', async () => {
    const first = await store.mcpToken()
    expect(first.persistent).toBe(true)
    expect((await store.mcpToken()).token).toBe(first.token)
  })
})

// ---- agent output parsers ---------------------------------------------------------------

describe('Claude Code stream parser', () => {
  it('streams text, reports the session and its own tools', () => {
    const events: AiChatEvent[] = []
    const parser = new ClaudeStreamParser((e) => events.push(e))
    const lines = [
      { type: 'system', subtype: 'init', session_id: 's1' },
      { type: 'stream_event', event: { type: 'message_start' } },
      { type: 'stream_event', event: { delta: { type: 'text_delta', text: 'Hel' } } },
      { type: 'stream_event', event: { delta: { type: 'text_delta', text: 'lo' } } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Hello' },
            { type: 'tool_use', id: 't1', name: 'mcp__shellcraft__run_command' },
            { type: 'tool_use', id: 't2', name: 'WebSearch' }
          ]
        }
      },
      { type: 'result', subtype: 'success', is_error: false, result: 'Hello', session_id: 's1' }
    ]
    for (const line of lines) parser.line(JSON.stringify(line))
    parser.line('not json')
    expect(events).toEqual([
      { type: 'session', sessionId: 's1' },
      { type: 'text', text: 'Hel' },
      { type: 'text', text: 'lo' },
      { type: 'activity', id: 't2', title: 'WebSearch', status: 'running' },
      { type: 'session', sessionId: 's1' }
    ])
    expect(parser.finished).toBe(true)
    expect(parser.error).toBeNull()
  })

  it('explains a missing login', () => {
    const parser = new ClaudeStreamParser(() => {})
    parser.line(
      JSON.stringify({
        type: 'result',
        is_error: true,
        result: 'Invalid API key · Please run /login'
      })
    )
    expect(parser.error).toMatch(/not signed in/)
  })
})

describe('Codex', () => {
  it('passes the MCP endpoint without the token on the command line', () => {
    const args = codexArgs({
      mcp: { url: 'http://127.0.0.1:5000/mcp', token: 'tok' },
      model: '',
      resume: 'th_1',
      cwd: '/home/u'
    })
    expect(args).toContain('mcp_servers.shellcraft.url="http://127.0.0.1:5000/mcp"')
    expect(args.join(' ')).not.toContain('tok"')
    expect(args.slice(-3)).toEqual(['resume', 'th_1', '-'])
  })

  it('parses exec --json events', () => {
    const events: AiChatEvent[] = []
    const parser = new CodexEventParser((e) => events.push(e))
    const lines = [
      { type: 'thread.started', thread_id: 'th_1' },
      { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'ls' } },
      {
        type: 'item.completed',
        item: { id: 'i1', type: 'command_execution', command: 'ls', exit_code: 0 }
      },
      {
        type: 'item.completed',
        item: { id: 'i2', type: 'mcp_tool_call', server: 'shellcraft', tool: 'run_command' }
      },
      { type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'Done.' } },
      { type: 'turn.completed', usage: {} }
    ]
    for (const line of lines) parser.line(JSON.stringify(line))
    expect(events).toEqual([
      { type: 'session', sessionId: 'th_1' },
      { type: 'activity', id: 'i1', title: '$ ls', status: 'running' },
      { type: 'activity', id: 'i1', title: '$ ls', status: 'done' },
      { type: 'text', text: 'Done.' }
    ])
    expect(parser.finished).toBe(true)
  })

  it('reports a failed turn', () => {
    const parser = new CodexEventParser(() => {})
    parser.line(JSON.stringify({ type: 'turn.failed', error: { message: 'boom' } }))
    expect(parser.error).toBe('boom')
  })
})

describe('ACP permissions', () => {
  const options = [
    { optionId: 'yes', kind: 'allow_once' },
    { optionId: 'always', kind: 'allow_always' },
    { optionId: 'no', kind: 'reject_once' }
  ]
  it('allows ShellCraft tools once (ShellCraft asks the user itself)', () => {
    expect(choosePermission({ toolCall: { title: 'shellcraft: run_command' }, options })).toBe(
      'yes'
    )
  })
  it("refuses the agent's own tools", () => {
    expect(choosePermission({ toolCall: { title: 'Shell: rm -rf /' }, options })).toBe('no')
    expect(choosePermission({ toolCall: { title: 'Edit file' }, options: [] })).toBeNull()
  })
})

// ---- OpenAI-compatible tool loop -----------------------------------------------------------

function sse(chunks: unknown[]): Response {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

describe('OpenAI-compatible agent', () => {
  it('runs tool calls and streams the answer', async () => {
    const requests: { messages: { role: string }[]; tools: unknown[] }[] = []
    const replies = [
      sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'c1',
                    function: { name: 'run_command', arguments: '{"terminal_id":' }
                  }
                ]
              }
            }
          ]
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [{ index: 0, function: { arguments: '"pty_1","command":"ls"}' } }]
              }
            }
          ]
        }
      ]),
      sse([
        { choices: [{ delta: { content: 'Two ' } }] },
        { choices: [{ delta: { content: 'files.' } }] }
      ])
    ]
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)) as (typeof requests)[number])
      return replies.shift() as Response
    }) as unknown as typeof fetch
    const agent = new OpenAiAgent({ baseUrl: 'http://x/v1/', apiKey: null, fetch: fakeFetch })
    const events: AiChatEvent[] = []
    const toolCalls: unknown[] = []
    await agent.turn({
      executable: '',
      model: 'm',
      cwd: '/',
      text: 'what is here?',
      resume: null,
      mcp: { url: '', token: '' },
      env: {},
      signal: new AbortController().signal,
      emit: (e) => events.push(e),
      callTool: async (name, args) => {
        toolCalls.push({ name, args })
        return { text: 'a.txt\nb.txt', isError: false }
      }
    })
    expect(toolCalls).toEqual([
      { name: 'run_command', args: { terminal_id: 'pty_1', command: 'ls' } }
    ])
    expect(requests).toHaveLength(2)
    expect(requests[1]?.messages.map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool'
    ])
    expect(requests[0]?.tools).toHaveLength(TERMINAL_TOOLS.length)
    expect(
      events
        .filter((e) => e.type === 'text')
        .map((e) => (e as { text: string }).text)
        .join('')
    ).toBe('\n\nTwo files.')
  })

  it('needs a model name', async () => {
    const agent = new OpenAiAgent({ baseUrl: 'http://x/v1', apiKey: null })
    await expect(
      agent.turn({
        executable: '',
        model: '',
        cwd: '/',
        text: 'hi',
        resume: null,
        mcp: { url: '', token: '' },
        env: {},
        signal: new AbortController().signal,
        emit: () => {},
        callTool: async () => ({ text: '', isError: false })
      })
    ).rejects.toThrow(/model/)
  })
})

// ---- renderer helpers ---------------------------------------------------------------------

describe('terminal tool helpers', () => {
  it('maps key names to terminal input', () => {
    expect(keySequence(['Ctrl+C', 'Up', 'Enter'])).toBe('\x03\x1b[A\r')
  })

  it('reads buffer lines without trailing blanks', () => {
    const rows = ['$ ls', 'a', 'b', '', '']
    const buffer = {
      length: rows.length,
      getLine: (y: number) => ({ translateToString: () => rows[y] ?? '' })
    }
    expect(bufferLines(buffer, -5, 10)).toBe('$ ls\na\nb')
    expect(bufferLines(buffer, 1, 1)).toBe('a')
  })

  it('keeps the end of long output', () => {
    expect(clip('abcdef', 3)).toBe('[...3 earlier characters cut]\ndef')
  })

  it('validates tool arguments', () => {
    expect(
      toolArgSchemas.run_command.safeParse({ terminal_id: 'pty_1', command: 'ls' }).success
    ).toBe(true)
    expect(
      toolArgSchemas.run_command.safeParse({ terminal_id: '../x', command: 'ls' }).success
    ).toBe(false)
    expect(
      toolArgSchemas.send_input.safeParse({ terminal_id: 'pty_1', keys: ['Alt+F4'] }).success
    ).toBe(false)
  })
})

describe('markdown-lite', () => {
  it('parses code fences, lists and inline code', () => {
    const blocks = parseMarkdown(
      'Run this:\n\n```bash\nls -la\n```\n- one `x`\n- **two**\n1. first'
    )
    expect(blocks).toEqual([
      { kind: 'para', spans: [{ kind: 'text', text: 'Run this:' }] },
      { kind: 'code', lang: 'bash', text: 'ls -la' },
      {
        kind: 'list',
        ordered: false,
        items: [
          [
            { kind: 'text', text: 'one ' },
            { kind: 'code', text: 'x' }
          ],
          [{ kind: 'bold', text: 'two' }]
        ]
      },
      { kind: 'list', ordered: true, items: [[{ kind: 'text', text: 'first' }]] }
    ])
  })

  it('treats HTML as text', () => {
    expect(parseInline('<img src=x onerror=alert(1)>')).toEqual([
      { kind: 'text', text: '<img src=x onerror=alert(1)>' }
    ])
  })

  it('handles an unclosed fence while streaming', () => {
    expect(parseMarkdown('```sh\nls')).toEqual([{ kind: 'code', lang: 'sh', text: 'ls' }])
  })
})
