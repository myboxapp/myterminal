import { request } from 'node:http'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TERMINAL_TOOLS, toolArgSchemas, type AiChatEvent } from '@shared/ai'
import type { TurnContext } from '../../src/main/ai/agents/types'
import { openDatabase } from '../../src/main/db/connection'
import { LibraryRepository } from '../../src/main/library/repository'
import { McpHttpServer } from '../../src/main/ai/mcp-server'
import { findOnPath } from '../../src/main/ai/detect'
import { AiSettingsStore, defaultSettings } from '../../src/main/ai/settings'
import {
  ClaudeStreamParser,
  claudeArgs,
  parseClaudeHelp
} from '../../src/main/ai/agents/claude-code'
import { CodexAgent, codexError, parseCodexModels } from '../../src/main/ai/agents/codex'
import { AcpAgent, acpModels, choosePermission } from '../../src/main/ai/agents/acp'
import { OpenAiAgent, openAiModels } from '../../src/main/ai/agents/openai'
import { claudeModels, inspectConnection } from '../../src/main/ai/inspect'
import { bufferLines, clip, keySequence } from '../../src/renderer/src/lib/ai-text'
import { parseInline, parseMarkdown } from '../../src/renderer/src/lib/markdown-lite'

function turnContext(): TurnContext {
  return {
    executable: '',
    model: '',
    effort: '',
    cwd: process.cwd(),
    text: 'hi',
    resume: null,
    mcp: { url: '', token: '' },
    env: {},
    signal: new AbortController().signal,
    emit: () => {},
    callTool: async () => ({ text: '', isError: false })
  }
}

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

const CLAUDE_HELP = `Usage: claude [options] [command] [prompt]
Options:
  --effort <level>                      Effort level for the current session
                                        (low, medium, high, xhigh, max)
  --include-partial-messages            Include partial message chunks
  --model <model>                       Model for the current session. Use an
                                        alias for the latest model (e.g.
                                        'fable', 'opus', or 'sonnet') or a
                                        model's full name.
  --strict-mcp-config                   Only use MCP servers from --mcp-config
  --tools <tools...>                    Built-in tools
`

