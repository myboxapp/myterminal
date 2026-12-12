<script setup lang="ts">
import { Copy, Pencil, Plus, RefreshCw, SquareTerminal, Star, Trash2 } from '@lucide/vue'
import { computed, ref } from 'vue'
import {
  AGENT_KINDS,
  AGENT_LABELS,
  CLI_AGENTS,
  OPENAI_PRESETS,
  type AgentKind,
  type AiConnection,
  type ApprovalMode
} from '@shared/ai'
import { useAiStore } from '../../stores/ai'
import { useWorkspaceStore } from '../../stores/workspaces'

const ai = useAiStore()
const workspaces = useWorkspaceStore()

interface Form {
  id?: string
  name: string
  kind: AgentKind
  executable: string
  model: string
  effort: string
  baseUrl: string
  apiKey: string
  hasApiKey: boolean
  clearKey: boolean
}

const form = ref<Form | null>(null)
const error = ref<string | null>(null)
const busy = ref(false)
const showToken = ref(false)

const approvalOptions: { value: ApprovalMode; label: string; hint: string }[] = [
  {
    value: 'ask',
    label: 'Ask first',
    hint: 'Reading terminals is free; commands and keystrokes need your OK.'
  },
  {
    value: 'auto',
    label: 'Run without asking',
    hint: 'The AI runs commands on its own. Only for trusted work.'
  },
  {
    value: 'readOnly',
    label: 'Read only',
    hint: 'The AI can read terminals but never type into them.'
  }
]

const external = computed(() => ai.status?.external ?? null)
const snippets = computed(() => {
  const ext = external.value
  if (!ext) return []
  return [
    {
      name: 'Claude Code',
      text: `claude mcp add --transport http shellcraft ${ext.url} --header "Authorization: Bearer ${ext.token}"`
    },
    {
      name: 'Codex (~/.codex/config.toml)',
      text: `[mcp_servers.shellcraft]\nurl = "${ext.url}"\nhttp_headers = { Authorization = "Bearer ${ext.token}" }`
    },
    {
      name: 'Other clients (JSON)',
      text: JSON.stringify(
        {
          mcpServers: {
            shellcraft: {
              type: 'http',
              url: ext.url,
              headers: { Authorization: `Bearer ${ext.token}` }
            }
          }
        },
        null,
        2
      )
    }
  ]
})

function detectedPath(c: AiConnection): string | null | undefined {
  if (c.kind === 'openai') return undefined
  if (c.executable) return c.executable
  return ai.status?.detected.find((d) => d.kind === c.kind)?.path ?? null
}

function edit(c?: AiConnection): void {
  error.value = null
  form.value = c
    ? { ...c, apiKey: '', clearKey: false }
    : {
        name: '',
        kind: 'openai',
        executable: '',
        model: OPENAI_PRESETS[0]?.model ?? '',
        effort: '',
        baseUrl: OPENAI_PRESETS[0]?.baseUrl ?? '',
        apiKey: '',
        hasApiKey: false,
        clearKey: false
      }
}

function applyPreset(event: Event): void {
  const preset = OPENAI_PRESETS.find((p) => p.name === (event.target as HTMLSelectElement).value)
  if (!preset || !form.value) return
  form.value.baseUrl = preset.baseUrl
  form.value.model = preset.model
  if (!form.value.name) form.value.name = preset.name
}

async function save(): Promise<void> {
  const f = form.value
  if (!f) return
  busy.value = true
  error.value = await ai.saveConnection({
    ...(f.id ? { id: f.id } : {}),
    name: f.name.trim() || AGENT_LABELS[f.kind],
    kind: f.kind,
    executable: f.executable,
    model: f.model,
    effort: f.effort,
    baseUrl: f.kind === 'openai' ? f.baseUrl.trim() : '',
    ...(f.apiKey.trim() ? { apiKey: f.apiKey.trim() } : f.clearKey ? { apiKey: null } : {})
  })
  busy.value = false
  if (!error.value) form.value = null
}

async function remove(c: AiConnection): Promise<void> {
  error.value = await ai.deleteConnection(c.id)
}

async function setApproval(mode: ApprovalMode): Promise<void> {
  error.value = await ai.updateSettings({ approval: mode })
}

async function setExternal(event: Event): Promise<void> {
  error.value = await ai.updateSettings({ externalMcp: (event.target as HTMLInputElement).checked })
}

async function makeDefault(c: AiConnection): Promise<void> {
  error.value = await ai.updateSettings({ defaultConnectionId: c.id })
}

