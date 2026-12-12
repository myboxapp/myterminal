import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { BrowserWindow, webContents, type WebContents } from 'electron'
import {
  AGENT_KINDS,
  CLI_AGENTS,
  TERMINAL_TOOLS,
  TERMINAL_TOOL_NAMES,
  type AiChatEvent,
  type AiConnection,
  type AiInspect,
  type AiStatus,
  type DetectedCli,
  type TerminalToolName
} from '@shared/ai'
import { UserFacingError } from '../errors'
import { emit, handle } from '../ipc'
import { libraryRepository } from '../library/service'
import { isTrustedSender } from '../security'
import { vault } from '../vault/service'
import { AcpAgent } from './agents/acp'
import { ClaudeCodeAgent } from './agents/claude-code'
import { CodexAgent } from './agents/codex'
import { OpenAiAgent } from './agents/openai'
import type { Agent } from './agents/types'
import { cliEnv, resolveExecutable } from './detect'
import { acpArgs, inspectConnection } from './inspect'
import { McpHttpServer, safeEqual, type McpCaller, type McpToolResult } from './mcp-server'
import { AiSettingsStore, defaultSettings } from './settings'

/** Port external MCP clients are told to use (falls back to any free port if taken). */
export const EXTERNAL_MCP_PORT = 47_821
/** How long a tool call may wait for the renderer (approval included). */
const TOOL_TIMEOUT_MS = 15 * 60_000

interface Caller extends McpCaller {
  chatId: string | null
  contentsId: number | null
}

interface Chat {
  id: string
  contents: WebContents
  token: string
  agent: Agent | null
  agentKey: string
  controller: AbortController | null
}

interface PendingTool {
  contentsId: number
  chatId: string | null
  resolve: (result: McpToolResult) => void
  timer: ReturnType<typeof setTimeout>
}

const store = new AiSettingsStore(() => libraryRepository(), {
  canSaveSecrets: () => vault().canSaveSecrets(),
  seal: (text) => vault().seal(text),
  unseal: (sealed) => vault().unseal(sealed)
})

const chats = new Map<string, Chat>()
const pendingTools = new Map<string, PendingTool>()
let detected: DetectedCli[] | null = null
let externalToken: { token: string; persistent: boolean } | null = null

const internalServer = new McpHttpServer<Caller>({
  tools: () => TERMINAL_TOOLS,
  authorize: (token) => {
    for (const chat of chats.values()) {
      if (safeEqual(chat.token, token)) {
        return { label: 'AI', chatId: chat.id, contentsId: chat.contents.id }
      }
    }
    return null
  },
  call: (caller, name, args) => callTool(caller, name, args)
})

const externalServer = new McpHttpServer<Caller>({
  tools: () => TERMINAL_TOOLS,
  authorize: (token) =>
    externalToken && safeEqual(externalToken.token, token)
      ? { label: 'External AI client', chatId: null, contentsId: null }
      : null,
  call: (caller, name, args) => callTool(caller, name, args)
})

// ---- tools -----------------------------------------------------------------------

function targetContents(caller: Caller): WebContents | null {
  if (caller.contentsId !== null) {
    const contents = webContents.fromId(caller.contentsId)
    return contents && !contents.isDestroyed() ? contents : null
  }
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  return win && !win.isDestroyed() ? win.webContents : null
}

/** Asks the window to run a terminal tool (it asks the user first when needed). */
function callTool(
  caller: Caller,
  name: string,
  args: Record<string, unknown>
): Promise<McpToolResult> {
  if (!(TERMINAL_TOOL_NAMES as readonly string[]).includes(name)) {
    return Promise.resolve({ text: `Unknown tool ${name}`, isError: true })
  }
  const contents = targetContents(caller)
  if (!contents) return Promise.resolve({ text: 'No ShellCraft window is open.', isError: true })
  const chat = caller.chatId ? chats.get(caller.chatId) : null
  if (caller.chatId && (!chat || !chat.controller || chat.controller.signal.aborted)) {
    return Promise.resolve({ text: 'The user stopped this request.', isError: true })
  }
  const requestId = randomBytes(12).toString('base64url')
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingTools.delete(requestId)
      resolve({ text: 'Timed out waiting for ShellCraft.', isError: true })
    }, TOOL_TIMEOUT_MS)
    pendingTools.set(requestId, { contentsId: contents.id, chatId: caller.chatId, resolve, timer })
    emit(contents, 'ai:toolRequest', {
      requestId,
      chatId: caller.chatId,
      client: caller.chatId ? caller.label : 'External AI client',
      tool: name as TerminalToolName,
      args: JSON.parse(JSON.stringify(args)) as Record<string, unknown>
    })
  })
}

