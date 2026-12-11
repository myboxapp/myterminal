/* global process, fetch */
// A stand-in for the Claude Code CLI in end-to-end tests. It speaks just enough
// of `claude -p --output-format stream-json`, and uses ShellCraft's MCP server
// the way the real CLI would: list terminals, then run a command in the first one.
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const out = (event) => process.stdout.write(JSON.stringify(event) + '\n')

if (args[0] === '--version') {
  process.stdout.write('9.9.9 (Claude Code)\n')
  process.exit(0)
}
if (args[0] === '--help') {
  process.stdout.write(
    [
      'Options:',
      '  --effort <level>        Effort level (low, medium, high)',
      '  --include-partial-messages  Partial chunks',
      "  --model <model>         Use an alias for the latest model (e.g. 'opus' or 'sonnet')",
      '  --strict-mcp-config     Only these servers',
      '  --tools <tools...>      Built-in tools',
      '  --append-system-prompt-file <file>  Prompt file',
      ''
    ].join('\n')
  )
  process.exit(0)
}
if (args[0] === 'auth') {
  out({ loggedIn: true, email: 'fake@example.com', authMethod: 'claude.ai' })
  process.exit(0)
}
const config = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8'))
const { url, headers } = config.mcpServers.shellcraft
const prompt = readFileSync(0, 'utf8')
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null

let id = 0
async function rpc(method, params) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
  })
  return response.json()
}
const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result

const session = resume ?? 'fake-session-1'
out({ type: 'system', subtype: 'init', session_id: session })
await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} })

const list = JSON.parse((await call('list_terminals', {})).content[0].text)
const terminal = list.terminals.find((t) => t.active) ?? list.terminals[0]
const word = /say (\w+)/.exec(prompt)?.[1] ?? 'hello'
const run = await call('run_command', { terminal_id: terminal.id, command: `echo ${word}-from-ai` })
const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : 'default')
const chosen = `[model=${option('--model')} effort=${option('--effort')}] `
const text =
  chosen +
  (run.isError
    ? `Not run: ${run.content[0].text}`
    : `Ran it${resume ? ' again' : ''}: ${run.content[0].text.includes(`${word}-from-ai`) ? 'saw the output' : 'no output'}`)

out({ type: 'stream_event', event: { type: 'message_start' } })
out({ type: 'stream_event', event: { delta: { type: 'text_delta', text } } })
out({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session })
