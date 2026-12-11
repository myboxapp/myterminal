import { z } from 'zod'

/**
 * AI assistant: a chat sidebar whose model is an AI CLI the user is already
 * signed in to (Claude Code, Codex, Antigravity, Gemini) or an OpenAI-compatible
 * endpoint (Ollama, LM Studio, OpenAI, OpenRouter...). The model sees and drives
 * the user's terminals through ShellCraft's terminal tools, served to CLIs over a
 * loopback MCP server.
 */

export const AGENT_KINDS = ['claude-code', 'codex', 'antigravity', 'gemini', 'openai'] as const
export type AgentKind = (typeof AGENT_KINDS)[number]

/** CLI agents: the executable name searched on PATH, and how to sign in. */
export const CLI_AGENTS: Record<
  Exclude<AgentKind, 'openai'>,
  { label: string; command: string; login: string; install: string }
> = {
  'claude-code': {
    label: 'Claude Code',
    command: 'claude',
    login: 'claude auth login',
    install: 'npm install -g @anthropic-ai/claude-code'
  },
  codex: {
    label: 'Codex',
    command: 'codex',
    login: 'codex login',
    install: 'npm install -g @openai/codex'
  },
  antigravity: {
    label: 'Antigravity',
    command: 'agy',
    login: 'agy acp --login',
    install: 'https://antigravity.google/docs/getting-started'
  },
  gemini: {
    label: 'Gemini CLI',
    command: 'gemini',
    login: 'gemini',
    install: 'npm install -g @google/gemini-cli'
  }
}

export const AGENT_LABELS: Record<AgentKind, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
  openai: 'OpenAI-compatible'
}

/** Ready-made endpoints for the OpenAI-compatible kind. */
export const OPENAI_PRESETS: { name: string; baseUrl: string; model: string; needsKey: boolean }[] =
  [
    { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen3', needsKey: false },
    { name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', model: '', needsKey: false },
    { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5', needsKey: true },
    { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: '', needsKey: true },
    {
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      needsKey: true
    }
  ]

export const APPROVAL_MODES = ['ask', 'auto', 'readOnly'] as const
export type ApprovalMode = (typeof APPROVAL_MODES)[number]

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const httpUrl = z.url({ protocol: /^https?$/ }).max(2_048)

export const aiConnectionSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(64),
  kind: z.enum(AGENT_KINDS),
  /** CLI path; empty means "find it on PATH". */
  executable: z.string().max(4_096),
  /** Empty means the CLI's own default. */
  model: z.string().max(200),
  /** Thinking / reasoning level; empty means the model's default. */
  effort: z.string().max(40).default(''),
  /** OpenAI-compatible only. */
  baseUrl: z.string().max(2_048),
  hasApiKey: z.boolean()
})
export type AiConnection = z.infer<typeof aiConnectionSchema>

export const aiConnectionInputSchema = z.object({
  id: idSchema.optional(),
  name: z.string().trim().min(1).max(64),
  kind: z.enum(AGENT_KINDS),
  executable: z.string().trim().max(4_096).default(''),
  model: z.string().trim().max(200).default(''),
  effort: z.string().trim().max(40).default(''),
  baseUrl: z.union([z.literal(''), httpUrl]).default(''),
  /** undefined keeps the saved key, null removes it. */
  apiKey: z.string().max(4_096).nullable().optional()
})
export type AiConnectionInput = z.input<typeof aiConnectionInputSchema>

export const aiSettingsSchema = z.object({
  connections: z.array(aiConnectionSchema),
  defaultConnectionId: z.string().nullable(),
  approval: z.enum(APPROVAL_MODES),
  /** Lets AI clients outside ShellCraft (Claude Code, Codex... in any terminal) use the tools. */
  externalMcp: z.boolean()
})
export type AiSettings = z.infer<typeof aiSettingsSchema>

export const detectedCliSchema = z.object({
  kind: z.enum(AGENT_KINDS),
  path: z.string().nullable()
})
export type DetectedCli = z.infer<typeof detectedCliSchema>

export const aiModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  isDefault: z.boolean(),
  /** Thinking levels this model accepts (empty: none to choose). */
  efforts: z.array(z.string()),
  defaultEffort: z.string().optional()
})
export type AiModel = z.infer<typeof aiModelSchema>

/** What ShellCraft found out about a connection: is it installed, signed in, which models. */
export const aiInspectSchema = z.object({
  connectionId: z.string(),
  path: z.string().nullable(),
  version: z.string().nullable(),
  /** null: unknown (the CLI has no way to ask without sending a prompt). */
  signedIn: z.boolean().nullable(),
  account: z.string().nullable(),
  models: z.array(aiModelSchema),
  /** Something went wrong; shown as is. */
  error: z.string().nullable(),
  /** Command that signs in, to run in a terminal. */
  loginCommand: z.string().nullable(),
  checkedAt: z.number()
})
export type AiInspect = z.infer<typeof aiInspectSchema>

export const aiStatusSchema = z.object({
  settings: aiSettingsSchema,
  detected: z.array(detectedCliSchema),
  canSaveSecrets: z.boolean(),
  /** The external MCP endpoint, when enabled and listening. */
  external: z.object({ url: z.string(), token: z.string(), persistent: z.boolean() }).nullable()
})
export type AiStatus = z.infer<typeof aiStatusSchema>

// ---- chat events (main -> renderer) ---------------------------------------------

