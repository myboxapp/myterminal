import { randomBytes } from 'node:crypto'
import {
  AGENT_LABELS,
  aiConnectionInputSchema,
  aiSettingsSchema,
  type AiConnection,
  type AiConnectionInput,
  type AiSettings
} from '@shared/ai'
import { UserFacingError } from '../errors'
import { newId, type LibraryRepository, type SealedSecret } from '../library/repository'

/**
 * AI settings live in the library database (encrypted with it when a master
 * password is set). API keys go in the `secrets` table, sealed like SSH
 * passwords, so setting or removing the master password re-encrypts them too.
 */

const SETTINGS_KEY = 'ai.settings'
const KEY_PREFIX = 'aikey_'
const MCP_TOKEN_ID = 'aimcp_token'

export interface Sealer {
  canSaveSecrets(): boolean
  seal(text: string): Promise<SealedSecret | null>
  unseal(sealed: SealedSecret | null): Promise<string | null>
}

/** First run: one connection per supported CLI, and a local Ollama. */
export function defaultSettings(): AiSettings {
  const cli = (kind: 'claude-code' | 'codex' | 'antigravity' | 'gemini'): AiConnection => ({
    id: `cli-${kind}`,
    name: AGENT_LABELS[kind],
    kind,
    executable: '',
    model: '',
    effort: '',
    baseUrl: '',
    hasApiKey: false
  })
  return {
    connections: [
      cli('claude-code'),
      cli('codex'),
      cli('antigravity'),
      cli('gemini'),
      {
        id: 'api-ollama',
        name: 'Ollama (local)',
        kind: 'openai',
        executable: '',
        model: 'qwen3',
        effort: '',
        baseUrl: 'http://127.0.0.1:11434/v1',
        hasApiKey: false
      }
    ],
    defaultConnectionId: null,
    approval: 'ask',
    externalMcp: false
  }
}

export class AiSettingsStore {
  constructor(
    private readonly repo: () => LibraryRepository,
    private readonly sealer: Sealer
  ) {}

  load(): AiSettings {
    const raw = this.repo().getSetting(SETTINGS_KEY)
    if (!raw) return defaultSettings()
    try {
      const parsed = aiSettingsSchema.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : defaultSettings()
    } catch {
      return defaultSettings()
    }
  }

  private save(settings: AiSettings): AiSettings {
    const valid = aiSettingsSchema.parse(settings)
    this.repo().setSetting(SETTINGS_KEY, JSON.stringify(valid))
    return valid
  }

  update(patch: Partial<Omit<AiSettings, 'connections'>>): AiSettings {
    const settings = this.load()
    const next = { ...settings }
    if (patch.approval !== undefined) next.approval = patch.approval
    if (patch.externalMcp !== undefined) next.externalMcp = patch.externalMcp
    if (patch.defaultConnectionId !== undefined) {
      next.defaultConnectionId =
        patch.defaultConnectionId &&
        settings.connections.some((c) => c.id === patch.defaultConnectionId)
          ? patch.defaultConnectionId
          : null
    }
    return this.save(next)
  }

  async saveConnection(input: AiConnectionInput): Promise<AiSettings> {
    const data = aiConnectionInputSchema.parse(input)
    if (data.kind === 'openai' && !data.baseUrl) {
      throw new UserFacingError('Enter the endpoint URL (for example http://127.0.0.1:11434/v1).')
    }
    const settings = this.load()
    const id = data.id ?? newId('ai')
    const existing = settings.connections.find((c) => c.id === id)
    let hasApiKey = existing?.hasApiKey ?? false
    if (data.apiKey === null || (data.apiKey !== undefined && !data.apiKey.trim())) {
      this.repo().deleteSecret(KEY_PREFIX + id)
      hasApiKey = false
    } else if (data.apiKey !== undefined) {
      const sealed = await this.sealer.seal(data.apiKey.trim())
      if (!sealed) {
        throw new UserFacingError(
          'API keys cannot be saved: no system keyring is available. Set a master password first.'
        )
      }
      this.repo().putSecret(KEY_PREFIX + id, sealed)
      hasApiKey = true
    }
    const connection: AiConnection = {
      id,
      name: data.name,
      kind: data.kind,
      executable: data.kind === 'openai' ? '' : data.executable,
      model: data.model,
      effort: data.effort,
      baseUrl: data.kind === 'openai' ? data.baseUrl : '',
      hasApiKey: data.kind === 'openai' && hasApiKey
    }
    const connections = existing
      ? settings.connections.map((c) => (c.id === id ? connection : c))
      : [...settings.connections, connection]
    return this.save({ ...settings, connections })
  }

  deleteConnection(id: string): AiSettings {
    const settings = this.load()
    this.repo().deleteSecret(KEY_PREFIX + id)
    return this.save({
      ...settings,
      connections: settings.connections.filter((c) => c.id !== id),
      defaultConnectionId: settings.defaultConnectionId === id ? null : settings.defaultConnectionId
    })
  }

  connection(id: string): AiConnection | null {
    return this.load().connections.find((c) => c.id === id) ?? null
  }

  apiKey(id: string): Promise<string | null> {
    return this.sealer.unseal(this.repo().getSecret(KEY_PREFIX + id))
  }

  /**
   * The token external MCP clients use. Saved (sealed) so pasted client configs
   * keep working after a restart; `persistent: false` when it can't be saved.
   */
  async mcpToken(): Promise<{ token: string; persistent: boolean }> {
    const saved = await this.sealer.unseal(this.repo().getSecret(MCP_TOKEN_ID))
    if (saved) return { token: saved, persistent: true }
    const token = randomBytes(24).toString('base64url')
    const sealed = await this.sealer.seal(token)
    if (sealed) this.repo().putSecret(MCP_TOKEN_ID, sealed)
    return { token, persistent: !!sealed }
  }
}