describe('Claude Code options', () => {
  it('reads flags, thinking levels and model aliases from --help', () => {
    const features = parseClaudeHelp(CLAUDE_HELP)
    expect(features.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(features.aliases).toEqual(['fable', 'opus', 'sonnet', 'haiku'])
    expect(features.flags.has('--tools')).toBe(true)
    expect(claudeModels(features.aliases, features.efforts)[0]).toMatchObject({
      id: 'fable',
      efforts: features.efforts
    })
  })

  it('only passes flags this version has', () => {
    const files = { mcp: '/t/mcp.json', prompt: '/t/prompt.md' }
    const ctx = { resume: null, model: 'opus', effort: 'high' }
    const modern = claudeArgs(parseClaudeHelp(CLAUDE_HELP), files, ctx)
    expect(modern).toEqual(expect.arrayContaining(['--tools', '', '--effort', 'high']))
    expect(modern).toEqual(expect.arrayContaining(['--model', 'opus']))
    const old = claudeArgs({ flags: new Set(['--model']) }, files, ctx)
    expect(old).not.toContain('--effort')
    expect(old).not.toContain('--tools')
    expect(old).toContain('--disallowedTools')
    expect(old).toContain('--append-system-prompt')
  })
})

describe('Codex', () => {
  it('lists visible models with their thinking levels', () => {
    const models = parseCodexModels([
      {
        model: 'gpt-5',
        displayName: 'GPT-5',
        isDefault: true,
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }]
      },
      { model: 'hidden', hidden: true }
    ])
    expect(models).toEqual([
      {
        id: 'gpt-5',
        name: 'GPT-5',
        isDefault: true,
        efforts: ['low', 'high'],
        defaultEffort: 'medium'
      }
    ])
  })

  const fake = fileURLToPath(new URL('../fixtures/fake-codex.mjs', import.meta.url))
  const unix = process.platform !== 'win32'

  it.runIf(unix)('runs a turn through app-server with dynamic tools', async () => {
    const agent = new CodexAgent()
    const events: AiChatEvent[] = []
    const calls: string[] = []
    try {
      await agent.turn({
        ...turnContext(),
        executable: fake,
        model: 'gpt-x',
        effort: 'high',
        env: { ...process.env },
        emit: (e) => events.push(e),
        callTool: async (name) => {
          calls.push(name)
          return { text: 'pty_1 bash', isError: false }
        }
      })
    } finally {
      agent.close()
    }
    expect(calls).toEqual(['list_terminals'])
    expect(events).toEqual([
      { type: 'session', sessionId: 'thread_1' },
      { type: 'text', text: 'effort=high model=gpt-x tool=pty_1 bash' }
    ])
  })

  it.runIf(unix)("uses the account's default model when none is chosen", async () => {
    const agent = new CodexAgent()
    const events: AiChatEvent[] = []
    try {
      await agent.turn({
        ...turnContext(),
        executable: fake,
        env: { ...process.env },
        emit: (e) => events.push(e)
      })
    } finally {
      agent.close()
    }
    expect(events).toContainEqual({ type: 'text', text: 'effort= model=gpt-x tool=' })
  })

  it('explains a model the account cannot use', () => {
    const raw =
      '{"type":"error","status":400,"error":{"type":"invalid_request_error","message":"The \'gpt-z\' model is not supported when using Codex with a ChatGPT account.","code":"model_not_found"}}'
    const text = codexError(raw)
    expect(text).toMatch(/^Codex: The 'gpt-z' model is not supported/)
    expect(text).toMatch(/Pick another model/)
    expect(text).not.toContain('{')
  })

  it.runIf(unix)('explains a missing sign-in', async () => {
    const agent = new CodexAgent()
    await expect(
      agent.turn({
        ...turnContext(),
        executable: fake,
        env: { ...process.env, FAKE_CODEX_SIGNED_IN: '0' }
      })
    ).rejects.toThrow(/codex login/)
    agent.close()
  })

  it.runIf(unix)('inspects models, thinking levels and the account', async () => {
    const result = await inspectConnection({
      connection: {
        id: 'cli-codex',
        name: 'Codex',
        kind: 'codex',
        executable: fake,
        model: '',
        effort: '',
        baseUrl: '',
        hasApiKey: false
      },
      executable: fake,
      apiKey: null,
      env: { ...process.env }
    })
    expect(result.error).toBeNull()
    expect(result.signedIn).toBe(true)
    expect(result.account).toBe('dev@example.com (plus)')
    expect(result.models.map((m) => m.id)).toEqual(['gpt-x'])
    expect(result.models[0]?.efforts).toEqual(['low', 'medium', 'high'])
  })

  it('reports a CLI that is not installed', async () => {
    const result = await inspectConnection({
      connection: {
        id: 'cli-codex',
        name: 'Codex',
        kind: 'codex',
        executable: '',
        model: '',
        effort: '',
        baseUrl: '',
        hasApiKey: false
      },
      executable: null,
      apiKey: null,
      env: {}
    })
    expect(result.error).toMatch(/not found/)
    expect(result.loginCommand).toBe('codex login')
  })
})

