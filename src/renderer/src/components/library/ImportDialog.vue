<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { ImportMode, ImportSummary } from '@shared/exchange'
import { useLibraryStore } from '../../stores/library'

const library = useLibraryStore()
const preview = library.importPreview!
const mode = ref<ImportMode>('merge')
const folderName = ref(preview.fileName.replace(/\.[^.]+$/, ''))
const busy = ref(false)
const applyButton = ref<HTMLButtonElement | null>(null)

onMounted(() => applyButton.value?.focus())

const exported = computed(() => {
  const date = new Date(preview.exportedAt)
  return Number.isNaN(date.getTime()) ? preview.exportedAt : date.toLocaleString()
})

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function describe(summary: ImportSummary): string[] {
  const lines = [`${summary.itemsAdded} new`]
  if (summary.itemsUpdated) lines.push(`${summary.itemsUpdated} updated (newer in the file)`)
  if (summary.itemsSkipped) lines.push(`${summary.itemsSkipped} skipped (already up to date)`)
  if (summary.foldersAdded) lines.push(`${plural(summary.foldersAdded, 'folder')} created`)
  if (summary.labelsAdded) lines.push(`${plural(summary.labelsAdded, 'label')} created`)
  return lines
}

async function apply(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await library.applyImport(mode.value, mode.value === 'folder' ? folderName.value : undefined)
  } finally {
    busy.value = false
  }
}

function cancel(): void {
  library.importPreview = null
}
</script>

<template>
  <div class="mt-overlay" @mousedown.self="cancel">
    <form
      class="mt-dialog"
      role="dialog"
      aria-label="Import library"
      data-testid="import-dialog"
      @submit.prevent="apply"
      @keydown.esc.stop="cancel"
    >
      <h2>Import {{ preview.fileName }}</h2>
      <p class="meta">
        {{ plural(preview.items, 'item') }}
        <template v-if="preview.folders"> in {{ plural(preview.folders, 'folder') }}</template
        >, exported {{ exported }}.
      </p>

      <label class="choice" :class="{ 'choice--on': mode === 'merge' }">
        <input v-model="mode" type="radio" value="merge" data-testid="import-merge" />
        <span>
          <b>Merge into my library</b>
          <span class="hint">
            Matches folders and items you already have. Newer copies in the file replace older ones.
          </span>
          <span class="result" data-testid="import-merge-summary">
            {{ describe(preview.merge).join(' · ') }}
          </span>
        </span>
      </label>

      <label class="choice" :class="{ 'choice--on': mode === 'folder' }">
        <input v-model="mode" type="radio" value="folder" data-testid="import-folder" />
        <span>
          <b>Import as a new folder</b>
          <span class="hint">Adds everything as copies, leaving your library untouched.</span>
          <span class="result">{{ describe(preview.folder).join(' · ') }}</span>
          <input
            v-if="mode === 'folder'"
            v-model="folderName"
            class="mt-input"
            maxlength="64"
            aria-label="Folder name"
            data-testid="import-folder-name"
          />
        </span>
      </label>

      <p v-if="library.error" class="mt-error">{{ library.error }}</p>
      <div class="mt-actions">
        <button type="button" class="mt-btn" @click="cancel">Cancel</button>
        <button
          ref="applyButton"
          type="submit"
          class="mt-btn mt-btn--primary"
          :disabled="busy || (mode === 'folder' && !folderName.trim())"
          data-testid="import-apply"
        >
          Import
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.meta {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
}
.choice {
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  cursor: pointer;
}
.choice--on {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.choice > span {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 4px;
}
.hint {
  font-size: 12px;
  color: var(--text-muted);
}
.result {
  font-size: 12px;
  color: var(--ok);
}
</style>
