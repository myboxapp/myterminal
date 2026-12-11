import { defineStore } from 'pinia'
import { computed, markRaw, ref, watch } from 'vue'
import {
  AGENT_LABELS,
  toolArgSchemas,
  WRITE_TOOLS,
  type AiChatEvent,
  type AiConnection,
  type AiConnectionInput,
  type AiStatus,
  type ApprovalMode,
  type TerminalToolName,
  type ToolRequest
} from '@shared/ai'
import { newId } from '../lib/ids'
import { describeTerminal, TerminalTools, type ToolOutcome } from '../ai/terminal-tools'
import { useWorkspaceStore } from './workspaces'
import { useRemoteStore } from './remote'

export type ToolStatus = 'approval' | 'running' | 'done' | 'failed' | 'denied'

export type ChatEntry =
  | { id: string; kind: 'user'; text: string }
  | { id: string; kind: 'assistant'; text: string }
  | { id: string; kind: 'error'; text: string }
  | {
      id: string
      kind: 'activity'
      title: string
      status: 'running' | 'done' | 'failed'
    }
  | {
      id: string
      kind: 'tool'
      requestId: string
      tool: TerminalToolName
      client: string
      external: boolean
      terminal: string | null
      /** What it will do, for the approval card ("ls -la", "Ctrl+C"...). */
      detail: string
      status: ToolStatus
      output: string
    }

const PANEL_KEY = 'shellcraft.aiPanel'
const CONNECTION_KEY = 'shellcraft.aiConnection'

const ACTION_LABELS: Record<TerminalToolName, string> = {
  list_terminals: 'Listed terminals',
  read_terminal: 'Read terminal',
  run_command: 'Run command',
  send_input: 'Send input',
  open_terminal: 'Open terminal'
}