export const aiChatEventSchema = z.discriminatedUnion('type', [
  /** The agent's own conversation id, passed back to resume on the next message. */
  z.object({ type: z.literal('session'), sessionId: z.string().max(200) }),
  z.object({ type: z.literal('text'), text: z.string() }),
  /** Something the agent did with its own tools (not ShellCraft's). */
  z.object({
    type: z.literal('activity'),
    id: z.string().max(200),
    title: z.string(),
    status: z.enum(['running', 'done', 'failed'])
  }),
  z.object({ type: z.literal('done'), error: z.string().optional() })
])
export type AiChatEvent = z.infer<typeof aiChatEventSchema>

// ---- terminal tools -----------------------------------------------------------------

export const TERMINAL_TOOL_NAMES = [
  'list_terminals',
  'read_terminal',
  'run_command',
  'send_input',
  'open_terminal'
] as const
export type TerminalToolName = (typeof TERMINAL_TOOL_NAMES)[number]

/** Tools that change something; they need approval in "ask" mode and are refused in read-only. */
export const WRITE_TOOLS: ReadonlySet<TerminalToolName> = new Set([
  'run_command',
  'send_input',
  'open_terminal'
])

export const SEND_KEYS = [
  'Enter',
  'Tab',
  'Escape',
  'Backspace',
  'Up',
  'Down',
  'Left',
  'Right',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Ctrl+C',
  'Ctrl+D',
  'Ctrl+Z',
  'Ctrl+L',
  'Ctrl+R'
] as const

const terminalId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)

export const toolArgSchemas = {
  list_terminals: z.object({}).strict(),
  read_terminal: z.object({
    terminal_id: terminalId,
    lines: z.number().int().min(1).max(1_000).optional()
  }),
  run_command: z.object({
    terminal_id: terminalId,
    command: z.string().min(1).max(20_000),
    timeout_seconds: z.number().int().min(1).max(900).optional()
  }),
  send_input: z.object({
    terminal_id: terminalId,
    text: z.string().max(20_000).optional(),
    keys: z.array(z.enum(SEND_KEYS)).max(50).optional()
  }),
  open_terminal: z.object({
    profile: z.string().max(64).optional()
  })
} satisfies Record<TerminalToolName, z.ZodType>

export interface ToolDefinition {
  name: TerminalToolName
  description: string
  inputSchema: Record<string, unknown>
}

export const TERMINAL_TOOLS: ToolDefinition[] = [
  {
    name: 'list_terminals',
    description:
      'List the open terminals in this ShellCraft window: id, title, local shell or SSH server, whether it is running, and which one the user is looking at. Call this first; ids change when tabs are reopened.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'read_terminal',
    description:
      'Read the last lines of a terminal (screen plus scrollback) as plain text. Does not run anything.',
    inputSchema: {
      type: 'object',
      properties: {
        terminal_id: { type: 'string' },
        lines: { type: 'integer', minimum: 1, maximum: 1000, description: 'Default 80.' }
      },
      required: ['terminal_id'],
      additionalProperties: false
    }
  },
  {
    name: 'run_command',
    description:
      'Type a command into a terminal at its shell prompt and press Enter, then wait until output stops (or the timeout) and return what it printed. Works the same in local and SSH terminals. The user may be asked to approve it first. Do not use it for interactive programs; use send_input for those.',
    inputSchema: {
      type: 'object',
      properties: {
        terminal_id: { type: 'string' },
        command: { type: 'string' },
        timeout_seconds: {
          type: 'integer',
          minimum: 1,
          maximum: 900,
          description: 'How long to wait for output to settle. Default 30.'
        }
      },
      required: ['terminal_id', 'command'],
      additionalProperties: false
    }
  },
  {
    name: 'send_input',
    description:
      'Send raw text and/or keys to a terminal (for prompts, interactive programs, or Ctrl+C to stop something). Text is typed as is; add "Enter" in keys to submit it. Read the terminal afterwards to see the result.',
    inputSchema: {
      type: 'object',
      properties: {
        terminal_id: { type: 'string' },
        text: { type: 'string' },
        keys: { type: 'array', items: { type: 'string', enum: [...SEND_KEYS] } }
      },
      required: ['terminal_id'],
      additionalProperties: false
    }
  },
  {
    name: 'open_terminal',
    description:
      'Open a new local terminal tab and return its id. profile is an optional shell name from shells_for_open_terminal in list_terminals (for example "PowerShell" or "bash").',
    inputSchema: {
      type: 'object',
      properties: {
        profile: { type: 'string' }
      },
      additionalProperties: false
    }
  }
]

export const AI_SYSTEM_PROMPT = `You are the AI assistant built into ShellCraft, a desktop terminal app.
The user's terminals (local shells and SSH sessions) are available to you only through the "shellcraft" tools:
list_terminals, read_terminal, run_command, send_input and open_terminal.
- Start with list_terminals to see what is open, and read_terminal to see context before acting.
- Run commands in the terminal the user means (usually the active one, or the SSH server they name). Never guess on a production server: ask.
- The user may have to approve each command, and may deny it. If denied, do not retry the same thing; explain or ask.
- Keep answers short. Show commands in fenced code blocks. Report what the output actually says.`

export const toolRequestSchema = z.object({
  requestId: z.string().max(64),
  /** The sidebar chat that asked, or null for an external MCP client. */
  chatId: z.string().max(64).nullable(),
  client: z.string().max(100),
  tool: z.enum(TERMINAL_TOOL_NAMES),
  args: z.record(z.string(), z.unknown())
})
export type ToolRequest = z.infer<typeof toolRequestSchema>