function settlePending(filter: (p: PendingTool) => boolean, text: string): void {
  for (const [id, pending] of pendingTools) {
    if (!filter(pending)) continue
    clearTimeout(pending.timer)
    pendingTools.delete(id)
    pending.resolve({ text, isError: true })
  }
}

// ---- status ----------------------------------------------------------------------

async function detect(force = false): Promise<DetectedCli[]> {
  if (detected && !force) return detected
  const list: DetectedCli[] = []
  for (const kind of AGENT_KINDS) {
    if (kind === 'openai') continue
    list.push({ kind, path: await resolveExecutable('', CLI_AGENTS[kind].command) })
  }
  detected = list
  return list
}

function loadSettings(): ReturnType<AiSettingsStore['load']> {
  try {
    return store.load()
  } catch {
    // Library locked: nothing to show until it is unlocked.
    return defaultSettings()
  }
}

async function syncExternal(enabled: boolean): Promise<void> {
  if (!enabled) {
    await externalServer.close()
    externalToken = null
    settlePending((p) => p.chatId === null, 'External access was turned off.')
    return
  }
  externalToken ??= await store.mcpToken()
  await externalServer.listen(EXTERNAL_MCP_PORT)
}

async function status(force = false): Promise<AiStatus> {
  const settings = loadSettings()
  const external =
    settings.externalMcp && externalToken && externalServer.url
      ? {
          url: externalServer.url,
          token: externalToken.token,
          persistent: externalToken.persistent
        }
      : null
  return {
    settings,
    detected: await detect(force),
    canSaveSecrets: vault().canSaveSecrets(),
    external
  }
}

async function broadcast(): Promise<AiStatus> {
  const next = await status()
  for (const win of BrowserWindow.getAllWindows()) emit(win.webContents, 'ai:changed', next)
  return next
}

// ---- inspect ---------------------------------------------------------------------

const INSPECT_TTL_MS = 5 * 60_000
const inspections = new Map<string, { key: string; result: Promise<AiInspect> }>()

async function inspect(connectionId: string, refresh: boolean): Promise<AiInspect> {
  const connection = store.connection(connectionId)
  if (!connection) throw new UserFacingError('That AI connection no longer exists.')
  const key = JSON.stringify([
    connection.kind,
    connection.executable,
    connection.baseUrl,
    connection.hasApiKey
  ])
  const cached = inspections.get(connectionId)
  if (cached && cached.key === key && !refresh) {
    const result = await cached.result.catch(() => null)
    if (result && Date.now() - result.checkedAt < INSPECT_TTL_MS) return result
  }
  const result = (async () => {
    const executable =
      connection.kind === 'openai'
        ? null
        : await resolveExecutable(connection.executable, CLI_AGENTS[connection.kind].command)
    const apiKey =
      connection.kind === 'openai' && connection.hasApiKey
        ? await store.apiKey(connection.id).catch(() => null)
        : null
    return inspectConnection({ connection, executable, apiKey, env: await cliEnv() })
  })()
  inspections.set(connectionId, { key, result })
  return result
}

// ---- chats -----------------------------------------------------------------------

async function agentFor(
  connection: AiConnection,
  apiKey: string | null,
  executable: string
): Promise<Agent> {
  switch (connection.kind) {
    case 'claude-code':
      return new ClaudeCodeAgent()
    case 'codex':
      return new CodexAgent()
    case 'antigravity':
      return new AcpAgent('Antigravity', await acpArgs('antigravity', executable, await cliEnv()))
    case 'gemini':
      return new AcpAgent('Gemini CLI', await acpArgs('gemini', executable, await cliEnv()))
    case 'openai':
      return new OpenAiAgent({ baseUrl: connection.baseUrl, apiKey })
  }
}

function endChat(chatId: string): boolean {
  const chat = chats.get(chatId)
  if (!chat) return false
  chat.controller?.abort()
  chat.agent?.close()
  chats.delete(chatId)
  settlePending((p) => p.chatId === chatId, 'The chat was closed.')
  return true
}

