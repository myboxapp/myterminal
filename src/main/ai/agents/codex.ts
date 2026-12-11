import { AI_SYSTEM_PROMPT, TERMINAL_TOOLS, type AiModel } from '@shared/ai'
import { JsonRpcProcess, RpcError } from './rpc'
import type { Agent, TurnContext } from './types'

/**
 * Codex through `codex app-server` (JSON-RPC over stdio), the same interface the
 * Codex IDE extensions use. ShellCraft's terminal tools are given to Codex as
 * dynamic tools, so no MCP setup or MCP approval prompts are involved, and the
 * process stays up for the whole chat. Codex's own shell is turned off.
 */

const CLIENT_INFO = { name: 'shellcraft', title: 'ShellCraft', version: '1.0.0' }

/** Starts an app-server and completes the handshake. */
export async function startCodex(
  executable: string,
  options: { cwd: string; env: NodeJS.ProcessEnv }
): Promise<JsonRpcProcess> {
  const rpc = new JsonRpcProcess(executable, ['app-server'], options, 'Codex')
  try {
    await rpc.request(
      'initialize',
      { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } },
      30_000
    )
  } catch (error) {
    rpc.kill()
    throw error
  }
  rpc.notify('initialized')
  return rpc
}

interface CodexModelEntry {
  id?: string
  model?: string
  displayName?: string
  description?: string
  hidden?: boolean
  isDefault?: boolean
  defaultReasoningEffort?: string | null
  supportedReasoningEfforts?: { reasoningEffort?: string }[]
}

/** Lists Codex models (`model/list`, all pages). */
export async function codexModels(rpc: JsonRpcProcess): Promise<AiModel[]> {
  const models: AiModel[] = []
  let cursor: string | null = null
  for (let page = 0; page < 10; page++) {
    const result: { data?: CodexModelEntry[]; nextCursor?: string | null } = await rpc.request(
      'model/list',
      cursor ? { cursor } : {},
      30_000
    )
    models.push(...parseCodexModels(result.data ?? []))
    cursor = result.nextCursor ?? null
    if (!cursor) break
  }
  return models
}

/** Exported for tests. */
export function parseCodexModels(entries: CodexModelEntry[]): AiModel[] {
  const models: AiModel[] = []
  for (const entry of entries) {
    const id = entry.model ?? entry.id
    if (!id || entry.hidden) continue
    models.push({
      id,
      name: entry.displayName ?? id,
      ...(entry.description ? { description: entry.description } : {}),
      isDefault: !!entry.isDefault,
      efforts: (entry.supportedReasoningEfforts ?? [])
        .map((e) => e.reasoningEffort ?? '')
        .filter(Boolean),
      ...(entry.defaultReasoningEffort ? { defaultEffort: entry.defaultReasoningEffort } : {})
    })
  }
  return models
}

/** Who is signed in (`account/read`). */
export async function codexAccount(
  rpc: JsonRpcProcess
): Promise<{ signedIn: boolean; account: string | null }> {
  const result: {
    account?: { type?: string; email?: string; planType?: string } | null
    requiresOpenaiAuth?: boolean
  } = await rpc.request('account/read', {}, 30_000)
  const account = result.account ?? null
  if (!account) return { signedIn: result.requiresOpenaiAuth === false, account: null }
  const label =
    account.email ?? (account.type === 'apiKey' ? 'API key' : (account.type ?? 'signed in'))
  return { signedIn: true, account: account.planType ? `${label} (${account.planType})` : label }
}

const DYNAMIC_TOOLS = TERMINAL_TOOLS.map((tool) => ({
  type: 'function',
  name: tool.name,
  description: tool.description,
  inputSchema: tool.inputSchema
}))

export const CODEX_NOT_SIGNED_IN =
  'Codex is not signed in. Run "codex login" in a terminal, then try again.'

interface Running {
  ctx: TurnContext
  done: (error?: Error) => void
  sentText: boolean
  streamed: Set<string>
}

export class CodexAgent implements Agent {
  private rpc: JsonRpcProcess | null = null
  private executable = ''
  private threadId: string | null = null
  private turnId: string | null = null
  private current: Running | null = null
  /** The account's default model from `model/list`, used when none is chosen. */
  private defaultModel: string | null = null

