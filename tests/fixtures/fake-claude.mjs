/* global process, fetch */
// A stand-in for the Claude Code CLI in end-to-end tests. It speaks just enough
// of `claude -p --output-format stream-json`, and uses ShellCraft's MCP server
// the way the real CLI would: list terminals, then run a command in the first one.
import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const config = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8'))
const { url, headers } = config.mcpServers.shellcraft
const prompt = readFileSync(0, 'utf8')
const resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null
const out = (event) => process.stdout.write(JSON.stringify(event) + '\n')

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
const text = run.isError
  ? `Not run: ${run.content[0].text}`
  : `Ran it${resume ? ' again' : ''}: ${run.content[0].text.includes(`${word}-from-ai`) ? 'saw the output' : 'no output'}`

out({ type: 'stream_event', event: { type: 'message_start' } })
out({ type: 'stream_event', event: { delta: { type: 'text_delta', text } } })
out({ type: 'assistant', message: { content: [{ type: 'text', text }] } })
out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session })
