import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { AI_SYSTEM_PROMPT } from '@shared/ai'
import { capture, runCli, stderrSummary } from './process'
import { isShellCraftTool, MCP_SERVER_NAME, type Agent, type TurnContext } from './types'

export interface ClaudeFeatures {
  version: string | null
  flags: Set<string>
  efforts: string[]
  aliases: string[]
}

const featureCache = new Map<string, Promise<ClaudeFeatures>>()

/** Reads `claude --help` once per executable: which flags this version has. Exported for tests. */
export function parseClaudeHelp(help: string): Omit<ClaudeFeatures, 'version'> {
  const flags = new Set(help.match(/--[a-z][a-z-]+/g) ?? [])
  const effortLine = /--effort[^\n]*\n?[^\n]*\(([a-z, ]+)\)/.exec(help)
  const efforts = effortLine?.[1]
    ? effortLine[1]
        .split(',')
        .map((e) => e.trim())
        .filter(Boolean)
    : flags.has('--effort')
      ? ['low', 'medium', 'high', 'xhigh', 'max']
      : []
  // "Use an alias for the latest model (e.g. 'fable', 'opus', or 'sonnet')"
  const modelHelp = /--model <model>([\s\S]{0,400}?)(?:\n {2}-)/.exec(help)?.[1] ?? ''
  const quoted = [...modelHelp.matchAll(/'([a-z][a-z0-9.-]*)'/g)].map((m) => m[1] ?? '')
  const aliases = [...new Set([...quoted, 'opus', 'sonnet', 'haiku'])].filter(Boolean)
  return { flags, efforts, aliases }
}

export function claudeFeatures(
  executable: string,
  env: NodeJS.ProcessEnv
): Promise<ClaudeFeatures> {
  let cached = featureCache.get(executable)
  if (!cached) {
    cached = (async () => {
      const [help, version] = await Promise.all([
        capture(executable, ['--help'], { cwd: homedir(), env }),
        capture(executable, ['--version'], { cwd: homedir(), env }).catch(() => null)
      ])
      return {
        ...parseClaudeHelp(help.stdout + help.stderr),
        version: version?.stdout.trim().split(/\s/)[0] || null
      }
    })()
    cached.catch(() => featureCache.delete(executable))
    featureCache.set(executable, cached)
  }
  return cached
}

/** `claude -p` arguments for one message, using only flags this version has. Exported for tests. */
export function claudeArgs(
  features: Pick<ClaudeFeatures, 'flags'>,
  files: { mcp: string; prompt: string },
  ctx: Pick<TurnContext, 'resume' | 'model' | 'effort'>
): string[] {
  const has = (flag: string): boolean => features.flags.has(flag)
  const args = ['-p', '--output-format', 'stream-json', '--verbose']
  if (has('--include-partial-messages')) args.push('--include-partial-messages')
  args.push('--mcp-config', files.mcp)
  if (has('--strict-mcp-config')) args.push('--strict-mcp-config')
  // No built-in tools: everything happens in ShellCraft terminals.
  if (has('--tools')) args.push('--tools', '')
  else args.push('--disallowedTools', 'Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch')
  args.push('--allowedTools', `mcp__${MCP_SERVER_NAME}`)
  if (has('--append-system-prompt-file')) args.push('--append-system-prompt-file', files.prompt)
  else args.push('--append-system-prompt', AI_SYSTEM_PROMPT.replace(/\s*\n\s*/g, ' '))
  if (ctx.resume) args.push('--resume', ctx.resume)
  if (ctx.model) args.push('--model', ctx.model)
  if (ctx.effort && has('--effort')) args.push('--effort', ctx.effort)
  return args
}

/**
 * Claude Code in print mode (`claude -p`), one process per message, continued
 * with `--resume`. Its own tools are switched off: it works only through
 * ShellCraft's terminal tools, so every action shows up in a terminal.
 */
export class ClaudeCodeAgent implements Agent {
  async turn(ctx: TurnContext): Promise<void> {
    const features = await claudeFeatures(ctx.executable, ctx.env)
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
      const args = claudeArgs(features, { mcp: mcpFile, prompt: promptFile }, ctx)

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
          claudeError(
            stderrSummary(result.stderr) ||
              `Claude Code stopped without an answer (exit code ${result.code ?? 'none'}).`
          )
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
        // An API error arrives as an assistant message too; the result event reports it.
        if (event['error']) return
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

export function claudeError(detail: string): string {
  if (/log ?in|auth|api key|unauthori[sz]ed|401/i.test(detail)) {
    return `Claude Code is not signed in. Run "claude auth login" in a terminal (or "claude" and /login), then try again. (${detail.slice(0, 200)})`
  }
  if (/unknown option|unexpected argument/i.test(detail)) {
    return `This Claude Code version is too old for ShellCraft. Update it ("claude update"), then try again. (${detail.slice(0, 200)})`
  }
  if (/git-bash|bash\.exe/i.test(detail)) {
    return `Claude Code needs Git for Windows (git-bash). Install Git, or set CLAUDE_CODE_GIT_BASH_PATH. (${detail.slice(0, 200)})`
  }
  return `Claude Code: ${detail.slice(0, 600)}`
}
