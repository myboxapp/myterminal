#!/usr/bin/env node
/* global process, fetch */
// A stand-in for an ACP agent (Antigravity, Gemini CLI) in unit tests. A prompt
// asks permission for "MCP Tool list_terminals" the way Antigravity does, then
// calls the tool on the MCP server it was given, like a real agent would.
import { createInterface } from 'node:readline'

const send = (message) =>
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const waiting = new Map()
let nextId = 1000
const call = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++
    waiting.set(id, resolve)
    send({ id, method, params })
  })
let mcp = null

const configOptions = (model, thinking) => [
  {
    id: 'model',
    category: 'model',
    type: 'select',
    currentValue: model,
    options: [
      { value: 'hydrogen', name: 'Hydrogen' },
      { value: 'helium', name: 'Helium' }
    ]
  },
  {
    id: 'thinking',
    category: 'thought_level',
    type: 'select',
    currentValue: thinking,
    options: [{ value: 'low' }, { value: 'high' }]
  }
]
let state = { model: 'hydrogen', thinking: 'low' }

async function prompt(id, params) {
  const sessionId = params.sessionId
  const update = (u) => send({ method: 'session/update', params: { sessionId, update: u } })
  update({
    sessionUpdate: 'tool_call',
    toolCallId: 'tc1',
    title: 'MCP Tool list_terminals',
    status: 'pending'
  })
  const permission = await call('session/request_permission', {
    sessionId,
    toolCall: { toolCallId: 'tc1', title: 'MCP Tool list_terminals' },
    options: [
      { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
      { optionId: 'reject', kind: 'reject_once', name: 'Reject' }
    ]
  })
  if (permission.outcome.optionId !== 'allow') {
    update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc1',
      status: 'failed',
      content: [{ type: 'content', content: { type: 'text', text: 'Permission denied' } }]
    })
    return send({ id, result: { stopReason: 'end_turn' } })
  }
  const headers = Object.fromEntries(mcp.headers.map((h) => [h.name, h.value]))
  const response = await fetch(mcp.url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'list_terminals', arguments: {} }
    })
  })
  const result = (await response.json()).result
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed' })
  update({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: `${state.model}/${state.thinking}: ${result.content[0].text}` }
  })
  send({ id, result: { stopReason: 'end_turn' } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.method === undefined) {
    waiting.get(message.id)?.(message.result)
    waiting.delete(message.id)
    return
  }
  const { id, method, params } = message
  switch (method) {
    case 'initialize':
      return send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: false, mcpCapabilities: { http: true } }
        }
      })
    case 'session/new':
      mcp = params.mcpServers[0] ?? null
      return send({
        id,
        result: { sessionId: 's1', configOptions: configOptions(state.model, state.thinking) }
      })
    case 'session/set_config_option':
      if (params.configId === 'model') state.model = params.value
      else state.thinking = params.value
      return send({ id, result: { configOptions: configOptions(state.model, state.thinking) } })
    case 'session/prompt':
      return void prompt(id, params)
    case 'session/cancel':
      return
    default:
      return send({ id, error: { code: -32601, message: `unknown ${method}` } })
  }
})
