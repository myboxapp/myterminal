import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AI_SYSTEM_PROMPT, type AiModel } from '@shared/ai'
import { JsonRpcProcess } from './rpc'
import { isShellCraftTool, MCP_SERVER_NAME, type Agent, type TurnContext } from './types'

/**
 * Agents that speak the Agent Client Protocol over stdio: Antigravity
 * (`agy acp --stdio`) and Gemini CLI (`gemini --acp`). One process per chat,
 * kept between messages.
 */

const PROTOCOL_VERSION = 1
const CLIENT = {
  protocolVersion: PROTOCOL_VERSION,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: 'shellcraft', title: 'ShellCraft', version: '1.0.0' }
}

interface SelectValue {
  value: string
  name?: string
  description?: string
}
interface SelectOption {
  id: string
  category?: string
  type?: string
  currentValue?: string
  options?: (SelectValue | { group?: string; options: SelectValue[] })[]
}
export interface AcpSession {
  sessionId?: string
  models?: {
    availableModels?: { modelId: string; name?: string; description?: string }[]
    currentModelId?: string
  }
  configOptions?: SelectOption[]
}

function selectOption(
  session: AcpSession,
  category: 'model' | 'thought_level'
): SelectOption | undefined {
  return session.configOptions?.find(
    (o) => (o.type ?? 'select') === 'select' && (o.category === category || o.id === category)
  )
}

function selectValues(option?: SelectOption): SelectValue[] {
  return (option?.options ?? []).flatMap((v) => ('options' in v ? v.options : [v as SelectValue]))
}

/** Models and thinking levels an ACP session offers. Exported for tests. */
export function acpModels(session: AcpSession): AiModel[] {
  const model = selectOption(session, 'model')
  const thinking = selectOption(session, 'thought_level')
  const efforts = selectValues(thinking).map((v) => v.value)
  if (model) {
    return selectValues(model).map((v) => ({
      id: v.value,
      name: v.name ?? v.value,
      ...(v.description ? { description: v.description } : {}),
      isDefault: v.value === model.currentValue,
      efforts,
      ...(thinking?.currentValue ? { defaultEffort: thinking.currentValue } : {})
    }))
  }
  return (session.models?.availableModels ?? []).map((m) => ({
    id: m.modelId,
    name: m.name ?? m.modelId,
    ...(m.description ? { description: m.description } : {}),
    isDefault: m.modelId === session.models?.currentModelId,
    efforts
  }))
}

/** Text of a tool call's content (shown when it failed). */
function toolCallText(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .map((c: { content?: { type?: string; text?: string }; text?: string }) =>
      c?.content?.type === 'text' ? (c.content.text ?? '') : (c?.text ?? '')
    )
    .filter(Boolean)
    .join(' ')
    .slice(0, 400)
}

/** Picks the answer to an ACP permission request. Exported for tests. */
export function choosePermission(params: unknown): string | null {
  const p = params as {
    toolCall?: { title?: string; name?: string; toolCallId?: string }
    options?: { optionId?: string; kind?: string }[]
  }
  const options = Array.isArray(p?.options) ? p.options : []
  const call = p?.toolCall
  const label = `${call?.name ?? ''} ${call?.title ?? ''} ${call?.toolCallId ?? ''}`
  // Our own tools ask the user in ShellCraft; anything else the agent wants to do itself is refused.
  const ours = isShellCraftTool(label)
  const kinds = ours ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always']
  for (const kind of kinds) {
    const option = options.find((o) => o.kind === kind && o.optionId)
    if (option?.optionId) return option.optionId
  }
  return null
}

function acpError(name: string, error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  if (/auth|log ?in|credential|api key/i.test(message)) {
    return new Error(`${name} is not signed in. Sign in with its CLI first. (${message})`, {
      cause: error
    })
  }
  return error instanceof Error ? error : new Error(message)
}

/** Starts the agent, completes the handshake. */
async function startAcp(
  name: string,
  executable: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv }
): Promise<{ rpc: JsonRpcProcess; loadSession: boolean }> {
  const rpc = new JsonRpcProcess(executable, args, options, name)
  try {
    const info = await rpc.request<{ agentCapabilities?: { loadSession?: boolean } }>(
      'initialize',
      CLIENT,
      30_000
    )
    return { rpc, loadSession: !!info?.agentCapabilities?.loadSession }
  } catch (error) {
    rpc.kill()
    throw acpError(name, error)
  }
}

