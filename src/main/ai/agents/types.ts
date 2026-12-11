import type { AiChatEvent } from '@shared/ai'
import type { McpToolResult } from '../mcp-server'

export interface TurnContext {
  /** Full path of the CLI (CLI agents). */
  executable: string
  model: string
  /** Thinking level; empty for the default. */
  effort: string
  cwd: string
  /** The user's message. */
  text: string
  /** The agent's own conversation id to continue, if any. */
  resume: string | null
  /** ShellCraft's MCP endpoint for this chat. */
  mcp: { url: string; token: string }
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  emit: (event: AiChatEvent) => void
  /** Runs a terminal tool directly (agents that don't speak MCP, like the OpenAI kind). */
  callTool: (name: string, args: Record<string, unknown>) => Promise<McpToolResult>
}

/** One chat's connection to a model. Kept between turns; closed on New chat. */
export interface Agent {
  turn(context: TurnContext): Promise<void>
  close(): void
}

export const MCP_SERVER_NAME = 'shellcraft'

/** Whether a tool name reported by an agent is one of ours (shown by the renderer already). */
export function isShellCraftTool(name: string): boolean {
  // Agents label MCP calls differently: "mcp__shellcraft__run_command",
  // "list_terminals (shellcraft MCP Server)", "MCP Tool list_terminals"...
  return /shellcraft|\b(list_terminals|read_terminal|run_command|send_input|open_terminal)\b/i.test(
    name
  )
}
