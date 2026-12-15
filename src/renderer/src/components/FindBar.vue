<script setup lang="ts">
import { ChevronDown, ChevronUp, X } from '@lucide/vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useWorkspaceStore } from '../stores/workspaces'

const props = defineProps<{ sessionId: string }>()
const emit = defineEmits<{ close: [] }>()
const store = useWorkspaceStore()
const query = ref('')
const input = ref<HTMLInputElement | null>(null)
const caseSensitive = ref(false)
const wholeWord = ref(false)
const regex = ref(false)
const notFound = ref(false)
const badRegex = ref(false)
const result = ref<{ index: number; count: number } | null>(null)

const decorations = {
  matchBackground: '#4a4a1a',
  activeMatchBackground: '#a8862a',
  matchOverviewRuler: '#a8862a',
  activeMatchColorOverviewRuler: '#f2b84b'
}

const counter = computed(() => {
  if (!query.value) return ''
  if (badRegex.value) return 'Bad pattern'
  const r = result.value
  if (!r || r.count === 0) return 'No results'
  // resultIndex is -1 past the highlight limit (1000 matches).
  return r.index < 0 ? `${r.count}+` : `${r.index + 1} of ${r.count}`
})

function isValidRegex(pattern: string): boolean {
  try {
    new RegExp(pattern)
    return true
  } catch {
    return false
  }
}

function find(backwards = false, incremental = false): void {
  const search = store.registry.get(props.sessionId)?.search
  if (!search) return
  if (!query.value) {
    search.clearDecorations()
    store.registry.get(props.sessionId)?.term.clearSelection()
    notFound.value = false
    badRegex.value = false
    result.value = null
    return
  }
  badRegex.value = regex.value && !isValidRegex(query.value)
  if (badRegex.value) {
    search.clearDecorations()
    notFound.value = true
    return
  }
  const options = {
    caseSensitive: caseSensitive.value,
    wholeWord: wholeWord.value,
    regex: regex.value,
    incremental,
    decorations
  }
  const found = backwards
    ? search.findPrevious(query.value, options)
    : search.findNext(query.value, options)
  notFound.value = !found
}

// Changing an option re-runs the search from the current match.
watch([caseSensitive, wholeWord, regex], () => {
  find(false, true)
  input.value?.focus()
})

let unsubscribe: (() => void) | null = null

function close(): void {
  store.registry.get(props.sessionId)?.search.clearDecorations()
  emit('close')
  store.registry.focus(props.sessionId)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  } else if (event.key === 'Enter' || event.key === 'F3') {
    event.preventDefault()
    find(event.shiftKey)
  }
}

onMounted(() => {
  const handle = store.registry.get(props.sessionId)
  if (handle) {
    const sub = handle.search.onDidChangeResults(({ resultIndex, resultCount }) => {
      result.value = { index: resultIndex, count: resultCount }
    })
    unsubscribe = () => sub.dispose()
    // Start from the selection, like most editors (single line only).
    const selection = handle.term.getSelection()
    if (selection && !selection.includes('\n') && selection.length <= 200) {
      query.value = selection
    }
  }
  void nextTick(() => {
    input.value?.focus()
    input.value?.select()
    if (query.value) find(false, true)
  })
})

onBeforeUnmount(() => unsubscribe?.())
</script>

<template>
  <div class="find" role="search" data-testid="find-bar">
    <input
      ref="input"
      v-model="query"
      class="find__input"
      :class="{ 'find__input--miss': notFound && query }"
      placeholder="Find"
      aria-label="Find in terminal"
      spellcheck="false"
      data-testid="find-input"
      @input="find(false, true)"
      @keydown="onKeydown"
    />
    <span class="find__count" aria-live="polite" data-testid="find-count">{{ counter }}</span>
    <button
      class="find__toggle"
      :class="{ 'find__toggle--on': caseSensitive }"
      title="Match case"
      :aria-pressed="caseSensitive"
      @click="caseSensitive = !caseSensitive"
    >
      Aa
    </button>
    <button
      class="find__toggle"
      :class="{ 'find__toggle--on': wholeWord }"
      title="Whole word"
      :aria-pressed="wholeWord"
      data-testid="find-whole-word"
      @click="wholeWord = !wholeWord"
    >
      <span class="find__word">ab</span>
    </button>
    <button
      class="find__toggle"
      :class="{ 'find__toggle--on': regex }"
      title="Regular expression"
      :aria-pressed="regex"
      @click="regex = !regex"
    >
      .*
    </button>
    <button class="find__btn" title="Previous (Shift+Enter, Shift+F3)" @click="find(true)">
      <ChevronUp :size="14" />
    </button>
    <button class="find__btn" title="Next (Enter, F3)" @click="find()">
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
.find__count {
  min-width: 64px;
  align-self: center;
  padding: 0 4px;
  color: var(--text-muted);
  font-size: 11px;
  text-align: center;
  white-space: nowrap;
}
.find__word {
  text-decoration: underline;
  text-underline-offset: 2px;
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
