import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AI_SYSTEM_PROMPT } from '@shared/ai'
import { runCli, stderrSummary } from './process'
import { isShellCraftTool, MCP_SERVER_NAME, type Agent, type TurnContext } from './types'

/**
 * Claude Code in print mode (`claude -p`), one process per message, continued
 * with `--resume`. Its own tools are switched off: it works only through
 * ShellCraft's terminal tools, so every action shows up in a terminal.
 */
export class ClaudeCodeAgent implements Agent {
  async turn(ctx: TurnContext): Promise<void> {
    const dir = await mkdtemp(join(tmpdir(), 'shellcraft-claude-'))
    try {
      const mcpFile = join(dir, 'mcp.json')
      const promptFile = join(dir, 'instructions.txt')
      const mcpConfig = {
        mcpServers: {
          [MCP_SERVER_NAME]: {
            type: 'http',
            url: ctx.mcp.url,
            headers: { Authorization: `Bearer ${ctx.mcp.token}` }
          }
        }
      }
      await writeFile(mcpFile, JSON.stringify(mcpConfig), { mode: 0o600 })
      await writeFile(promptFile, AI_SYSTEM_PROMPT, { mode: 0o600 })
      const args = [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--mcp-config',
        mcpFile,
        '--strict-mcp-config',
        '--tools',
        '',
        '--allowedTools',
        `mcp__${MCP_SERVER_NAME}`,
        '--append-system-prompt-file',
        promptFile,
        ...(ctx.resume ? ['--resume', ctx.resume] : []),
        ...(ctx.model ? ['--model', ctx.model] : [])
      ]

      const parser = new ClaudeStreamParser(ctx.emit)
      const result = await runCli({
        executable: ctx.executable,
        args,
        cwd: ctx.cwd,
        env: ctx.env,
        input: ctx.text,
        signal: ctx.signal,
        onLine: (line) => parser.line(line)
      })
      if (ctx.signal.aborted) return
      if (parser.error) throw new Error(parser.error)
      if (!parser.finished) {
        throw new Error(
          stderrSummary(result.stderr) ||
            `Claude Code stopped without an answer (exit code ${result.code ?? 'none'}).`
        )
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  close(): void {}
}

interface ContentBlock {
  type?: string
  text?: string
  name?: string
  id?: string
  input?: unknown
}

/** Turns Claude Code's stream-json lines into chat events. Exported for tests. */
export class ClaudeStreamParser {
  finished = false
  error: string | null = null
  private streamedText = false

  constructor(private readonly emit: TurnContext['emit']) {}

  line(line: string): void {
    if (!line.startsWith('{')) return
    const event = JSON.parse(line) as Record<string, unknown>
    // Sub-agent traffic.
    if (event['parent_tool_use_id']) return
    switch (event['type']) {
      case 'system':
        if (event['subtype'] === 'init' && typeof event['session_id'] === 'string') {
          this.emit({ type: 'session', sessionId: event['session_id'] })
        }
        return
      case 'stream_event': {
        const inner = event['event'] as
          { type?: string; delta?: { type?: string; text?: string } } | undefined
        if (inner?.type === 'message_start') this.streamedText = false
        if (inner?.delta?.type === 'text_delta' && inner.delta.text) {
          this.streamedText = true
          this.emit({ type: 'text', text: inner.delta.text })
        }
        return
      }
      case 'assistant': {
        const message = event['message'] as { content?: ContentBlock[] } | undefined
        for (const block of message?.content ?? []) {
          if (block.type === 'text' && block.text && !this.streamedText) {
            this.emit({ type: 'text', text: block.text })
          }
          if (block.type === 'tool_use' && block.name && !isShellCraftTool(block.name)) {
            this.emit({
              type: 'activity',
              id: block.id ?? block.name,
              title: block.name,
              status: 'running'
            })
          }
        }
        this.streamedText = false
        return
      }
      case 'result': {
        this.finished = true
        if (typeof event['session_id'] === 'string') {
          this.emit({ type: 'session', sessionId: event['session_id'] })
        }
        if (event['is_error'] || (event['subtype'] && event['subtype'] !== 'success')) {
          const detail = typeof event['result'] === 'string' ? event['result'] : ''
          this.error = claudeError(detail || String(event['subtype'] ?? 'error'))
        }
        return
      }
    }
  }
}

function claudeError(detail: string): string {
  if (/log ?in|auth|api key|unauthori[sz]ed|401/i.test(detail)) {
    return `Claude Code is not signed in. Run "claude" in a terminal and sign in, then try again. (${detail.slice(0, 200)})`
  }
  return `Claude Code: ${detail.slice(0, 600)}`
}
