<script setup lang="ts">
import { Braces, FileCode, Server, Sparkles, SquareTerminal, Star, Workflow } from '@lucide/vue'
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue'
import type { ItemSummary } from '@shared/library'
import { useLibraryStore, type RunMode } from '../../stores/library'
import LibBadge from './LibBadge.vue'

const library = useLibraryStore()
const text = ref('')
const results = shallowRef<ItemSummary[]>([])
const selected = ref(0)
const input = ref<HTMLInputElement | null>(null)
const list = ref<HTMLElement | null>(null)

const KIND_ICON = {
  command: SquareTerminal,
  snippet: Braces,
  script: FileCode,
  server: Server,
  prompt: Sparkles
} as const
const current = computed(() => results.value[selected.value])

let seq = 0
let timer: ReturnType<typeof setTimeout> | undefined
async function update(): Promise<void> {
  const mine = ++seq
  const found = await library.search(text.value, [], 40)
  if (mine !== seq) return
  results.value = found
  selected.value = 0
}
watch(text, () => {
  clearTimeout(timer)
  timer = setTimeout(() => void update(), 80)
})

function close(): void {
  library.paletteOpen = false
}

function choose(item: ItemSummary | undefined, mode: RunMode): void {
  if (!item) return
  close()
  void library.runItem(item.id, mode)
}

function edit(item: ItemSummary | undefined): void {
  if (!item) return
  close()
  void library.editItem(item.id)
}

async function move(step: number): Promise<void> {
  const n = results.value.length
  if (!n) return
  selected.value = (selected.value + step + n) % n
  await nextTick()
  list.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
}

function onKey(event: KeyboardEvent): void {
  switch (event.key) {
    case 'ArrowDown':
      void move(1)
      break
    case 'ArrowUp':
      void move(-1)
      break
    case 'PageDown':
      void move(8)
      break
    case 'PageUp':
      void move(-8)
      break
    case 'Enter':
      choose(current.value, event.ctrlKey ? 'newTab' : event.shiftKey ? 'paste' : 'auto')
      break
    case 'Escape':
      close()
      break
    default:
      if (event.ctrlKey && event.code === 'KeyE') edit(current.value)
      else return
  }
  event.preventDefault()
  event.stopPropagation()
}

onMounted(() => {
  input.value?.focus()
  void update()
})
</script>

<template>
  <div class="mt-overlay palette-overlay" @mousedown.self="close">
    <div class="palette" role="dialog" aria-label="Command palette" data-testid="palette">
      <input
        ref="input"
        v-model="text"
        class="palette__input"
        placeholder="Search saved commands, snippets, scripts and AI prompts..."
        spellcheck="false"
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-results"
        data-testid="palette-input"
        @keydown="onKey"
      />
      <ul id="palette-results" ref="list" class="palette__list" role="listbox">
        <li
          v-for="(item, i) in results"
          :key="item.id"
          class="palette__item"
          role="option"
          :aria-selected="i === selected"
          data-testid="palette-item"
          @mousemove="selected = i"
          @click="choose(item, 'auto')"
        >
          <span class="palette__icon" :data-kind="item.kind"
            ><component
              :is="item.kind === 'prompt' && item.steps > 1 ? Workflow : KIND_ICON[item.kind]"
              :size="14"
          /></span>
          <span class="palette__main">
            <span class="palette__title">
              <span v-if="item.isFavorite" class="palette__star"
                ><Star :size="11" fill="currentColor"
              /></span>
              {{ item.title }}
              <span v-if="item.folderId" class="palette__path">
                {{ library.folderPath(item.folderId) }}
              </span>
            </span>
            <span class="palette__preview">{{ item.preview }}</span>
          </span>
          <span class="palette__badges">
            <template v-for="id in item.labelIds" :key="id">
              <LibBadge
                v-if="library.labelById.get(id)"
                :name="library.labelById.get(id)!.name"
                :color="library.labelById.get(id)!.color"
              />
            </template>
            <template v-for="id in item.tagIds" :key="id">
              <LibBadge
                v-if="library.tagById.get(id)"
                kind="tag"
                :name="library.tagById.get(id)!.name"
                :color="library.tagById.get(id)!.color"
              />
            </template>
          </span>
        </li>
        <li v-if="results.length === 0" class="palette__empty">
          {{
            text ? 'No matches.' : 'Your library is empty. Press Ctrl+Shift+S to save something.'
          }}
        </li>
      </ul>
      <footer class="palette__footer">
        <span><kbd>Enter</kbd> run</span>
        <span><kbd>Shift+Enter</kbd> paste</span>
        <span><kbd>Ctrl+Enter</kbd> new tab</span>
        <span><kbd>Ctrl+E</kbd> edit</span>
        <span class="palette__syntax">label:prod tag:docker type:script is:fav</span>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.palette-overlay {
  place-items: start center;
  padding-top: 12vh;
}
.palette {
  zoom: var(--ui-scale);
  display: flex;
  flex-direction: column;
  width: min(680px, calc((100vw - 48px) / var(--ui-scale)));
  max-height: calc(70vh / var(--ui-scale));
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-sidebar);
  box-shadow: 0 16px 48px rgb(0 0 0 / 40%);
  overflow: hidden;
}
.palette__input {
  padding: 12px 16px;
  border: none;
  border-bottom: 1px solid var(--border);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 15px;
  outline: none;
}
.palette__list {
  flex: 1;
  margin: 0;
  padding: 4px;
  overflow-y: auto;
  list-style: none;
}
.palette__item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 5px;
  cursor: pointer;
}
.palette__item[aria-selected='true'] {
  background: var(--accent-soft);
}
.palette__icon {
  flex: 0 0 26px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
}
.palette__icon[data-kind='command'] {
  color: var(--badge-green);
}
.palette__icon[data-kind='snippet'] {
  color: var(--badge-blue);
}
.palette__icon[data-kind='script'] {
  color: var(--badge-purple);
}
.palette__icon[data-kind='server'] {
  color: var(--badge-teal);
}
.palette__icon[data-kind='prompt'] {
  color: var(--badge-amber);
}
.palette__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}
.palette__title,
.palette__preview {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.palette__preview {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}
.palette__path {
  margin-left: 6px;
  font-size: 11px;
  color: var(--text-muted);
}
.palette__star {
  color: var(--warn);
}
.palette__badges {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 3px;
  max-width: 40%;
}
.palette__empty {
  padding: 12px;
  color: var(--text-muted);
}
.palette__footer {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  padding: 6px 14px;
  border-top: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-muted);
}
.palette__syntax {
  margin-left: auto;
  font-family: var(--font-mono);
}
kbd {
  font-family: var(--font-mono);
  color: var(--text);
}
</style>