export const useAiStore = defineStore('ai', () => {
  const workspaces = useWorkspaceStore()
  const remote = useRemoteStore()
  const tools = markRaw(new TerminalTools(workspaces))

  const status = ref<AiStatus | null>(null)
  const panelOpen = ref(localStorage.getItem(PANEL_KEY) === '1')
  const settingsOpen = ref(false)
  const connectionId = ref<string | null>(localStorage.getItem(CONNECTION_KEY))
  const chatId = ref(newId('chat'))
  const entries = ref<ChatEntry[]>([])
  const busy = ref(false)
  /** The agent's own conversation id, to continue it. */
  const resume = ref<string | null>(null)
  /** "Allow all for this chat" was chosen. */
  const allowAll = ref(false)
  const allowExternal = ref(false)
  const notice = ref<string | null>(null)
  const draft = ref('')

  const approvals = new Map<string, (allowed: boolean) => void>()
  const aborts = new Map<string, AbortController>()
  let started = false

  const connections = computed<AiConnection[]>(() => status.value?.settings.connections ?? [])
  const approval = computed<ApprovalMode>(() => status.value?.settings.approval ?? 'ask')
  const connection = computed<AiConnection | null>(
    () =>
      connections.value.find((c) => c.id === connectionId.value) ??
      connections.value.find((c) => c.id === status.value?.settings.defaultConnectionId) ??
      firstInstalled() ??
      connections.value[0] ??
      null
  )
  const pendingApprovals = computed(
    () => entries.value.filter((e) => e.kind === 'tool' && e.status === 'approval').length
  )

  function firstInstalled(): AiConnection | undefined {
    const found = new Set((status.value?.detected ?? []).filter((d) => d.path).map((d) => d.kind))
    return connections.value.find((c) => found.has(c.kind) && !c.executable)
  }

  function isInstalled(c: AiConnection): boolean | null {
    if (c.kind === 'openai' || c.executable) return null
    return !!status.value?.detected.find((d) => d.kind === c.kind)?.path
  }

  watch(panelOpen, (open) => {
    localStorage.setItem(PANEL_KEY, open ? '1' : '0')
    if (open && remote.panelOpen) remote.panelOpen = false
  })
  watch(
    () => remote.panelOpen,
    (open) => {
      if (open) panelOpen.value = false
    }
  )
  watch(connectionId, (id) => {
    if (id) localStorage.setItem(CONNECTION_KEY, id)
  })

  // ---- setup -----------------------------------------------------------------------

  async function init(): Promise<void> {
    if (!started) {
      started = true
      window.api.ai.onChanged((next) => {
        status.value = next
      })
      window.api.ai.onEvent(({ chatId: id, event }) => {
        if (id === chatId.value) onEvent(event)
      })
      window.api.ai.onToolRequest((request) => void onToolRequest(request))
    }
    await refresh()
  }

  async function refresh(): Promise<void> {
    const result = await window.api.ai.status()
    if (result.ok) status.value = result.data
  }

  async function detect(): Promise<void> {
    const result = await window.api.ai.detect()
    if (result.ok) status.value = result.data
  }

  function togglePanel(): void {
    panelOpen.value = !panelOpen.value
  }

  // ---- settings --------------------------------------------------------------------

  async function apply(
    result: Awaited<ReturnType<typeof window.api.ai.status>>
  ): Promise<string | null> {
    if (result.ok) {
      status.value = result.data
      return null
    }
    return result.error.message
  }

  async function saveConnection(input: AiConnectionInput): Promise<string | null> {
    return apply(
      await window.api.ai.saveConnection(JSON.parse(JSON.stringify(input)) as AiConnectionInput)
    )
  }

  async function deleteConnection(id: string): Promise<string | null> {
    return apply(await window.api.ai.deleteConnection(id))
  }

  async function updateSettings(patch: {
    approval?: ApprovalMode
    externalMcp?: boolean
    defaultConnectionId?: string | null
  }): Promise<string | null> {
    return apply(await window.api.ai.updateSettings(patch))
  }

  // ---- chat --------------------------------------------------------------------------

  function lastEntry(): ChatEntry | undefined {
    return entries.value[entries.value.length - 1]
  }

  function onEvent(event: AiChatEvent): void {
    switch (event.type) {
      case 'session':
        resume.value = event.sessionId
        return
      case 'text': {
        const last = lastEntry()
        if (last?.kind === 'assistant') last.text += event.text
        else
          entries.value.push({
            id: newId('m'),
            kind: 'assistant',
            text: event.text.replace(/^\n+/, '')
          })
        return
      }
      case 'activity': {
        const existing = entries.value.find(
          (e): e is Extract<ChatEntry, { kind: 'activity' }> =>
            e.kind === 'activity' && e.id === `act-${event.id}`
        )
        if (existing) {
          existing.status = event.status
          if (event.title) existing.title = event.title
        } else if (event.title) {
          entries.value.push({
            id: `act-${event.id}`,
            kind: 'activity',
            title: event.title,
            status: event.status
          })
        }
        return
      }
      case 'done':
        busy.value = false
        for (const entry of entries.value) {
          if (entry.kind === 'activity' && entry.status === 'running') entry.status = 'done'
        }
        if (event.error) entries.value.push({ id: newId('m'), kind: 'error', text: event.error })
        return
    }
  }

  async function send(): Promise<void> {
    const text = draft.value.trim()
    const target = connection.value
    if (!text || busy.value || !target) return
    entries.value.push({ id: newId('m'), kind: 'user', text })
    draft.value = ''
    busy.value = true
    const result = await window.api.ai.send({
      chatId: chatId.value,
      connectionId: target.id,
      text,
      resume: resume.value
    })
    if (!result.ok) {
      busy.value = false
      entries.value.push({ id: newId('m'), kind: 'error', text: result.error.message })
    }
  }

  async function stop(): Promise<void> {
    for (const [requestId, decide] of approvals) {
      const entry = toolEntry(requestId)
      if (entry && !entry.external) decide(false)
    }
    for (const [requestId, controller] of aborts) {
      if (!toolEntry(requestId)?.external) controller.abort()
    }
    await window.api.ai.stop(chatId.value)
    busy.value = false
  }

  async function newChat(): Promise<void> {
    if (busy.value) await stop()
    void window.api.ai.endChat(chatId.value)
    chatId.value = newId('chat')
    entries.value = entries.value.filter((e) => e.kind === 'tool' && e.status === 'approval')
    resume.value = null
    allowAll.value = false
  }

  function selectConnection(id: string): void {
    if (id === connection.value?.id) return
    connectionId.value = id
    // Another model can't continue this conversation.
    if (entries.value.length) void newChat()
  }

  // ---- tools -------------------------------------------------------------------------

  function toolEntry(requestId: string): Extract<ChatEntry, { kind: 'tool' }> | undefined {
    return entries.value.find(
      (e): e is Extract<ChatEntry, { kind: 'tool' }> =>
        e.kind === 'tool' && e.requestId === requestId
    )
  }

  function describe(tool: TerminalToolName, args: Record<string, unknown>): string {
    switch (tool) {
      case 'run_command':
        return String(args['command'] ?? '')
      case 'send_input': {
        const keys = Array.isArray(args['keys']) ? (args['keys'] as string[]) : []
        return [args['text'] ? JSON.stringify(args['text']) : '', ...keys]
          .filter(Boolean)
          .join(' + ')
      }
      case 'open_terminal':
        return String(args['profile'] ?? 'default shell')
      case 'read_terminal':
        return `last ${String(args['lines'] ?? 80)} lines`
      default:
        return ''
    }
  }

  /** Answers the approval card of a tool request. */
  function decide(requestId: string, allowed: boolean, always = false): void {
    const entry = toolEntry(requestId)
    if (always && entry) {
      if (entry.external) allowExternal.value = true
      else allowAll.value = true
    }
    approvals.get(requestId)?.(allowed)
  }

  async function onToolRequest(request: ToolRequest): Promise<void> {
    const external = request.chatId === null
    const ownChat = request.chatId === chatId.value
    const reply = (outcome: ToolOutcome): void =>
      void window.api.ai.toolResult({ requestId: request.requestId, ...outcome })
    if (!external && !ownChat) {
      reply({ text: 'This chat was closed.', isError: true })
      return
    }
    const schema = toolArgSchemas[request.tool]
    const parsed = schema.safeParse(request.args)
    if (!parsed.success) {
      reply({
        text: `Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
        isError: true
      })
      return
    }
    const args = parsed.data as Record<string, unknown>
    const terminalId = typeof args['terminal_id'] === 'string' ? args['terminal_id'] : null
    const entry: Extract<ChatEntry, { kind: 'tool' }> = {
      id: newId('t'),
      kind: 'tool',
      requestId: request.requestId,
      tool: request.tool,
      client: request.client,
      external,
      terminal: terminalId ? describeTerminal(workspaces, terminalId) : null,
      detail: describe(request.tool, args),
      status: 'running',
      output: ''
    }
    const writes = WRITE_TOOLS.has(request.tool)
    entries.value.push(entry)
    const live = (): Extract<ChatEntry, { kind: 'tool' }> => toolEntry(request.requestId) ?? entry

    if (writes && approval.value === 'readOnly') {
      live().status = 'denied'
      reply({
        text: 'Refused: ShellCraft AI is in read-only mode. Tell the user what to run instead.',
        isError: true
      })
      return
    }
    const preApproved = external ? allowExternal.value : allowAll.value
    if (writes && approval.value === 'ask' && !preApproved) {
      live().status = 'approval'
      if (!panelOpen.value) panelOpen.value = true
      const allowed = await new Promise<boolean>((resolve) =>
        approvals.set(request.requestId, resolve)
      )
      approvals.delete(request.requestId)
      if (!allowed) {
        live().status = 'denied'
        reply({
          text: 'The user denied this action. Do not retry it; ask what they want instead.',
          isError: true
        })
        return
      }
      live().status = 'running'
    }

    const controller = new AbortController()
    aborts.set(request.requestId, controller)
    let outcome: ToolOutcome
    try {
      outcome = await run(request.tool, args, controller.signal)
    } catch (error) {
      outcome = { text: error instanceof Error ? error.message : String(error), isError: true }
    } finally {
      aborts.delete(request.requestId)
    }
    live().status = outcome.isError ? 'failed' : 'done'
    live().output = outcome.text.slice(-4_000)
    reply(outcome)
  }

  function run(
    tool: TerminalToolName,
    args: Record<string, unknown>,
    signal: AbortSignal
  ): ToolOutcome | Promise<ToolOutcome> {
    switch (tool) {
      case 'list_terminals':
        return tools.list()
      case 'read_terminal':
        return tools.read(args as Parameters<TerminalTools['read']>[0])
      case 'run_command':
        return tools.run(args as Parameters<TerminalTools['run']>[0], signal)
      case 'send_input':
        return tools.send(args as Parameters<TerminalTools['send']>[0], signal)
      case 'open_terminal':
        return tools.open(args as Parameters<TerminalTools['open']>[0])
    }
  }

  /** Puts a code block from an answer into the active terminal (without running it). */
  function insertIntoTerminal(code: string): void {
    const tab = workspaces.activeTab
    if (!tab || !workspaces.sendToSession(tab.sessionId, code.trimEnd(), false)) {
      notice.value = 'Open a terminal first.'
      setTimeout(() => (notice.value = null), 3_000)
    }
  }

  return {
    status,
    panelOpen,
    settingsOpen,
    connections,
    connection,
    approval,
    entries,
    busy,
    draft,
    notice,
    allowAll,
    pendingApprovals,
    actionLabels: ACTION_LABELS,
    agentLabels: AGENT_LABELS,
    init,
    refresh,
    detect,
    togglePanel,
    saveConnection,
    deleteConnection,
    updateSettings,
    send,
    stop,
    newChat,
    selectConnection,
    decide,
    insertIntoTerminal,
    isInstalled
  }
})
