<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useLibraryStore } from '../../stores/library'

const library = useLibraryStore()
const history = library.history!
const filter = ref('')
const selected = ref<Set<string>>(new Set())
const target = ref<string>('__new__')
const newFolderName = ref('Shell history')
const filterInput = ref<HTMLInputElement | null>(null)
const busy = ref(false)
const cancelButton = ref<HTMLButtonElement | null>(null)

const SHOW = 500
const matches = computed(() => {
  const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean)
  return history.entries.filter((e) => words.every((w) => e.command.toLowerCase().includes(w)))
})
const visible = computed(() => matches.value.slice(0, SHOW))
const folderOptions = computed(() =>
  library.folders
    .map((f) => ({ id: f.id, path: library.folderPath(f.id) }))
    .sort((a, b) => a.path.localeCompare(b.path))
)
const sourceText = computed(() => history.sources.map((s) => `${s.shell} (${s.count})`).join(', '))
const allVisibleSelected = computed(
  () => visible.value.length > 0 && visible.value.every((e) => selected.value.has(e.command))
)

function toggle(command: string): void {
  const next = new Set(selected.value)
  if (next.has(command)) next.delete(command)
  else next.add(command)
  selected.value = next
}

function toggleAll(): void {
  const next = new Set(selected.value)
  const select = !allVisibleSelected.value
  for (const e of visible.value) {
    if (select) next.add(e.command)
    else next.delete(e.command)
  }
  selected.value = next
}

async function save(): Promise<void> {
  if (busy.value || selected.value.size === 0) return
  busy.value = true
  try {
    // Keep history order (most recent first).
    const commands = history.entries.map((e) => e.command).filter((c) => selected.value.has(c))
    await library.importCommands(
      commands,
      target.value === '__new__'
        ? { newFolderName: newFolderName.value.trim() || 'Shell history' }
        : { folderId: target.value === '__root__' ? null : target.value }
    )
  } finally {
    busy.value = false
  }
}

function cancel(): void {
  library.history = null
}

onMounted(() => (filterInput.value ?? cancelButton.value)?.focus())
</script>

<template>
  <div class="mt-overlay" @mousedown.self="cancel">
    <form
      class="mt-dialog history"
      role="dialog"
      aria-label="Import from shell history"
      data-testid="history-dialog"
      @submit.prevent="save"
      @keydown.esc.stop="cancel"
    >
      <h2>Import from shell history</h2>
      <p v-if="history.entries.length === 0" class="meta">
        No shell history found. ShellCraft reads bash and zsh history on Linux, and PowerShell (and
        Git Bash) history on Windows.
      </p>
      <template v-else>
        <p class="meta">
          {{ history.entries.length }} distinct commands from {{ sourceText }}, most recent first.
          Pick the ones worth keeping.
        </p>
        <input
          ref="filterInput"
          v-model="filter"
          class="mt-input"
          placeholder="Filter"
          spellcheck="false"
          data-testid="history-filter"
        />
        <div class="list-head">
          <label
            ><input type="checkbox" :checked="allVisibleSelected" @change="toggleAll" /> All
            shown</label
          >
          <span>
            {{ selected.size }} selected
            <template v-if="matches.length > SHOW">
              · showing {{ SHOW }} of {{ matches.length }}</template
            >
          </span>
        </div>
        <ul class="list">
          <li v-for="entry in visible" :key="entry.command">
            <label class="row">
              <input
                type="checkbox"
                :checked="selected.has(entry.command)"
                :data-command="entry.command"
                @change="toggle(entry.command)"
              />
              <code class="row__cmd">{{ entry.command }}</code>
              <span class="row__meta"
                >{{ entry.shell
                }}<template v-if="entry.count > 1"> ×{{ entry.count }}</template></span
              >
            </label>
          </li>
        </ul>
        <div class="mt-row">
          <label class="mt-field">
            Save into
            <select v-model="target" class="mt-select">
              <option value="__new__">New folder...</option>
              <option value="__root__">(Library root)</option>
              <option v-for="f in folderOptions" :key="f.id" :value="f.id">{{ f.path }}</option>
            </select>
          </label>
          <label v-if="target === '__new__'" class="mt-field">
            Folder name
            <input v-model="newFolderName" class="mt-input" maxlength="64" />
          </label>
        </div>
      </template>
      <p v-if="library.error" class="mt-error">{{ library.error }}</p>
      <div class="mt-actions">
        <button ref="cancelButton" type="button" class="mt-btn" @click="cancel">Cancel</button>
        <button
          v-if="history.entries.length"
          type="submit"
          class="mt-btn mt-btn--primary"
          :disabled="busy || selected.size === 0"
          data-testid="history-save"
        >
          Save {{ selected.size || '' }} as commands
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.history {
  width: min(760px, calc((100vw - 48px) / var(--ui-scale)));
}
.meta {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
}
.list-head {
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-muted);
}
.list {
  max-height: calc(46vh / var(--ui-scale));
  margin: 0;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow-y: auto;
  list-style: none;
}
.row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 4px 8px;
  cursor: pointer;
}
.row:hover {
  background: var(--hover);
}
.row__cmd {
  flex: 1;
  font-family: var(--font-mono);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-all;
}
.row__meta {
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}
</style>