/** Opens a terminal tab running the CLI's sign-in (or install) command. */
function openInTerminal(command: string): void {
  workspaces.newTab(undefined, null, command)
  ai.settingsOpen = false
}

function copy(text: string): void {
  void window.api.clipboard.writeText(text)
}
</script>

<template>
  <div class="mt-overlay" @mousedown.self="ai.settingsOpen = false">
    <div
      class="mt-dialog settings"
      role="dialog"
      aria-label="AI settings"
      data-testid="ai-settings-dialog"
      @keydown.esc.stop="form ? (form = null) : (ai.settingsOpen = false)"
    >
      <h2>AI assistant</h2>

      <section v-if="!form">
        <h3>Permissions</h3>
        <label v-for="option in approvalOptions" :key="option.value" class="radio">
          <input
            type="radio"
            name="approval"
            :checked="ai.approval === option.value"
            :data-testid="`ai-approval-${option.value}`"
            @change="setApproval(option.value)"
          />
          <span>
            <strong>{{ option.label }}</strong>
            <span class="hint">{{ option.hint }}</span>
          </span>
        </label>
      </section>

      <section v-if="!form">
        <div class="section-head">
          <h3>Connections</h3>
          <button class="mt-icon-btn" title="Look for installed CLIs again" @click="ai.detect()">
            <RefreshCw :size="13" />
          </button>
          <button class="mt-btn small" data-testid="ai-add-connection" @click="edit()">
            <Plus :size="13" /> Add
          </button>
        </div>
        <ul class="conns">
          <li v-for="c in ai.connections" :key="c.id" class="conn" data-testid="ai-connection-row">
            <div class="conn__main">
              <span class="conn__name">
                {{ c.name }}
                <Star
                  v-if="ai.status?.settings.defaultConnectionId === c.id"
                  :size="11"
                  class="star"
                />
              </span>
              <span class="conn__meta">
                {{ AGENT_LABELS[c.kind] }}<template v-if="c.model"> · {{ c.model }}</template>
                <template v-if="c.kind === 'openai'"> · {{ c.baseUrl }}</template>
              </span>
              <span v-if="detectedPath(c) === null" class="conn__missing">
                Not found.
                <template v-if="c.kind !== 'openai'">
                  Install: <code>{{ CLI_AGENTS[c.kind].install }}</code>
                </template>
              </span>
              <span v-else-if="detectedPath(c)" class="conn__path" :title="detectedPath(c) ?? ''">
                {{ detectedPath(c) }}
              </span>
            </div>
            <button
              v-if="c.kind !== 'openai' && detectedPath(c)"
              class="mt-icon-btn"
              :title="`Sign in: run ${CLI_AGENTS[c.kind].login} in a new terminal`"
              @click="openInTerminal(CLI_AGENTS[c.kind].login)"
            >
              <SquareTerminal :size="13" />
            </button>
            <button class="mt-icon-btn" title="Use by default" @click="makeDefault(c)">
              <Star :size="13" />
            </button>
            <button class="mt-icon-btn" title="Edit" @click="edit(c)">
              <Pencil :size="13" />
            </button>
            <button class="mt-icon-btn" title="Delete" @click="remove(c)">
              <Trash2 :size="13" />
            </button>
          </li>
        </ul>
        <p class="hint">
          CLI connections use the login you already have in that CLI (sign in once in a terminal).
          ShellCraft adds no account or service of its own.
        </p>
      </section>

      <section v-if="!form">
        <h3>External AI clients (MCP)</h3>
        <label class="check">
          <input
            type="checkbox"
            :checked="ai.status?.settings.externalMcp"
            data-testid="ai-external"
            @change="setExternal"
          />
          Let AI tools running outside ShellCraft (Claude Code, Codex... in any terminal) use these
          terminals
        </label>
        <template v-if="external">
          <p class="hint">
            Endpoint <code>{{ external.url }}</code> (this computer only). Commands still follow the
            permission setting above.
            <template v-if="!external.persistent">
              The token changes when ShellCraft restarts (no keyring to save it).
            </template>
          </p>
          <div v-for="s in snippets" :key="s.name" class="snippet">
            <div class="snippet__head">
              <span>{{ s.name }}</span>
              <button class="mt-icon-btn" title="Copy" @click="copy(s.text)">
                <Copy :size="12" />
              </button>
            </div>
            <pre>{{ showToken ? s.text : s.text.replaceAll(external.token, '••••••••') }}</pre>
          </div>
          <label class="check small-text">
            <input v-model="showToken" type="checkbox" /> Show token
          </label>
        </template>
      </section>

      <form v-if="form" class="edit" @submit.prevent="save">
        <div class="mt-row">
          <label class="mt-field">
            Type
            <select
              v-model="form.kind"
              class="mt-select"
              :disabled="!!form.id"
              data-testid="ai-kind"
            >
              <option v-for="kind in AGENT_KINDS" :key="kind" :value="kind">
                {{ AGENT_LABELS[kind] }}
              </option>
            </select>
          </label>
          <label class="mt-field">
            Name
            <input
              v-model="form.name"
              class="mt-input"
              maxlength="64"
              :placeholder="AGENT_LABELS[form.kind]"
              data-testid="ai-name"
            />
          </label>
        </div>
        <template v-if="form.kind === 'openai'">
          <label class="mt-field">
            Preset
            <select class="mt-select" @change="applyPreset">
              <option value="">Choose...</option>
              <option v-for="p in OPENAI_PRESETS" :key="p.name" :value="p.name">
                {{ p.name }}
              </option>
            </select>
          </label>
          <label class="mt-field">
            Endpoint URL
            <input
              v-model="form.baseUrl"
              class="mt-input mt-mono"
              placeholder="http://127.0.0.1:11434/v1"
              data-testid="ai-base-url"
            />
          </label>
          <label class="mt-field">
            API key
            <input
              v-model="form.apiKey"
              class="mt-input"
              type="password"
              autocomplete="off"
              :placeholder="
                form.hasApiKey
                  ? 'Saved (leave empty to keep)'
                  : 'Not needed for Ollama or LM Studio'
              "
              data-testid="ai-api-key"
            />
          </label>
          <label v-if="form.hasApiKey" class="check small-text">
            <input v-model="form.clearKey" type="checkbox" /> Remove the saved key
          </label>
          <p v-if="!ai.status?.canSaveSecrets" class="warn">
            API keys can't be saved: no system keyring. Set a master password to save them.
          </p>
        </template>
        <template v-else>
          <label class="mt-field">
            Path to {{ CLI_AGENTS[form.kind].command }}
            <input
              v-model="form.executable"
              class="mt-input mt-mono"
              :placeholder="`Blank: find ${CLI_AGENTS[form.kind].command} automatically`"
            />
          </label>
          <p class="hint">
            Sign in once with <code>{{ CLI_AGENTS[form.kind].login }}</code> in a terminal.
          </p>
        </template>
        <label class="mt-field">
          Model
          <input
            v-model="form.model"
            class="mt-input mt-mono"
            :placeholder="
              form.kind === 'openai' ? 'Model name, e.g. qwen3' : 'Blank: the CLI\'s default'
            "
            data-testid="ai-model"
          />
        </label>
        <div class="mt-actions">
          <button type="button" class="mt-btn" @click="form = null">Back</button>
          <button
            type="submit"
            class="mt-btn mt-btn--primary"
            :disabled="busy"
            data-testid="ai-save"
          >
            Save
          </button>
        </div>
      </form>

      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div v-if="!form" class="mt-actions">
        <button class="mt-btn" @click="ai.settingsOpen = false">Close</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings {
  width: min(620px, calc((100vw - 48px) / var(--ui-scale)));
}
section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
h3 {
  margin: 0;
  font-size: 13px;
}
.section-head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.section-head h3 {
  flex: 1;
}
.small {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  font-size: 12px;
}
.radio,
.check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
}
.radio > span {
  display: flex;
  flex-direction: column;
}
.hint {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
}
.small-text {
  font-size: 11px;
}
.conns {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.conn {
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg);
}
.conn__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.conn__name {
  font-weight: 600;
}
.star {
  color: var(--warn);
}
.conn__meta,
.conn__path {
  overflow: hidden;
  font-size: 11px;
  color: var(--text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.conn__missing,
.warn {
  margin: 0;
  font-size: 11px;
  color: var(--warn);
}
code {
  font-family: var(--font-mono);
  font-size: 11px;
}
.snippet {
  border: 1px solid var(--border);
  border-radius: 5px;
  background: var(--bg);
}
.snippet__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 4px 2px 8px;
  border-bottom: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-muted);
}
.snippet pre {
  margin: 0;
  padding: 6px 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
}
.edit {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.error {
  margin: 0;
  font-size: 12px;
  color: var(--danger);
}
</style>
