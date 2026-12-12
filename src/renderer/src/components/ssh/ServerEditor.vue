<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { defaultTagColor } from '@shared/library'
import { AUTH_METHODS, DEFAULT_SSH_PORT, parseQuickConnect } from '@shared/ssh'
import { useLibraryStore } from '../../stores/library'
import { useSshStore, type ServerDraft } from '../../stores/ssh'
import LibBadge from '../library/LibBadge.vue'
import { AUTH_LABELS } from './labels'

const ssh = useSshStore()
const library = useLibraryStore()
const draft = ref<ServerDraft>(JSON.parse(JSON.stringify(ssh.editor)) as ServerDraft)
const tagInput = ref('')
const saving = ref(false)
const notice = ref<string | null>(null)
const hostInput = ref<HTMLInputElement | null>(null)

const folderOptions = computed(() =>
  library.folders
    .map((f) => ({ id: f.id, path: library.folderPath(f.id) }))
    .sort((a, b) => a.path.localeCompare(b.path))
)
const jumpOptions = computed(() =>
  ssh
    .servers()
    .filter((s) => s.id !== draft.value.id)
    .map((s) => ({ id: s.id, label: `${s.title} (${s.preview})` }))
)
const tagSuggestions = computed(() =>
  library.tags.filter(
    (t) => !draft.value.tagNames.some((n) => n.toLowerCase() === t.name.toLowerCase())
  )
)
const portValid = computed(() => {
  const port = Number(draft.value.port)
  return Number.isInteger(port) && port >= 1 && port <= 65_535
})
const valid = computed(
  () =>
    /^[^\s@/\\]+$/.test(draft.value.host.trim()) &&
    /^[^\s@:]+$/.test(draft.value.username.trim()) &&
    portValid.value
)
const secretLabel = computed(() =>
  draft.value.authMethod === 'key' ? 'Key passphrase' : 'Password'
)
const showKeyPath = computed(
  () => draft.value.authMethod === 'key' || draft.value.authMethod === 'auto'
)
const showSecret = computed(() => draft.value.authMethod !== 'agent')

/** Pasting `user@host:port` into Host fills all three fields. */
function onHostBlur(): void {
  const host = draft.value.host.trim()
  if (!/[@:]/.test(host)) return
  const parsed = parseQuickConnect(host)
  if (!parsed) return
  draft.value.host = parsed.host
  if (parsed.port !== DEFAULT_SSH_PORT || !draft.value.port) draft.value.port = parsed.port
  if (parsed.username) draft.value.username = parsed.username
}

async function browseKey(): Promise<void> {
  const path = await ssh.pickKeyFile()
  if (path) {
    draft.value.keyPath = path
    if (draft.value.authMethod === 'auto') draft.value.authMethod = 'key'
  }
}

async function forgetHostKeys(): Promise<void> {
  if (!draft.value.id) return
  const removed = await ssh.forgetHostKeys(draft.value.id)
  notice.value = removed
    ? 'Forgot the trusted host key. You will be asked to confirm it on the next connect.'
    : 'No host key was saved for this server.'
}

function toggleLabel(id: string): void {
  const ids = draft.value.labelIds
  draft.value.labelIds = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
}

function tagColor(name: string) {
  return (
    library.tags.find((t) => t.name.toLowerCase() === name.toLowerCase())?.color ??
    defaultTagColor(name)
  )
}