/** Opens a throwaway session to read the model list (no prompt is sent). */
export async function acpCatalog(
  name: string,
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv
): Promise<AiModel[]> {
  const dir = await mkdtemp(join(tmpdir(), 'shellcraft-acp-'))
  let rpc: JsonRpcProcess | null = null
  try {
    rpc = (await startAcp(name, executable, args, { cwd: dir, env })).rpc
    const session = await rpc.request<AcpSession>(
      'session/new',
      { cwd: dir, mcpServers: [] },
      60_000
    )
    return acpModels(session)
  } catch (error) {
    throw acpError(name, error)
  } finally {
    rpc?.kill()
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

export class AcpAgent implements Agent {
  private rpc: JsonRpcProcess | null = null
  private executable = ''
  private sessionId: string | null = null
  private session: AcpSession = {}
  private loadSession = false
  private emit: TurnContext['emit'] = () => {}
  private replaying = false
  private readonly ownCalls = new Set<string>()
  private readonly titles = new Map<string, string>()

  constructor(
    private readonly name: string,
    private readonly args: string[]
  ) {}

  private async connect(ctx: TurnContext): Promise<JsonRpcProcess> {
    if (this.rpc && !this.rpc.closed && this.executable === ctx.executable) return this.rpc
    this.close()
    const { rpc, loadSession } = await startAcp(this.name, ctx.executable, this.args, {
      cwd: ctx.cwd,
      env: ctx.env
    })
    rpc.onNotification = (method, params) => this.notification(method, params)
    rpc.onRequest = (method, params) => {
      if (method === 'session/request_permission') {
        const optionId = choosePermission(params)
        return {
          outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' }
        }
      }
      throw new Error('Not supported by ShellCraft')
    }
    this.rpc = rpc
    this.loadSession = loadSession
    this.executable = ctx.executable
    this.sessionId = null
    return rpc
  }

  private mcpServers(ctx: TurnContext): unknown[] {
    return [
      {
        type: 'http',
        name: MCP_SERVER_NAME,
        url: ctx.mcp.url,
        headers: [{ name: 'Authorization', value: `Bearer ${ctx.mcp.token}` }]
      }
    ]
  }

  /** Applies the chosen model and thinking level to the session. */
  private async configure(rpc: JsonRpcProcess, ctx: TurnContext): Promise<void> {
    const sessionId = this.sessionId
    if (!sessionId) return
    const modelOption = selectOption(this.session, 'model')
    if (ctx.model) {
      if (modelOption) {
        if (modelOption.currentValue !== ctx.model) {
          this.session = {
            ...this.session,
            ...(await rpc.request<AcpSession>(
              'session/set_config_option',
              { sessionId, configId: modelOption.id, value: ctx.model },
              15_000
            ))
          }
        }
      } else if (this.session.models?.currentModelId !== ctx.model) {
        await rpc.request('session/set_model', { sessionId, modelId: ctx.model }, 15_000)
      }
    }
    const thinking = selectOption(this.session, 'thought_level')
    if (ctx.effort && thinking && thinking.currentValue !== ctx.effort) {
      this.session = {
        ...this.session,
        ...(await rpc.request<AcpSession>(
          'session/set_config_option',
          { sessionId, configId: thinking.id, value: ctx.effort },
          15_000
        ))
      }
    }
  }

  private notification(method: string, params: unknown): void {
    if (method !== 'session/update' || this.replaying) return
    const p = params as { sessionId?: string; update?: Record<string, unknown> }
    if (p.sessionId && p.sessionId !== this.sessionId) return
    const update = p.update ?? {}
    const kind = update['sessionUpdate']
    if (kind === 'agent_message_chunk') {
      const content = update['content'] as { type?: string; text?: string } | undefined
      if (content?.type === 'text' && content.text) this.emit({ type: 'text', text: content.text })
      return
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const id = String(update['toolCallId'] ?? update['title'] ?? '')
      const title = String(update['title'] || this.titles.get(id) || 'Tool')
      this.titles.set(id, title)
      // ShellCraft's own tools are shown by the sidebar already.
      if (kind === 'tool_call' && isShellCraftTool(`${title} ${id}`)) this.ownCalls.add(id)
      if (this.ownCalls.has(id)) return
      const status = update['status']
      const detail = status === 'failed' ? toolCallText(update['content']) : ''
      this.emit({
        type: 'activity',
        id,
        title: detail ? `${title}: ${detail}` : title,
        status: status === 'completed' ? 'done' : status === 'failed' ? 'failed' : 'running'
      })
    }
  }

  async turn(ctx: TurnContext): Promise<void> {
    this.emit = ctx.emit
    try {
      const rpc = await this.connect(ctx)
      let first = false
      if (!this.sessionId) {
        if (ctx.resume && this.loadSession) {
          try {
            this.replaying = true
            this.session = await rpc.request<AcpSession>(
              'session/load',
              { sessionId: ctx.resume, cwd: ctx.cwd, mcpServers: this.mcpServers(ctx) },
              60_000
            )
            this.sessionId = ctx.resume
          } catch {
            this.sessionId = null
          } finally {
            this.replaying = false
          }
        }
        if (!this.sessionId) {
          this.session = await rpc.request<AcpSession>(
            'session/new',
            { cwd: ctx.cwd, mcpServers: this.mcpServers(ctx) },
            60_000
          )
          this.sessionId = this.session.sessionId ?? null
          if (!this.sessionId) throw new Error(`${this.name} did not open a session.`)
          first = true
        }
        ctx.emit({ type: 'session', sessionId: this.sessionId })
      }
      await this.configure(rpc, ctx)
      const sessionId = this.sessionId
      const cancel = (): void => rpc.notify('session/cancel', { sessionId })
      ctx.signal.addEventListener('abort', cancel, { once: true })
      try {
        const text = first ? `${AI_SYSTEM_PROMPT}\n\n---\n\n${ctx.text}` : ctx.text
        const result = await rpc.request<{ stopReason?: string }>(
          'session/prompt',
          { sessionId, prompt: [{ type: 'text', text }] },
          null
        )
        if (result?.stopReason === 'refusal') throw new Error(`${this.name} refused the request.`)
      } finally {
        ctx.signal.removeEventListener('abort', cancel)
      }
    } catch (error) {
      if (ctx.signal.aborted) return
      throw acpError(this.name, error)
    }
  }

  close(): void {
    this.rpc?.kill()
    this.rpc = null
    this.sessionId = null
    this.session = {}
  }
}
