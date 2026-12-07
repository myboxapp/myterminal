<script setup lang="ts">
import { ChevronDown, ChevronUp, X } from '@lucide/vue'
import { nextTick, onMounted, ref } from 'vue'
import { useWorkspaceStore } from '../stores/workspaces'

const props = defineProps<{ sessionId: string }>()
const emit = defineEmits<{ close: [] }>()
const store = useWorkspaceStore()
const query = ref('')
const input = ref<HTMLInputElement | null>(null)
const caseSensitive = ref(false)
const regex = ref(false)
const notFound = ref(false)

const decorations = {
  matchBackground: '#4a4a1a',
  activeMatchBackground: '#a8862a',
  matchOverviewRuler: '#a8862a',
  activeMatchColorOverviewRuler: '#f2b84b'
}

function find(backwards = false): void {
  const search = store.registry.get(props.sessionId)?.search
  if (!search || !query.value) return
  const options = { caseSensitive: caseSensitive.value, regex: regex.value, decorations }
  const found = backwards
    ? search.findPrevious(query.value, options)
    : search.findNext(query.value, options)
  notFound.value = !found
}

function close(): void {
  store.registry.get(props.sessionId)?.search.clearDecorations()
  emit('close')
  store.registry.focus(props.sessionId)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  } else if (event.key === 'Enter') {
    event.preventDefault()
    find(event.shiftKey)
  }
}

onMounted(() => nextTick(() => input.value?.focus()))
</script>

<template>
  <div class="find" role="search">
    <input
      ref="input"
      v-model="query"
      class="find__input"
      :class="{ 'find__input--miss': notFound }"
      placeholder="Find"
      aria-label="Find in terminal"
      spellcheck="false"
      @input="find()"
      @keydown="onKeydown"
    />
    <button
      class="find__toggle"
      :class="{ 'find__toggle--on': caseSensitive }"
      title="Match case"
      @click="caseSensitive = !caseSensitive"
    >
      Aa
    </button>
    <button
      class="find__toggle"
      :class="{ 'find__toggle--on': regex }"
      title="Regular expression"
      @click="regex = !regex"
    >
      .*
    </button>
    <button class="find__btn" title="Previous (Shift+Enter)" @click="find(true)">
      <ChevronUp :size="14" />
    </button>
    <button class="find__btn" title="Next (Enter)" @click="find()">
      <ChevronDown :size="14" />
    </button>
    <button class="find__btn" title="Close (Esc)" @click="close"><X :size="14" /></button>
  </div>
</template>

<style scoped>
.find {
  position: absolute;
  top: 6px;
  right: 18px;
  z-index: 5;
  display: flex;
  gap: 2px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-sidebar);
  box-shadow: 0 4px 16px rgb(0 0 0 / 25%);
}
.find__input {
  width: 200px;
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--text);
  outline: none;
}
.find__input:focus {
  border-color: var(--accent);
}
.find__input--miss {
  border-color: var(--danger);
}
.find__btn,
.find__toggle {
  min-width: 24px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.find__btn:hover,
.find__toggle:hover {
  color: var(--text);
  background: var(--hover);
}
.find__toggle--on {
  border-color: var(--accent);
  color: var(--text);
}
</style>
