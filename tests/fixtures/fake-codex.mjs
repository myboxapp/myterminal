#!/usr/bin/env node
/* global process */
// A stand-in for `codex app-server` in unit tests: JSON-RPC over stdio. A turn
// calls ShellCraft's list_terminals dynamic tool and answers with its result.
import { createInterface } from 'node:readline'

const signedIn = process.env.FAKE_CODEX_SIGNED_IN !== '0'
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

const models = [
  {
    id: 'gpt-x',
    model: 'gpt-x',
    displayName: 'GPT X',
    isDefault: true,
    hidden: false,
    defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: [
      { reasoningEffort: 'low' },
      { reasoningEffort: 'medium' },
      { reasoningEffort: 'high' }
    ]
  },
  { id: 'old', model: 'old', displayName: 'Old', hidden: true, supportedReasoningEfforts: [] }
]

async function turn(id, params) {
  const threadId = params.threadId
  const turnId = 'turn_1'
  send({ id, result: { turn: { id: turnId, status: 'inProgress' } } })
  const result = await call('item/tool/call', {
    threadId,
    turnId,
    callId: 'c1',
    tool: 'list_terminals',
    arguments: {}
  })
  const text = `effort=${params.effort ?? ''} model=${params.model ?? ''} tool=${result.contentItems[0].text}`
  send({
    method: 'item/agentMessage/delta',
    params: { threadId, turnId, itemId: 'm1', delta: text }
  })
  send({
    method: 'turn/completed',
    params: { threadId, turn: { id: turnId, status: 'completed' } }
  })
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
      return send({ id, result: { userAgent: 'fake' } })
    case 'initialized':
      return
    case 'account/read':
      return send({
        id,
        result: signedIn
          ? {
              account: { type: 'chatgpt', email: 'dev@example.com', planType: 'plus' },
              requiresOpenaiAuth: true
            }
          : { account: null, requiresOpenaiAuth: true }
      })
    case 'model/list':
      return send({ id, result: { data: models, nextCursor: null } })
    case 'thread/start':
      return send({ id, result: { thread: { id: 'thread_1' } } })
    case 'thread/resume':
      return send({ id, error: { code: -32600, message: 'no rollout found' } })
    case 'turn/start':
      return void turn(id, params)
    default:
      return send({ id, error: { code: -32601, message: `unknown ${method}` } })
  }
})
