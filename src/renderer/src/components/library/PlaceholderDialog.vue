<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { fillPlaceholders } from '@shared/placeholders'
import { useLibraryStore } from '../../stores/library'

const library = useLibraryStore()
const request = library.placeholderRequest
const values = ref<Record<string, string>>({ ...(request?.initial ?? {}) })
const form = ref<HTMLFormElement | null>(null)

const preview = computed(() =>
  request
    ? fillPlaceholders(request.body, values.value, {
        builtins: request.builtins,
        maskSecrets: true
      })
    : ''
)
const changed = computed(
  () => !!request && request.placeholders.some((p) => values.value[p.name] !== p.defaultValue)
)

function resetToDefaults(): void {
  if (!request) return
  values.value = Object.fromEntries(request.placeholders.map((p) => [p.name, p.defaultValue]))
  // The Reset button disables itself; keep focus (and Esc / Enter) in the form.
  focusFirst()
}

function focusFirst(): void {
  const first = form.value?.querySelector<HTMLInputElement | HTMLSelectElement>(
    '[data-placeholder]'
  )
  first?.focus()
  if (first instanceof HTMLInputElement) first.select()
}

function done(ok: boolean): void {
  request?.resolve(ok ? { ...values.value } : null)
}

onMounted(focusFirst)
</script>

<template>
  <div v-if="request" class="mt-overlay" @mousedown.self="done(false)">
    <form
      ref="form"
      class="mt-dialog"
      role="dialog"
      aria-label="Fill in variables"
      data-testid="placeholder-dialog"
      @submit.prevent="done(true)"
      @keydown.esc.stop="done(false)"
    >
      <h2>{{ request.title }}</h2>
      <label v-for="p in request.placeholders" :key="p.name" class="mt-field">
        <span class="name">
          {{ p.name }}
          <span v-if="p.type === 'secret'" class="kind">secret, not saved</span>
        </span>
        <select
          v-if="p.type === 'choice' && p.choices.length"
          v-model="values[p.name]"
          class="mt-select mt-mono"
          :data-placeholder="p.name"
        >
          <option v-for="choice in p.choices" :key="choice" :value="choice">{{ choice }}</option>
        </select>
        <input
          v-else
          v-model="values[p.name]"
          class="mt-input mt-mono"
          :type="p.type === 'secret' ? 'password' : 'text'"
          :autocomplete="p.type === 'secret' ? 'off' : undefined"
          spellcheck="false"
          :placeholder="p.defaultValue"
          :data-placeholder="p.name"
        />
      </label>
      <pre class="preview" data-testid="placeholder-preview">{{ preview }}</pre>
      <div class="mt-actions">
        <button
          type="button"
          class="mt-btn reset"
          :disabled="!changed"
          data-testid="placeholder-reset"
          @click="resetToDefaults"
        >
          Reset to defaults
        </button>
        <button type="button" class="mt-btn" @click="done(false)">Cancel</button>
        <button type="submit" class="mt-btn mt-btn--primary" data-testid="placeholder-ok">
          Continue
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.name {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.kind {
  font-size: 11px;
  color: var(--text-muted);
}
.reset {
  margin-right: auto;
}
.preview {
  margin: 0;
  max-height: 160px;
  padding: 8px;
  border-radius: 5px;
  background: var(--bg);
  font-family: var(--font-mono);
  font-size: 12px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