describe('ACP models', () => {
  it('reads model and thinking options', () => {
    const models = acpModels({
      configOptions: [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          currentValue: 'pro',
          options: [
            { value: 'pro', name: 'Pro' },
            { group: 'more', options: [{ value: 'flash', name: 'Flash' }] }
          ]
        },
        {
          id: 'thinking',
          category: 'thought_level',
          type: 'select',
          currentValue: 'high',
          options: [{ value: 'low' }, { value: 'high' }]
        }
      ]
    })
    expect(models.map((m) => [m.id, m.isDefault])).toEqual([
      ['pro', true],
      ['flash', false]
    ])
    expect(models[0]?.efforts).toEqual(['low', 'high'])
    expect(models[0]?.defaultEffort).toBe('high')
  })

  it('falls back to the older models field', () => {
    const models = acpModels({
      models: { availableModels: [{ modelId: 'a' }, { modelId: 'b' }], currentModelId: 'b' }
    })
    expect(models.map((m) => [m.id, m.isDefault])).toEqual([
      ['a', false],
      ['b', true]
    ])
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
  it('recognises how Antigravity and Gemini name ShellCraft tools', () => {
    expect(choosePermission({ toolCall: { title: 'MCP Tool list_terminals' }, options })).toBe(
      'yes'
    )
    expect(
      choosePermission({ toolCall: { title: 'run_command (shellcraft MCP Server)' }, options })
    ).toBe('yes')
    expect(
      choosePermission({
        toolCall: { title: 'MCP Tool read_terminal' },
        options: [{ optionId: 'always', kind: 'allow_always' }]
      })
    ).toBe('always')
  })
  it("refuses the agent's own tools", () => {
    expect(choosePermission({ toolCall: { title: 'Shell: rm -rf /' }, options })).toBe('no')
    expect(choosePermission({ toolCall: { title: 'Edit file' }, options: [] })).toBeNull()
  })
})

describe('ACP agent', () => {
  const calls: string[] = []
  const server = new McpHttpServer<{ label: string }>({
    tools: () => TERMINAL_TOOLS,
    authorize: (token) => (token === 'acp-token' ? { label: 'acp' } : null),
    call: async (_caller, name) => {
      calls.push(name)
      return { text: 'pty_1 pwsh', isError: false }
    }
  })
  beforeEach(() => server.listen())
  afterEach(() => server.close())

  it.runIf(process.platform !== 'win32')(
    'allows the MCP tool call and applies model and thinking level',
    async () => {
      const fake = fileURLToPath(new URL('../fixtures/fake-acp.mjs', import.meta.url))
      const agent = new AcpAgent('Antigravity', [])
      const events: AiChatEvent[] = []
      try {
        await agent.turn({
          ...turnContext(),
          executable: fake,
          model: 'helium',
          effort: 'high',
          env: { ...process.env },
          mcp: { url: server.url ?? '', token: 'acp-token' },
          emit: (e) => events.push(e)
        })
      } finally {
        agent.close()
      }
      expect(calls).toEqual(['list_terminals'])
      expect(events.filter((e) => e.type === 'activity')).toEqual([])
      expect(events).toContainEqual({ type: 'text', text: 'helium/high: pty_1 pwsh' })
    }
  )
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
      effort: '',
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
        effort: '',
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

  it('lists models from /models', async () => {
    let seen = ''
    const fakeFetch = (async (url: string, init: RequestInit) => {
      seen = `${url} ${(init.headers as Record<string, string>)['Authorization'] ?? ''}`
      return new Response(JSON.stringify({ data: [{ id: 'qwen3' }, { id: 'llama3' }] }))
    }) as unknown as typeof fetch
    const models = await openAiModels('http://x/v1/', 'k', fakeFetch)
    expect(seen).toBe('http://x/v1/models Bearer k')
    expect(models.map((m) => m.id)).toEqual(['llama3', 'qwen3'])
  })

  it('sends the thinking level as reasoning_effort', async () => {
    let body: Record<string, unknown> = {}
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
      return sse([{ choices: [{ delta: { content: 'ok' } }] }])
    }) as unknown as typeof fetch
    const agent = new OpenAiAgent({ baseUrl: 'http://x/v1', apiKey: null, fetch: fakeFetch })
    await agent.turn({ ...turnContext(), model: 'm', effort: 'high' })
    expect(body['reasoning_effort']).toBe('high')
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