function addTags(): void {
  for (const name of tagInput.value
    .split(',')
    .map((s) => s.trim().replace(/^#/, ''))
    .filter(Boolean)) {
    if (!draft.value.tagNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
      draft.value.tagNames.push(name.slice(0, 64))
    }
  }
  tagInput.value = ''
}

function onTagKey(event: KeyboardEvent): void {
  if (event.key === 'Enter' || event.key === ',') {
    event.preventDefault()
    addTags()
  } else if (event.key === 'Backspace' && tagInput.value === '') {
    draft.value.tagNames.pop()
  }
}

async function save(connect: boolean): Promise<void> {
  addTags()
  onHostBlur()
  if (!valid.value || saving.value) return
  saving.value = true
  try {
    const id = await ssh.saveServer(draft.value)
    if (!id) return
    ssh.editor = null
    if (connect) ssh.connect(id)
  } finally {
    saving.value = false
  }
}

function cancel(): void {
  ssh.editor = null
}

onMounted(() => hostInput.value?.focus())
</script>

<template>
  <div class="mt-overlay" @mousedown.self="cancel">
    <form
      class="mt-dialog editor"
      role="dialog"
      :aria-label="draft.id ? 'Edit server' : 'New server'"
      data-testid="server-editor"
      @submit.prevent="save(false)"
      @keydown.esc.stop="cancel"
      @keydown.ctrl.enter.prevent="save(false)"
    >
      <h2>{{ draft.id ? 'Edit server' : 'New SSH server' }}</h2>

      <div class="mt-row">
        <label class="mt-field host">
          Host
          <input
            ref="hostInput"
            v-model="draft.host"
            class="mt-input mt-mono"
            placeholder="example.com or user@example.com:2222"
            spellcheck="false"
            data-testid="server-host"
            @blur="onHostBlur"
          />
        </label>
        <label class="mt-field port">
          Port
          <input
            v-model.number="draft.port"
            class="mt-input mt-mono"
            type="number"
            min="1"
            max="65535"
            data-testid="server-port"
          />
        </label>
        <label class="mt-field user">
          User
          <input
            v-model="draft.username"
            class="mt-input mt-mono"
            spellcheck="false"
            data-testid="server-user"
          />
        </label>
      </div>

      <div class="mt-row">
        <label class="mt-field">
          Name
          <input
            v-model="draft.title"
            class="mt-input"
            maxlength="200"
            :placeholder="draft.host || 'Shown in the library and on tabs'"
            data-testid="server-title"
          />
        </label>
        <label class="mt-field">
          Folder
          <select v-model="draft.folderId" class="mt-select">
            <option :value="null">(Library root)</option>
            <option v-for="f in folderOptions" :key="f.id" :value="f.id">{{ f.path }}</option>
          </select>
        </label>
      </div>

      <div class="mt-row">
        <label class="mt-field">
          Sign in with
          <select v-model="draft.authMethod" class="mt-select" data-testid="server-auth">
            <option v-for="m in AUTH_METHODS" :key="m" :value="m">{{ AUTH_LABELS[m] }}</option>
          </select>
        </label>
        <label class="mt-field">
          Jump host (optional)
          <select v-model="draft.jumpServerId" class="mt-select" data-testid="server-jump">
            <option :value="null">(Connect directly)</option>
            <option v-for="j in jumpOptions" :key="j.id" :value="j.id">{{ j.label }}</option>
          </select>
        </label>
      </div>

      <label v-if="showKeyPath" class="mt-field">
        Private key file{{ draft.authMethod === 'auto' ? ' (optional)' : '' }}
        <span class="key">
          <input
            v-model="draft.keyPath"
            class="mt-input mt-mono"
            placeholder="~/.ssh/id_ed25519"
            spellcheck="false"
            data-testid="server-key"
          />
          <button type="button" class="mt-btn" @click="browseKey">Browse...</button>
        </span>
        <span class="hint">Only the path is saved. The key stays in its file.</span>
      </label>

      <div v-if="showSecret" class="mt-field">
        {{ secretLabel }} (optional)
        <template v-if="!ssh.canSaveSecrets">
          <span class="hint">
            No system keyring is available, so passwords aren't saved. ShellCraft asks for it in the
            terminal when you connect.
          </span>
        </template>
        <template v-else-if="draft.hasSavedSecret && draft.secretAction === 'keep'">
          <span class="saved">
            Saved (encrypted with your system keyring)
            <button type="button" class="link" @click="draft.secretAction = 'set'">Change</button>
            <button
              type="button"
              class="link"
              data-testid="server-forget-secret"
              @click="draft.secretAction = 'clear'"
            >
              Forget
            </button>
          </span>
        </template>
        <template v-else-if="draft.secretAction === 'clear'">
          <span class="saved">
            Will be forgotten when you save.
            <button type="button" class="link" @click="draft.secretAction = 'keep'">Undo</button>
          </span>
        </template>
        <template v-else>
          <input
            v-model="draft.secret"
            class="mt-input"
            type="password"
            autocomplete="off"
            placeholder="Leave empty to be asked when connecting"
            data-testid="server-secret"
            @input="draft.secretAction = draft.secret ? 'set' : 'keep'"
          />
          <span class="hint">Encrypted with your system keyring. Never shown again.</span>
        </template>
      </div>

      <div class="mt-row">
        <label class="mt-field">
          Start in folder (optional)
          <input
            v-model="draft.defaultDir"
            class="mt-input mt-mono"
            placeholder="~/app"
            spellcheck="false"
          />
        </label>
        <label class="mt-field">
          Run after login (optional)
          <input
            v-model="draft.startupCommand"
            class="mt-input mt-mono"
            placeholder="tmux attach || tmux"
            spellcheck="false"
          />
        </label>
      </div>

      <label class="mt-field">
        Notes (optional)
        <textarea v-model="draft.description" class="mt-textarea" rows="2" />
      </label>

      <div class="mt-field">
        Labels
        <div class="chips">
          <button
            v-for="label in library.labels"
            :key="label.id"
            type="button"
            class="chip"
            :aria-pressed="draft.labelIds.includes(label.id)"
            @click="toggleLabel(label.id)"
          >
            <LibBadge
              :name="label.name"
              :color="label.color"
              :active="draft.labelIds.includes(label.id)"
            />
          </button>
        </div>
        <span class="hint">The first label colours the server's tabs.</span>
      </div>

      <div class="mt-field">
        Tags (optional)
        <div class="tags mt-input">
          <LibBadge
            v-for="(name, i) in draft.tagNames"
            :key="name"
            kind="tag"
            :name="name"
            :color="tagColor(name)"
            removable
            @remove="draft.tagNames.splice(i, 1)"
          />
          <input
            v-model="tagInput"
            class="tags__input"
            list="mt-server-tag-suggestions"
            placeholder="Add tag, press Enter"
            @keydown="onTagKey"
            @blur="addTags"
          />
          <datalist id="mt-server-tag-suggestions">
            <option v-for="t in tagSuggestions" :key="t.id" :value="t.name" />
          </datalist>
        </div>
      </div>

      <div class="row-end">
        <label class="fav">
          <input v-model="draft.isFavorite" type="checkbox" /> Favourite (shown first)
        </label>
        <button v-if="draft.id" type="button" class="link" @click="forgetHostKeys">
          Forget trusted host key
        </button>
      </div>

      <p v-if="notice" class="hint">{{ notice }}</p>
      <p v-if="ssh.error" class="mt-error">{{ ssh.error }}</p>

      <div class="mt-actions">
        <button type="button" class="mt-btn" @click="cancel">Cancel</button>
        <button
          type="button"
          class="mt-btn"
          :disabled="!valid || saving"
          data-testid="server-save-connect"
          @click="save(true)"
        >
          Save and connect
        </button>
        <button
          type="submit"
          class="mt-btn mt-btn--primary"
          :disabled="!valid || saving"
          data-testid="server-save"
          title="Ctrl+Enter"
        >
          Save
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.editor {
  width: min(680px, calc((100vw - 48px) / var(--ui-scale)));
  max-height: calc((100vh - 48px) / var(--ui-scale));
  overflow-y: auto;
}
.host {
  flex: 2;
}
.port {
  flex: 0 0 90px;
}
.user {
  flex: 1;
}
.key {
  display: flex;
  gap: 6px;
}
.key .mt-input {
  flex: 1;
}
.hint {
  font-size: 11px;
  color: var(--text-muted);
}
.saved {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.chip {
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
}
.link {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
.tags__input {
  flex: 1;
  min-width: 120px;
  border: none;
  background: transparent;
  color: var(--text);
  font: inherit;
  outline: none;
}
.row-end {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.fav {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
</style>