  private async connect(ctx: TurnContext): Promise<JsonRpcProcess> {
    if (this.rpc && !this.rpc.closed && this.executable === ctx.executable) return this.rpc
    this.close()
    const rpc = await startCodex(ctx.executable, { cwd: ctx.cwd, env: ctx.env })
    rpc.onNotification = (method, params) => this.notification(method, params)
    rpc.onRequest = (method, params) => this.request(method, params)
    rpc.onClose = (error) => {
      if (this.rpc === rpc) this.rpc = null
      this.current?.done(error)
    }
    this.rpc = rpc
    this.executable = ctx.executable
    this.threadId = null
    const { signedIn } = await codexAccount(rpc).catch(() => ({ signedIn: true }))
    if (!signedIn) {
      this.close()
      throw new Error(CODEX_NOT_SIGNED_IN)
    }
    // Without a model, Codex falls back to its config default, which may be a model
    // this account can't use. The list is resolved for the signed-in account, so its
    // default (the one the panel shows) is sent instead.
    const models = await codexModels(rpc).catch(() => [])
    this.defaultModel = (models.find((m) => m.isDefault) ?? models[0])?.id ?? null
    return rpc
  }

  private model(ctx: TurnContext): string {
    return ctx.model || this.defaultModel || ''
  }

  private async thread(rpc: JsonRpcProcess, ctx: TurnContext): Promise<string> {
    if (this.threadId) return this.threadId
    const config: Record<string, unknown> = {
      // Commands go through ShellCraft terminals, where the user sees and approves them.
      'features.shell_tool': false
    }
    if (ctx.effort) config['model_reasoning_effort'] = ctx.effort
    const common = {
      cwd: ctx.cwd,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      developerInstructions: AI_SYSTEM_PROMPT,
      config,
      ...(this.model(ctx) ? { model: this.model(ctx) } : {})
    }
    if (ctx.resume) {
      // Continue the earlier conversation (its dynamic tools are stored with it).
      const resumed = await rpc
        .request<{ thread: { id: string } }>(
          'thread/resume',
          { threadId: ctx.resume, excludeTurns: true, ...common },
          60_000
        )
        .catch(() => null)
      if (resumed) {
        this.threadId = resumed.thread.id
        ctx.emit({ type: 'session', sessionId: this.threadId })
        return this.threadId
      }
    }
    const result: { thread: { id: string } } = await rpc.request(
      'thread/start',
      { ...common, serviceName: 'shellcraft', dynamicTools: DYNAMIC_TOOLS },
      60_000
    )
    this.threadId = result.thread.id
    ctx.emit({ type: 'session', sessionId: this.threadId })
    return this.threadId
  }

  async turn(ctx: TurnContext): Promise<void> {
    const rpc = await this.connect(ctx)
    const threadId = await this.thread(rpc, ctx)
    await new Promise<void>((resolve, reject) => {
      const done = (error?: Error): void => {
        if (this.current?.ctx !== ctx) return
        this.current = null
        this.turnId = null
        ctx.signal.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve()
      }
      const abort = (): void => {
        if (this.turnId) {
          void rpc
            .request('turn/interrupt', { threadId, turnId: this.turnId }, 10_000)
            .catch(() => {})
        }
        done()
      }
      this.current = { ctx, done, sentText: false, streamed: new Set() }
      ctx.signal.addEventListener('abort', abort, { once: true })
      rpc
        .request<{ turn: { id: string } }>(
          'turn/start',
          {
            threadId,
            input: [{ type: 'text', text: ctx.text }],
            cwd: ctx.cwd,
            approvalPolicy: 'never',
            sandboxPolicy: { type: 'readOnly', networkAccess: false },
            ...(this.model(ctx) ? { model: this.model(ctx) } : {}),
            ...(ctx.effort ? { effort: ctx.effort } : {})
          },
          60_000
        )
        .then((result) => {
          if (this.current?.ctx === ctx) this.turnId = result.turn.id
        })
        .catch((error: unknown) =>
          done(new Error(codexError(error instanceof Error ? error.message : String(error))))
        )
    })
  }

