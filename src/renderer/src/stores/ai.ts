import { defineStore } from 'pinia'
import { computed, markRaw, ref, watch } from 'vue'
import {
  AGENT_LABELS,
  toolArgSchemas,
  WRITE_TOOLS,
  type AiChatEvent,
  type AiConnection,
  type AiConnectionInput,
  type AiInspect,
  type AiModel,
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
export type WorkflowStatus = 'running' | 'paused' | 'done' | 'stopped' | 'failed'

/** A saved prompt or workflow, with its variables filled in, ready to send. */
export interface PromptRun {
  /** The saved library item, to offer to update its connection. */
  itemId?: string
  title: string
  steps: { text: string; pause: boolean }[]
  connectionId: string | null
  model: string
  effort: string
  newChat: boolean
}

export type ChatEntry =
  | { id: string; kind: 'user'; text: string }
  | { id: string; kind: 'assistant'; text: string }
  | { id: string; kind: 'error'; text: string }
  | {
      id: string
      kind: 'workflow'
      title: string
      /** Steps sent so far (the next one to send is steps[index]). */
      index: number
      total: number
      status: WorkflowStatus
      /** The step waiting for Continue, shown on the card. */
      next: string
    }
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
  /** A saved prompt whose AI connection no longer exists, waiting for the person to pick one. */
  const missingConnection = ref<{ run: PromptRun } | null>(null)
  const draft = ref('')
  /** Bumped to focus the message box. */
  const focusRequest = ref(0)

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

  // ---- models and sign-in --------------------------------------------------------

  /** What each connection reported: version, sign-in, models, thinking levels. */
  const inspections = ref<Record<string, AiInspect>>({})
  const inspecting = ref<Record<string, boolean>>({})

  async function inspect(id: string, refresh = false): Promise<void> {
    if (inspecting.value[id]) return
    inspecting.value = { ...inspecting.value, [id]: true }
    try {
      const result = await window.api.ai.inspect(id, refresh)
      if (result.ok) {
        inspections.value = { ...inspections.value, [id]: result.data }
      } else {
        const previous = inspections.value[id]
        inspections.value = {
          ...inspections.value,
          [id]: {
            connectionId: id,
            path: previous?.path ?? null,
            version: null,
            signedIn: null,
            account: null,
            models: previous?.models ?? [],
            error: result.error.message,
            loginCommand: previous?.loginCommand ?? null,
            checkedAt: Date.now()
          }
        }
      }
    } finally {
      inspecting.value = { ...inspecting.value, [id]: false }
    }
  }

  const inspection = computed<AiInspect | null>(() =>
    connection.value ? (inspections.value[connection.value.id] ?? null) : null
  )

  /** Models to choose from: the listed ones, plus a typed-in model that isn't listed. */
  const models = computed<AiModel[]>(() => {
    const listed = inspection.value?.models ?? []
    const current = connection.value?.model
    if (current && !listed.some((m) => m.id === current)) {
      return [...listed, { id: current, name: current, isDefault: false, efforts: [] }]
    }
    return listed
  })

  const selectedModel = computed<AiModel | null>(() => {
    const id = connection.value?.model
    return (
      (id ? models.value.find((m) => m.id === id) : models.value.find((m) => m.isDefault)) ?? null
    )
  })

  /** Thinking levels of the chosen model (or of any listed model when none is chosen). */
  const efforts = computed<string[]>(() => {
    const own = selectedModel.value?.efforts ?? []
    if (own.length) return own
    const all = new Set(models.value.flatMap((m) => m.efforts))
    const current = connection.value?.effort
    if (current) all.add(current)
    return [...all]
  })

  async function updateConnection(patch: { model?: string; effort?: string }): Promise<void> {
    const c = connection.value
    if (!c) return
    const next = { ...c, ...patch }
    // A thinking level the new model doesn't have goes back to the default.
    if (patch.model !== undefined && next.effort) {
      const model = models.value.find((m) => m.id === next.model)
      if (model?.efforts.length && !model.efforts.includes(next.effort)) next.effort = ''
    }
    const error = await saveConnection({
      id: c.id,
      name: c.name,
      kind: c.kind,
      executable: c.executable,
      model: next.model,
      effort: next.effort,
      baseUrl: c.baseUrl
    })
    if (error) showNotice(error)
  }

  /** Opens a terminal running the CLI's sign-in command. */
  function signIn(): void {
    const command = inspection.value?.loginCommand
    if (!command) return
    workspaces.newTab(undefined, null, command)
  }

  function showNotice(text: string): void {
    notice.value = text
    setTimeout(() => {
      if (notice.value === text) notice.value = null
    }, 4_000)
  }

  // Check the chosen connection when the panel opens, and again when its setup changes.
  const checked = new Map<string, string>()
  watch(
    () => {
      const c = connection.value
      return [
        panelOpen.value,
        c?.id,
        c ? [c.kind, c.executable, c.baseUrl, c.hasApiKey].join('|') : ''
      ] as const
    },
    ([open, id, key]) => {
      if (!open || !id) return
      if (checked.get(id) === key && inspections.value[id]) return
      const changed = checked.has(id)
      checked.set(id, key)
      void inspect(id, changed)
    },
    { immediate: true }
  )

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
        endTurn(event.error ?? null)
        for (const entry of entries.value) {
          if (entry.kind === 'activity' && entry.status === 'running') entry.status = 'done'
        }
        if (event.error) {
          entries.value.push({ id: newId('m'), kind: 'error', text: event.error })
          // Sign-in or the model list may have changed: check again.
          if (connection.value) void inspect(connection.value.id, true)
        }
        return
    }
  }

  /** Resolves when the running turn ends: with its error, or null. */
  let turnEnded: ((error: string | null) => void) | null = null

  async function send(): Promise<void> {
    const text = draft.value.trim()
    if (!text || busy.value || !connection.value) return
    draft.value = ''
    await sendText(text)
  }

  /**
   * Sends one message and waits for the answer to finish. Returns the error, or
   * null. model/effort override the connection's for this message.
   */
  async function sendText(
    text: string,
    options: { model?: string; effort?: string; connectionId?: string } = {}
  ): Promise<string | null> {
    const target = connection.value
    if (!target) return 'Choose an AI connection first.'
    if (busy.value) return 'Still answering the last message.'
    // A workflow is pinned to the connection it started on: never send its
    // steps (and the terminal text or clipboard filled into them) elsewhere.
    if (options.connectionId && options.connectionId !== target.id) {
      const error = 'The AI connection changed, so nothing more was sent.'
      entries.value.push({ id: newId('m'), kind: 'error', text: error })
      return error
    }
    entries.value.push({ id: newId('m'), kind: 'user', text })
    busy.value = true
    const ended = new Promise<string | null>((resolve) => (turnEnded = resolve))
    const result = await window.api.ai.send({
      chatId: chatId.value,
      connectionId: target.id,
      text,
      resume: resume.value,
      ...(options.model ? { model: options.model } : {}),
      ...(options.effort ? { effort: options.effort } : {})
    })
    if (!result.ok) {
      busy.value = false
      turnEnded = null
      entries.value.push({ id: newId('m'), kind: 'error', text: result.error.message })
      return result.error.message
    }
    return ended
  }

  function endTurn(error: string | null): void {
    const resolve = turnEnded
    turnEnded = null
    resolve?.(error)
  }

  // ---- saved prompts and workflows ------------------------------------------------

  /** The workflow running in this chat, if any. */
  let workflow: { entryId: string; cancelled: boolean; resume: (() => void) | null } | null = null

  function workflowEntry(id: string): Extract<ChatEntry, { kind: 'workflow' }> | undefined {
    return entries.value.find(
      (e): e is Extract<ChatEntry, { kind: 'workflow' }> => e.kind === 'workflow' && e.id === id
    )
  }

  const workflowRunning = computed(() =>
    entries.value.some(
      (e) => e.kind === 'workflow' && (e.status === 'running' || e.status === 'paused')
    )
  )

  /**
   * Sends a saved prompt's steps one after another in this chat. A step marked
   * pause waits for Continue. Stops at the first error.
   */
  async function runPrompt(run: PromptRun): Promise<void> {
    panelOpen.value = true
    if (busy.value || workflow) {
      showNotice('Wait for the current answer to finish, or stop it first.')
      return
    }
    if (run.connectionId && !connections.value.some((c) => c.id === run.connectionId)) {
      // Never fall back to another connection: the prompt may have been set up
      // for a local model, and its text can hold terminal output or the
      // clipboard. Send nothing until the person picks one.
      missingConnection.value = { run }
      return
    }
    missingConnection.value = null
    if (run.connectionId && run.connectionId !== connection.value?.id) {
      selectConnection(run.connectionId)
    }
    const target = connection.value
    if (!target || (run.connectionId && target.id !== run.connectionId)) {
      showNotice('Add an AI connection in AI settings first.')
      return
    }
    if (run.newChat && entries.value.length) await newChat()
    const options = { model: run.model, effort: run.effort, connectionId: target.id }
    const steps = run.steps.filter((s) => s.text.trim())
    if (steps.length === 0) return
    if (steps.length === 1 && !steps[0]?.pause) {
      await sendText(steps[0]?.text.trim() ?? '', options)
      return
    }

    const entry: Extract<ChatEntry, { kind: 'workflow' }> = {
      id: newId('w'),
      kind: 'workflow',
      title: run.title,
      index: 0,
      total: steps.length,
      status: 'running',
      next: ''
    }
    entries.value.push(entry)
    const state = { entryId: entry.id, cancelled: false, resume: null as (() => void) | null }
    workflow = state
    const live = (): Extract<ChatEntry, { kind: 'workflow' }> => workflowEntry(entry.id) ?? entry
    try {
      for (const [i, step] of steps.entries()) {
        if (state.cancelled) break
        if (step.pause) {
          live().status = 'paused'
          live().next = step.text.trim()
          await new Promise<void>((resolve) => (state.resume = resolve))
          state.resume = null
          if (state.cancelled) break
          live().status = 'running'
          live().next = ''
        }
        const error = await sendText(step.text.trim(), options)
        if (state.cancelled) break
        live().index = i + 1
        if (error) {
          live().status = 'failed'
          return
        }
      }
      live().status = state.cancelled ? 'stopped' : 'done'
    } finally {
      if (workflow === state) workflow = null
    }
  }

  /**
   * Runs the prompt waiting in missingConnection with the connection the person
   * chose, or (null) drops it. The saved model and thinking level belonged to
   * the missing connection, so the chosen connection's own are used.
   */
  async function resolveMissingConnection(connectionId: string | null): Promise<void> {
    const pending = missingConnection.value
    missingConnection.value = null
    if (!pending || !connectionId) return
    if (!connections.value.some((c) => c.id === connectionId)) return
    await runPrompt({ ...pending.run, connectionId, model: '', effort: '' })
  }

  /** Opens the panel with text in the message box, to edit before sending. */
  function draftText(text: string): void {
    panelOpen.value = true
    draft.value = text
    focusRequest.value++
  }

  /** Continue (true) or stop (false) a workflow waiting at a paused step. */
  function continueWorkflow(go: boolean): void {
    if (!workflow) return
    if (!go) workflow.cancelled = true
    workflow.resume?.()
  }

  function cancelWorkflow(): void {
    if (!workflow) return
    workflow.cancelled = true
    workflow.resume?.()
  }

  async function stop(): Promise<void> {
    cancelWorkflow()
    for (const [requestId, decide] of approvals) {
      const entry = toolEntry(requestId)
      if (entry && !entry.external) decide(false)
    }
    for (const [requestId, controller] of aborts) {
      if (!toolEntry(requestId)?.external) controller.abort()
    }
    await window.api.ai.stop(chatId.value)
    busy.value = false
    endTurn(null)
  }

  async function newChat(): Promise<void> {
    cancelWorkflow()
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
      showNotice('Open a terminal first.')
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
    sendText,
    runPrompt,
    missingConnection,
    resolveMissingConnection,
    draftText,
    focusRequest,
    continueWorkflow,
    workflowRunning,
    stop,
    newChat,
    selectConnection,
    decide,
    insertIntoTerminal,
    isInstalled,
    inspections,
    inspecting,
    inspection,
    inspect,
    models,
    selectedModel,
    efforts,
    updateConnection,
    signIn
  }
})
