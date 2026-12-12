<script setup lang="ts">
import { Trash2, X } from '@lucide/vue'
import { ref } from 'vue'
import { BADGE_COLORS, type BadgeColor, type Label, type Tag } from '@shared/library'
import { useLibraryStore } from '../../stores/library'
import LibBadge from './LibBadge.vue'

const library = useLibraryStore()
const newName = ref('')
const newColor = ref<BadgeColor>('blue')

async function addLabel(): Promise<void> {
  const name = newName.value.trim()
  if (!name) return
  const saved = await library.saveLabel({ name, color: newColor.value })
  if (saved) newName.value = ''
}

function renameLabel(label: Label, name: string): void {
  const trimmed = name.trim()
  if (trimmed && trimmed !== label.name) void library.saveLabel({ ...label, name: trimmed })
}

function renameTag(tag: Tag, name: string): void {
  const trimmed = name.trim().replace(/^#/, '')
  if (trimmed && trimmed !== tag.name) void library.saveTag({ ...tag, name: trimmed })
}

function close(): void {
  library.labelManagerOpen = false
}
</script>

<template>
  <div class="mt-overlay" @mousedown.self="close">
    <div
      class="mt-dialog manager"
      role="dialog"
      aria-label="Labels and tags"
      data-testid="label-manager"
      @keydown.esc.stop="close"
    >
      <header class="head">
        <h2>Labels and tags</h2>
        <button class="mt-icon-btn" title="Close" @click="close"><X :size="16" /></button>
      </header>
      <p class="intro">
        Labels mark what an item touches (prod, staging, dangerous...). Items labelled
        <b>dangerous</b> ask before running. Tags are free-form keywords.
      </p>

      <h3>Labels</h3>
      <ul class="list">
        <li v-for="label in library.labels" :key="label.id" class="row">
          <LibBadge :name="label.name" :color="label.color" />
          <input
            class="mt-input row__name"
            :value="label.name"
            maxlength="64"
            aria-label="Label name"
            @change="renameLabel(label, ($event.target as HTMLInputElement).value)"
          />
          <select
            class="mt-select row__color"
            :value="label.color"
            aria-label="Colour"
            @change="
              library.saveLabel({
                ...label,
                color: ($event.target as HTMLSelectElement).value as BadgeColor
              })
            "
          >
            <option v-for="c in BADGE_COLORS" :key="c" :value="c">{{ c }}</option>
          </select>
          <button class="mt-icon-btn" title="Delete label" @click="library.deleteLabel(label)">
            <Trash2 :size="13" />
          </button>
        </li>
      </ul>
      <form class="row" @submit.prevent="addLabel">
        <LibBadge :name="newName.trim() || 'new label'" :color="newColor" />
        <input
          v-model="newName"
          class="mt-input row__name"
          maxlength="64"
          placeholder="New label name"
          data-testid="new-label-name"
        />
        <select v-model="newColor" class="mt-select row__color" aria-label="Colour">
          <option v-for="c in BADGE_COLORS" :key="c" :value="c">{{ c }}</option>
        </select>
        <button class="mt-btn" type="submit" :disabled="!newName.trim()">Add</button>
      </form>

      <h3>Tags</h3>
      <p v-if="library.tags.length === 0" class="intro">
        No tags yet. Add them while editing an item.
      </p>
      <ul class="list">
        <li v-for="tag in library.tags" :key="tag.id" class="row">
          <LibBadge kind="tag" :name="tag.name" :color="tag.color" />
          <input
            class="mt-input row__name"
            :value="tag.name"
            maxlength="64"
            aria-label="Tag name"
            @change="renameTag(tag, ($event.target as HTMLInputElement).value)"
          />
          <select
            class="mt-select row__color"
            :value="tag.color"
            aria-label="Colour"
            @change="
              library.saveTag({
                id: tag.id,
                color: ($event.target as HTMLSelectElement).value as BadgeColor
              })
            "
          >
            <option v-for="c in BADGE_COLORS" :key="c" :value="c">{{ c }}</option>
          </select>
          <button class="mt-icon-btn" title="Delete tag" @click="library.deleteTag(tag)">
            <Trash2 :size="13" />
          </button>
        </li>
      </ul>
      <p v-if="library.error" class="mt-error">{{ library.error }}</p>
    </div>
  </div>
</template>

<style scoped>
.manager {
  width: min(520px, calc((100vw - 48px) / var(--ui-scale)));
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
h3 {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.06em;
}
.intro {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.row {
  display: grid;
  grid-template-columns: 110px 1fr 100px auto;
  align-items: center;
  gap: 8px;
}
.row__name,
.row__color {
  padding: 4px 6px;
}
</style>
