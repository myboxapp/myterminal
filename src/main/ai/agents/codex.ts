import { AI_SYSTEM_PROMPT } from '@shared/ai'
import { runCli, stderrSummary } from './process'
import { isShellCraftTool, MCP_SERVER_NAME, type Agent, type TurnContext } from './types'

export const CODEX_TOKEN_ENV = 'SHELLCRAFT_MCP_TOKEN'

/** `codex exec` arguments for one message. Exported for tests. */
export function codexArgs(ctx: Pick<TurnContext, 'mcp' | 'model' | 'resume' | 'cwd'>): string[] {
  const server = `mcp_servers.${MCP_SERVER_NAME}`
  return [
    'exec',
    '--json',
    '--skip-git-repo-check',
    // Codex's own shell is read-only: changes go through ShellCraft terminals.
    '--sandbox',
    'read-only',
    '--cd',
    ctx.cwd,
    '-c',
    `${server}.url=${JSON.stringify(ctx.mcp.url)}`,
    '-c',
    `${server}.bearer_token_env_var=${JSON.stringify(CODEX_TOKEN_ENV)}`,
    ...(ctx.model ? ['--model', ctx.model] : []),
    // "-": read the prompt from stdin (no quoting trouble on Windows).
    ...(ctx.resume ? ['resume', ctx.resume, '-'] : ['-'])
  ]
}

/**
 * Codex CLI through `codex exec --json`, one process per message, continued
 * with `codex exec resume <thread id>`.
 */
export class CodexAgent implements Agent {
  async turn(ctx: TurnContext): Promise<void> {
    const parser = new CodexEventParser(ctx.emit)
    const input = ctx.resume ? ctx.text : `${AI_SYSTEM_PROMPT}\n\n---\n\n${ctx.text}`
    const result = await runCli({
      executable: ctx.executable,
      args: codexArgs(ctx),
      cwd: ctx.cwd,
      env: { ...ctx.env, [CODEX_TOKEN_ENV]: ctx.mcp.token },
      input,
      signal: ctx.signal,
      onLine: (line) => parser.line(line)
    })
    if (ctx.signal.aborted) return
    if (parser.error) throw new Error(codexError(parser.error))
    if (!parser.finished) {
      throw new Error(
        codexError(
          stderrSummary(result.stderr) ||
            `Codex stopped without an answer (exit code ${result.code ?? 'none'}).`
        )
      )
    }
  }

  close(): void {}
}

interface CodexItem {
  id?: string
  type?: string
  text?: string
  command?: string
  server?: string
  tool?: string
  status?: string
  exit_code?: number | null
  message?: string
}

/** Turns `codex exec --json` lines into chat events. Exported for tests. */
export class CodexEventParser {
  finished = false
  error: string | null = null
  private sentText = false

  constructor(private readonly emit: TurnContext['emit']) {}

  line(line: string): void {
    if (!line.startsWith('{')) return
    const event = JSON.parse(line) as {
      type?: string
      thread_id?: string
      item?: CodexItem
      error?: { message?: string }
      message?: string
    }
    switch (event.type) {
      case 'thread.started':
        if (event.thread_id) this.emit({ type: 'session', sessionId: event.thread_id })
        return
      case 'item.started':
      case 'item.updated':
      case 'item.completed':
        this.item(event.item, event.type === 'item.completed')
        return
      case 'turn.completed':
        this.finished = true
        return
      case 'turn.failed':
        this.finished = true
        this.error = event.error?.message ?? 'Codex failed.'
        return
      case 'error':
        // Reconnect notices also arrive as errors; keep the last one in case the turn fails.
        if (!this.finished) this.error = event.message ?? 'Codex failed.'
        return
    }
  }

  private item(item: CodexItem | undefined, completed: boolean): void {
    if (!item?.type) return
    const id = item.id ?? item.type
    if (item.type === 'agent_message' && completed && item.text) {
      this.emit({ type: 'text', text: (this.sentText ? '\n\n' : '') + item.text })
      this.sentText = true
      // A message after a recoverable error means the turn went on.
      this.error = null
      return
    }
    if (item.type === 'command_execution' && item.command) {
      this.emit({
        type: 'activity',
        id,
        title: `$ ${item.command}`,
        status: !completed ? 'running' : item.exit_code ? 'failed' : 'done'
      })
      return
    }
    if (item.type === 'mcp_tool_call') {
      if (isShellCraftTool(item.server ?? '')) return
      this.emit({
        type: 'activity',
        id,
        title: `${item.server ?? ''} ${item.tool ?? ''}`.trim(),
        status: !completed ? 'running' : item.status === 'failed' ? 'failed' : 'done'
      })
      return
    }
    if (item.type === 'web_search') {
      this.emit({
        type: 'activity',
        id,
        title: 'Web search',
        status: completed ? 'done' : 'running'
      })
    }
  }
}

function codexError(detail: string): string {
  if (/log ?in|auth|401|unauthori[sz]ed/i.test(detail)) {
    return `Codex is not signed in. Run "codex login" in a terminal, then try again. (${detail.slice(0, 200)})`
  }
  return `Codex: ${detail.slice(0, 600)}`
}
