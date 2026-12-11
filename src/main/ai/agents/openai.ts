import { AI_SYSTEM_PROMPT, TERMINAL_TOOLS, type AiModel } from '@shared/ai'
import type { Agent, TurnContext } from './types'

/**
 * Any OpenAI-compatible chat completions endpoint: Ollama, LM Studio, OpenAI,
 * OpenRouter, DeepSeek... ShellCraft runs the tool loop itself. The conversation
 * is kept in memory for the chat.
 */

interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

const MAX_STEPS = 40
const MAX_TOOL_OUTPUT = 30_000

export interface OpenAiOptions {
  baseUrl: string
  apiKey: string | null
  fetch?: typeof fetch
}

export class OpenAiAgent implements Agent {
  private readonly messages: Message[] = [{ role: 'system', content: AI_SYSTEM_PROMPT }]

  constructor(private readonly options: OpenAiOptions) {}

  async turn(ctx: TurnContext): Promise<void> {
    if (!ctx.model) throw new Error('Choose a model for this connection in AI settings.')
    this.messages.push({ role: 'user', content: ctx.text })
    for (let step = 0; step < MAX_STEPS; step++) {
      const reply = await this.complete(ctx, step > 0)
      this.messages.push(reply)
      if (!reply.tool_calls?.length) return
      for (const call of reply.tool_calls) {
        if (ctx.signal.aborted) return
        let args: Record<string, unknown>
        try {
          args = call.function.arguments
            ? (JSON.parse(call.function.arguments) as Record<string, unknown>)
            : {}
        } catch {
          this.messages.push({
            role: 'tool',
            tool_call_id: call.id,
            content: 'Error: the arguments were not valid JSON.'
          })
          continue
        }
        const result = await ctx.callTool(call.function.name, args)
        this.messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: (result.isError ? 'Error: ' : '') + result.text.slice(-MAX_TOOL_OUTPUT)
        })
      }
      if (ctx.signal.aborted) return
    }
    ctx.emit({ type: 'text', text: '\n\n(Stopped after too many steps.)' })
  }

  private async complete(
    ctx: TurnContext,
    separate: boolean
  ): Promise<Extract<Message, { role: 'assistant' }>> {
    const url = this.options.baseUrl.replace(/\/+$/, '') + '/chat/completions'
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (this.options.apiKey) headers['Authorization'] = `Bearer ${this.options.apiKey}`
    const response = await (this.options.fetch ?? fetch)(url, {
      method: 'POST',
      headers,
      signal: ctx.signal,
      body: JSON.stringify({
        model: ctx.model,
        stream: true,
        ...(ctx.effort ? { reasoning_effort: ctx.effort } : {}),
        messages: this.messages,
        tools: TERMINAL_TOOLS.map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.inputSchema
          }
        }))
      })
    })
    if (!response.ok || !response.body) {
      const body = await response.text().catch(() => '')
      throw new Error(httpError(response.status, body))
    }

    let content = ''
    let startedText = false
    const calls: ToolCall[] = []
    const decoder = new TextDecoder()
    let buffer = ''
    const reader = response.body.getReader()
    const handle = (data: string): void => {
      if (data === '[DONE]') return
      const chunk = JSON.parse(data) as {
        choices?: {
          delta?: {
            content?: string | null
            tool_calls?: {
              index?: number
              id?: string
              function?: { name?: string; arguments?: string }
            }[]
          }
        }[]
        error?: { message?: string }
      }
      if (chunk.error) throw new Error(chunk.error.message ?? 'The model returned an error.')
      const delta = chunk.choices?.[0]?.delta
      if (delta?.content) {
        if (!startedText && separate && content === '') ctx.emit({ type: 'text', text: '\n\n' })
        startedText = true
        content += delta.content
        ctx.emit({ type: 'text', text: delta.content })
      }
      for (const part of delta?.tool_calls ?? []) {
        const index = part.index ?? calls.length
        const call = (calls[index] ??= {
          id: part.id ?? `call_${index}`,
          type: 'function',
          function: { name: '', arguments: '' }
        })
        if (part.id) call.id = part.id
        if (part.function?.name) call.function.name += part.function.name
        if (part.function?.arguments) call.function.arguments += part.function.arguments
      }
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let index: number
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line.startsWith('data:')) handle(line.slice(5).trim())
      }
    }
    if (buffer.trim().startsWith('data:')) handle(buffer.trim().slice(5).trim())
    const toolCalls = calls.filter((call) => call.function.name)
    return {
      role: 'assistant',
      content: content || null,
      ...(toolCalls.length ? { tool_calls: toolCalls } : {})
    }
  }

  close(): void {}
}

/** Thinking levels OpenAI-compatible servers accept as `reasoning_effort`. */
export const OPENAI_EFFORTS = ['low', 'medium', 'high']

/** Lists models from `GET {baseUrl}/models` (OpenAI, Ollama, LM Studio, OpenRouter...). */
export async function openAiModels(
  baseUrl: string,
  apiKey: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<AiModel[]> {
  const headers: Record<string, string> = {}
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`
  const response = await fetchImpl(baseUrl.replace(/\/+$/, '') + '/models', {
    headers,
    signal: AbortSignal.timeout(15_000)
  })
  const body = await response.text()
  if (!response.ok) throw new Error(httpError(response.status, body))
  let parsed: { data?: { id?: string; name?: string }[] }
  try {
    parsed = JSON.parse(body) as typeof parsed
  } catch {
    throw new Error('The endpoint did not return a model list.')
  }
  return (parsed.data ?? [])
    .filter((m): m is { id: string; name?: string } => typeof m.id === 'string')
    .map((m) => ({ id: m.id, name: m.name || m.id, isDefault: false, efforts: OPENAI_EFFORTS }))
    .sort((a, b) => a.id.localeCompare(b.id))
}

function httpError(status: number, body: string): string {
  let detail = body.slice(0, 400)
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string }
    detail = typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? detail)
  } catch {
    // not JSON
  }
  if (status === 401 || status === 403)
    return `The endpoint refused the API key (${status}). ${detail}`
  if (status === 404)
    return `Model or endpoint not found (404). Check the URL and model name. ${detail}`
  return `The endpoint answered ${status}. ${detail}`
}