async function send(
  contents: WebContents,
  request: {
    chatId: string
    connectionId: string
    text: string
    resume: string | null
    model?: string
    effort?: string
  }
): Promise<void> {
  const connection = store.connection(request.connectionId)
  if (!connection) throw new UserFacingError('That AI connection no longer exists.')

  let chat = chats.get(request.chatId)
  if (chat && chat.contents.id !== contents.id) throw new UserFacingError('Unknown chat.')
  if (chat?.controller) throw new UserFacingError('Still answering the last message.')

  let executable = ''
  if (connection.kind !== 'openai') {
    const info = CLI_AGENTS[connection.kind]
    const found = await resolveExecutable(connection.executable, info.command)
    if (!found) {
      throw new UserFacingError(
        `${info.label} was not found. Install it (${info.install}), sign in with "${info.login}", or set its path in AI settings.`
      )
    }
    executable = found
  }
  const apiKey =
    connection.kind === 'openai' && connection.hasApiKey ? await store.apiKey(connection.id) : null
  if (connection.kind === 'openai' && connection.hasApiKey && !apiKey) {
    throw new UserFacingError(
      'The API key could not be read. Unlock the library or enter it again.'
    )
  }

  if (!chat) {
    chat = {
      id: request.chatId,
      contents,
      token: randomBytes(24).toString('base64url'),
      agent: null,
      agentKey: '',
      controller: null
    }
    chats.set(chat.id, chat)
    const chatId = chat.id
    contents.once('destroyed', () => endChat(chatId))
  }
  // Switching connection mid-chat starts a fresh agent conversation.
  const key = JSON.stringify([connection.id, connection.kind, executable, connection.baseUrl])
  let resume = request.resume
  if (!chat.agent || chat.agentKey !== key) {
    chat.agent?.close()
    if (chat.agent) resume = null
    chat.agent = await agentFor(connection, apiKey, executable)
    chat.agentKey = key
  }

  await internalServer.listen()
  const controller = new AbortController()
  chat.controller = controller
  const current = chat
  const emitEvent = (event: AiChatEvent): void => {
    if (current.controller === controller) emit(contents, 'ai:event', { chatId: current.id, event })
  }
  const agent = chat.agent
  const caller: Caller = { label: connection.name, chatId: chat.id, contentsId: contents.id }

  void (async () => {
    let error: string | undefined
    try {
      await agent.turn({
        executable,
        model: request.model || connection.model,
        effort: request.model || request.effort ? (request.effort ?? '') : connection.effort,
        cwd: homedir(),
        text: request.text,
        resume,
        mcp: { url: internalServer.url ?? '', token: current.token },
        env: await cliEnv(),
        signal: controller.signal,
        emit: emitEvent,
        callTool: (name, args) => callTool(caller, name, args)
      })
    } catch (e) {
      if (!controller.signal.aborted) {
        error = e instanceof Error ? e.message : String(e)
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
          error = `Could not start ${connection.name}: ${executable} was not found.`
        }
      }
    }
    emitEvent({ type: 'done', ...(error ? { error } : {}) })
    if (current.controller === controller) current.controller = null
  })()
}

function stop(chatId: string): boolean {
  const chat = chats.get(chatId)
  if (!chat?.controller) return false
  chat.controller.abort()
  emit(chat.contents, 'ai:event', { chatId, event: { type: 'done' } })
  chat.controller = null
  settlePending((p) => p.chatId === chatId, 'The user stopped this request.')
  return true
}

// ---- IPC ---------------------------------------------------------------------------

export function registerAiHandlers(): void {
  handle('ai:status', () => status(), isTrustedSender)
  handle('ai:detect', () => status(true), isTrustedSender)
  handle(
    'ai:saveConnection',
    async (input) => {
      await store.saveConnection(input)
      return broadcast()
    },
    isTrustedSender
  )
  handle(
    'ai:deleteConnection',
    ({ id }) => {
      store.deleteConnection(id)
      return broadcast()
    },
    isTrustedSender
  )
  handle(
    'ai:updateSettings',
    async (patch) => {
      const settings = store.update(patch)
      if (patch.externalMcp !== undefined) await syncExternal(settings.externalMcp)
      return broadcast()
    },
    isTrustedSender
  )
  handle(
    'ai:send',
    async (request, event) => {
      await send(event.sender, request)
      return { started: true }
    },
    isTrustedSender
  )
  handle(
    'ai:inspect',
    ({ connectionId, refresh }) => inspect(connectionId, refresh ?? false),
    isTrustedSender
  )
  handle('ai:stop', ({ chatId }) => ({ stopped: stop(chatId) }), isTrustedSender)
  handle('ai:endChat', ({ chatId }) => ({ ended: endChat(chatId) }), isTrustedSender)
  handle(
    'ai:toolResult',
    ({ requestId, text, isError }, event) => {
      const pending = pendingTools.get(requestId)
      if (!pending || pending.contentsId !== event.sender.id) return { accepted: false }
      clearTimeout(pending.timer)
      pendingTools.delete(requestId)
      pending.resolve({ text, isError })
      return { accepted: true }
    },
    isTrustedSender
  )
}

/** Starts the external MCP endpoint if the user turned it on (after the library opens). */
export async function startAi(): Promise<void> {
  const sync = async (): Promise<void> => {
    try {
      // Locked library: settings unreadable, so this turns the endpoint off until unlock.
      await syncExternal(loadSettings().externalMcp)
    } catch (error) {
      console.error('[ai] could not start the external MCP endpoint', error)
    }
  }
  await sync()
  vault().onChange(() => void sync().then(broadcast))
}

export function stopAi(): void {
  for (const id of [...chats.keys()]) endChat(id)
  void internalServer.close()
  void externalServer.close()
}