  private async request(method: string, params: unknown): Promise<unknown> {
    const p = params as { tool?: string; arguments?: unknown; threadId?: string }
    if (method === 'item/tool/call') {
      const current = this.current
      if (!current || p.threadId !== this.threadId) {
        return { success: false, contentItems: [{ type: 'inputText', text: 'Stopped.' }] }
      }
      let args: Record<string, unknown>
      try {
        args =
          typeof p.arguments === 'string'
            ? (JSON.parse(p.arguments) as Record<string, unknown>)
            : ((p.arguments ?? {}) as Record<string, unknown>)
      } catch {
        return { success: false, contentItems: [{ type: 'inputText', text: 'Invalid JSON.' }] }
      }
      const result = await current.ctx.callTool(p.tool ?? '', args)
      return { success: !result.isError, contentItems: [{ type: 'inputText', text: result.text }] }
    }
    // Codex's own commands, file edits and extra permissions are refused:
    // in ShellCraft it acts only through the terminal tools.
    if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' }
    if (method.endsWith('requestApproval')) return { decision: 'decline' }
    if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
      return { decision: 'denied' }
    }
    if (method === 'mcpServer/elicitation/request') {
      return { action: 'decline', content: null, _meta: null }
    }
    throw new RpcError(`ShellCraft does not handle ${method}`, -32601)
  }

  private notification(method: string, params: unknown): void {
    const current = this.current
    if (!current) return
    const p = params as {
      threadId?: string
      itemId?: string
      delta?: string
      item?: {
        id?: string
        type?: string
        text?: string
        command?: string
        exitCode?: number | null
        query?: string
      }
      turn?: { status?: string; error?: CodexTurnError | null }
      error?: CodexTurnError
      willRetry?: boolean
    }
    if (p.threadId && p.threadId !== this.threadId) return
    const emit = current.ctx.emit
    switch (method) {
      case 'item/agentMessage/delta':
        if (!p.delta) return
        if (p.itemId && !current.streamed.has(p.itemId)) {
          if (current.sentText) emit({ type: 'text', text: '\n\n' })
          current.streamed.add(p.itemId)
        }
        current.sentText = true
        emit({ type: 'text', text: p.delta })
        return
      case 'item/started':
      case 'item/completed': {
        const item = p.item
        if (!item?.type || !item.id) return
        const completed = method === 'item/completed'
        if (item.type === 'agentMessage') {
          if (completed && item.text && !current.streamed.has(item.id)) {
            emit({ type: 'text', text: (current.sentText ? '\n\n' : '') + item.text })
            current.sentText = true
            current.streamed.add(item.id)
          }
        } else if (item.type === 'commandExecution') {
          emit({
            type: 'activity',
            id: item.id,
            title: `$ ${item.command ?? ''}`,
            status: !completed ? 'running' : item.exitCode ? 'failed' : 'done'
          })
        } else if (item.type === 'webSearch') {
          emit({
            type: 'activity',
            id: item.id,
            title: `Web search ${item.query ?? ''}`.trim(),
            status: completed ? 'done' : 'running'
          })
        }
        return
      }
      case 'turn/completed':
        if (p.turn?.status === 'failed') {
          current.done(new Error(codexError(turnErrorText(p.turn.error))))
        } else {
          current.done()
        }
        return
      case 'error':
        if (!p.willRetry) current.done(new Error(codexError(turnErrorText(p.error))))
        return
    }
  }

  close(): void {
    this.rpc?.kill()
    this.rpc = null
    this.threadId = null
  }
}

interface CodexTurnError {
  message?: string
  additionalDetails?: string | null
}

function turnErrorText(error?: CodexTurnError | null): string {
  const message = error?.message ?? 'Codex failed.'
  const details = error?.additionalDetails
  return details && !message.includes(details) ? `${message} (${details})` : message
}

/** Pulls the readable message out of a raw API error (often JSON). */
function readable(detail: string): { text: string; code: string | null } {
  const json = /\{[\s\S]*\}/.exec(detail)?.[0]
  if (json) {
    try {
      const parsed = JSON.parse(json) as {
        message?: string
        code?: string
        error?: { message?: string; code?: string }
      }
      const text = parsed.error?.message ?? parsed.message
      if (text) return { text, code: parsed.error?.code ?? parsed.code ?? null }
    } catch {
      // not JSON after all
    }
  }
  return { text: detail, code: /model_not_found/.test(detail) ? 'model_not_found' : null }
}

export function codexError(detail: string): string {
  if (detail.startsWith('Codex')) return detail
  const { text, code } = readable(detail)
  if (code === 'model_not_found' || /model is not supported|model_not_found/i.test(text)) {
    return `Codex: ${text} Pick another model above (the list shows the models your account offers).`
  }
  if (/log ?in|auth|401|unauthori[sz]ed|sign in/i.test(text)) {
    return `${CODEX_NOT_SIGNED_IN} (${text.slice(0, 200)})`
  }
  return `Codex: ${text.slice(0, 600)}`
}
