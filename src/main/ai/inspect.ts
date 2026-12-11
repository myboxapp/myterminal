import { homedir } from 'node:os'
import { CLI_AGENTS, type AiConnection, type AiInspect, type AiModel } from '@shared/ai'
import { acpCatalog } from './agents/acp'
import { claudeFeatures } from './agents/claude-code'
import { codexAccount, codexModels, startCodex } from './agents/codex'
import { OPENAI_EFFORTS, openAiModels } from './agents/openai'
import { capture, stderrSummary } from './agents/process'

/**
 * Finds out what a connection can do without sending a prompt: where the CLI is,
 * its version, whether it is signed in, and which models and thinking levels it
 * offers. Shown in the AI panel so the user can pick a model and see problems early.
 */

const helpCache = new Map<string, Promise<string>>()

async function helpText(executable: string, env: NodeJS.ProcessEnv): Promise<string> {
  let cached = helpCache.get(executable)
  if (!cached) {
    cached = capture(executable, ['--help'], { cwd: homedir(), env }).then(
      (r) => r.stdout + r.stderr
    )
    cached.catch(() => helpCache.delete(executable))
    helpCache.set(executable, cached)
  }
  return cached
}

/** Arguments that start an ACP agent; older Gemini CLIs only know `--experimental-acp`. */
export async function acpArgs(
  kind: 'antigravity' | 'gemini',
  executable: string,
  env: NodeJS.ProcessEnv
): Promise<string[]> {
  if (kind === 'antigravity') return ['acp', '--stdio']
  const help = await helpText(executable, env).catch(() => '')
  return /--acp\b/.test(help) || !help.includes('--experimental-acp')
    ? ['--acp']
    : ['--experimental-acp']
}

async function version(executable: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  try {
    const result = await capture(executable, ['--version'], { cwd: homedir(), env })
    const match = /\d+\.\d+[\w.-]*/.exec(result.stdout + ' ' + result.stderr)
    return match?.[0] ?? null
  } catch {
    return null
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const CLAUDE_NAMES: Record<string, string> = {
  fable: 'Fable (latest)',
  opus: 'Opus (latest)',
  sonnet: 'Sonnet (latest)',
  haiku: 'Haiku (latest)'
}

/** Claude Code models: the aliases `claude --help` names (it has no model list command). */
export function claudeModels(aliases: string[], efforts: string[]): AiModel[] {
  return aliases.map((alias) => ({
    id: alias,
    name: CLAUDE_NAMES[alias] ?? alias,
    isDefault: false,
    efforts
  }))
}

export interface InspectInput {
  connection: AiConnection
  executable: string | null
  apiKey: string | null
  env: NodeJS.ProcessEnv
}

export async function inspectConnection(input: InspectInput): Promise<AiInspect> {
  const { connection, executable, apiKey, env } = input
  const result: AiInspect = {
    connectionId: connection.id,
    path: executable,
    version: null,
    signedIn: null,
    account: null,
    models: [],
    error: null,
    loginCommand: connection.kind === 'openai' ? null : CLI_AGENTS[connection.kind].login,
    checkedAt: Date.now()
  }

  if (connection.kind === 'openai') {
    try {
      result.models = await openAiModels(connection.baseUrl, apiKey)
      result.signedIn = true
    } catch (error) {
      result.error = `Could not list models from ${connection.baseUrl}: ${message(error)}`
      // The endpoint may still accept a typed model name.
      if (connection.model) {
        result.models = [
          {
            id: connection.model,
            name: connection.model,
            isDefault: false,
            efforts: OPENAI_EFFORTS
          }
        ]
      }
    }
    return result
  }

  const info = CLI_AGENTS[connection.kind]
  if (!executable) {
    result.error = `${info.label} was not found. Install it (${info.install}) or set its path in AI settings.`
    return result
  }

  try {
    switch (connection.kind) {
      case 'claude-code': {
        const features = await claudeFeatures(executable, env)
        result.version = features.version
        result.models = claudeModels(features.aliases, features.efforts)
        try {
          const auth = await capture(executable, ['auth', 'status', '--json'], {
            cwd: homedir(),
            env
          })
          const parsed = JSON.parse(auth.stdout) as {
            loggedIn?: boolean
            email?: string
            authMethod?: string
            subscriptionType?: string
          }
          result.signedIn = !!parsed.loggedIn
          if (parsed.loggedIn) {
            result.account =
              parsed.email ?? parsed.subscriptionType ?? parsed.authMethod ?? 'signed in'
          } else if (env.ANTHROPIC_API_KEY) {
            result.signedIn = true
            result.account = 'ANTHROPIC_API_KEY'
          }
        } catch {
          // Older versions have no `auth status`; the first message will tell.
        }
        break
      }
      case 'codex': {
        result.version = await version(executable, env)
        const rpc = await startCodex(executable, { cwd: homedir(), env })
        try {
          const [account, models] = await Promise.all([codexAccount(rpc), codexModels(rpc)])
          result.signedIn = account.signedIn
          result.account = account.account
          result.models = models
        } finally {
          rpc.kill()
        }
        break
      }
      case 'antigravity':
      case 'gemini': {
        result.version = await version(executable, env)
        const args = await acpArgs(connection.kind, executable, env)
        try {
          result.models = await acpCatalog(info.label, executable, args, env)
          result.signedIn = true
        } catch (error) {
          const text = message(error)
          if (/sign|auth|log ?in|credential|api key/i.test(text)) result.signedIn = false
          throw error
        }
        break
      }
    }
  } catch (error) {
    const text = stderrSummary(message(error)) || message(error)
    result.error =
      result.signedIn === false ? text : `${info.label} at ${executable} failed: ${text}`
  }
  if (result.signedIn === false && !result.error) {
    result.error = `${info.label} is not signed in. Run "${info.login}" in a terminal, then check again.`
  }
  return result
}
