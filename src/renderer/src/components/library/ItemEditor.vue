<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { defaultTagColor, SCRIPT_LANGUAGES, TEXT_ITEM_KINDS, type ItemKind } from '@shared/library'
import { findPlaceholders } from '@shared/placeholders'
import { useLibraryStore, type ItemDraft } from '../../stores/library'
import { useWorkspaceStore } from '../../stores/workspaces'
import LibBadge from './LibBadge.vue'

const library = useLibraryStore()
const workspaces = useWorkspaceStore()
const draft = ref<ItemDraft>(JSON.parse(JSON.stringify(library.editor)) as ItemDraft)
const tagInput = ref('')
const saving = ref(false)
const titleInput = ref<HTMLInputElement | null>(null)

const PLACEHOLDER_EXAMPLE = '{{name}} or {{name:default}}'

const KIND_HELP: Record<ItemKind, string> = {
  command: 'Runs in the current tab',
  snippet: 'Pasted without pressing Enter',
  script: 'Runs in a new tab of its shell',
  server: 'An SSH server'
}

const folderOptions = computed(() =>
  library.folders
    .map((f) => ({ id: f.id, path: library.folderPath(f.id) }))
    .sort((a, b) => a.path.localeCompare(b.path))
)
const placeholders = computed(() => findPlaceholders(draft.value.body))
const tagSuggestions = computed(() =>
  library.tags.filter(
    (t) => !draft.value.tagNames.some((n) => n.toLowerCase() === t.name.toLowerCase())
  )
)
const valid = computed(() => draft.value.title.trim() !== '' && draft.value.body.trim() !== '')

function defaultLanguage() {
  const preferred = workspaces.profiles.find((p) => p.isDefault)?.id
  return SCRIPT_LANGUAGES.find((l) => l === preferred) ?? SCRIPT_LANGUAGES[0]
}

function setKind(kind: ItemKind): void {
  draft.value.kind = kind
  if (kind === 'script' && !draft.value.language) draft.value.language = defaultLanguage()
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
  const names = tagInput.value
    .split(',')
    .map((s) => s.trim().replace(/^#/, ''))
    .filter(Boolean)
  for (const name of names) {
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

async function save(): Promise<void> {
  addTags()
  if (!valid.value || saving.value) return
  saving.value = true
  try {
    if (await library.saveItem(draft.value)) library.editor = null
  } finally {
    saving.value = false
  }
}

function cancel(): void {
  library.editor = null
}

onMounted(() => {
  if (draft.value.kind === 'script' && !draft.value.language) {
    draft.value.language = defaultLanguage()
  }
  titleInput.value?.focus()
})
</script>

<template>
  <div class="mt-overlay" @mousedown.self="cancel">
    <form
      class="mt-dialog editor"
      role="dialog"
      :aria-label="draft.id ? 'Edit item' : 'New item'"
      data-testid="item-editor"
      @submit.prevent="save"
      @keydown.esc.stop="cancel"
      @keydown.ctrl.enter.prevent="save"
    >
      <h2>{{ draft.id ? 'Edit item' : 'Save to library' }}</h2>

      <div class="kinds" role="radiogroup" aria-label="Type">
        <button
          v-for="kind in TEXT_ITEM_KINDS"
          :key="kind"
          type="button"
          role="radio"
          class="kinds__btn"
          :class="{ 'kinds__btn--on': draft.kind === kind }"
          :aria-checked="draft.kind === kind"
          :data-kind="kind"
          @click="setKind(kind)"
        >
          {{ kind }}
        </button>
        <span class="kinds__help">{{ KIND_HELP[draft.kind] }}</span>
      </div>

      <div class="mt-row">
        <label class="mt-field">
          Title
          <input
            ref="titleInput"
            v-model="draft.title"
            class="mt-input"
            maxlength="200"
            data-testid="item-title"
          />
        </label>
        <label class="mt-field">
          Folder
          <select v-model="draft.folderId" class="mt-select" data-testid="item-folder">
            <option :value="null">(Library root)</option>
            <option v-for="f in folderOptions" :key="f.id" :value="f.id">{{ f.path }}</option>
          </select>
        </label>
        <label v-if="draft.kind === 'script'" class="mt-field lang">
          Shell
          <select v-model="draft.language" class="mt-select" data-testid="item-language">
            <option v-for="lang in SCRIPT_LANGUAGES" :key="lang" :value="lang">{{ lang }}</option>
          </select>
        </label>
      </div>

      <label class="mt-field">
        {{ draft.kind === 'script' ? 'Script' : draft.kind === 'snippet' ? 'Snippet' : 'Command' }}
        <textarea
          v-model="draft.body"
          class="mt-textarea mt-mono body"
          spellcheck="false"
          :rows="draft.kind === 'script' ? 10 : 3"
          data-testid="item-body"
        />
        <span class="hint">
          Use <code>{{ PLACEHOLDER_EXAMPLE }}</code> for values you fill in when running.
          <template v-if="placeholders.length">
            Found: {{ placeholders.map((p) => p.name).join(', ') }}
          </template>
        </span>
      </label>

      <label class="mt-field">
        Description (optional)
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
          <button type="button" class="link" @click="library.labelManagerOpen = true">
            Manage...
          </button>
        </div>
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
            list="mt-tag-suggestions"
            placeholder="Add tag, press Enter"
            data-testid="item-tags"
            @keydown="onTagKey"
            @blur="addTags"
          />
          <datalist id="mt-tag-suggestions">
            <option v-for="t in tagSuggestions" :key="t.id" :value="t.name" />
          </datalist>
        </div>
      </div>

      <label class="fav">
        <input v-model="draft.isFavorite" type="checkbox" /> Favourite (shown first)
      </label>

      <p v-if="library.error" class="mt-error">{{ library.error }}</p>

      <div class="mt-actions">
        <button type="button" class="mt-btn" @click="cancel">Cancel</button>
        <button
          type="submit"
          class="mt-btn mt-btn--primary"
          :disabled="!valid || saving"
          data-testid="item-save"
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
  width: min(680px, calc(100vw - 48px));
}
.kinds {
  display: flex;
  align-items: center;
  gap: 4px;
}
.kinds__btn {
  padding: 4px 12px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  text-transform: capitalize;
  cursor: pointer;
}
.kinds__btn--on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text);
}
.kinds__help {
  margin-left: 8px;
  font-size: 12px;
  color: var(--text-muted);
}
.lang {
  flex: 0 0 120px;
}
.body {
  min-height: 60px;
  white-space: pre;
}
.hint {
  font-size: 11px;
}
.hint code {
  font-family: var(--font-mono);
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
.fav {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
</style>
