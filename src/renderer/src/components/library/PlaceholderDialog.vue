<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { fillPlaceholders } from '@shared/placeholders'
import { useLibraryStore } from '../../stores/library'

const library = useLibraryStore()
const request = library.placeholderRequest
const values = ref<Record<string, string>>({ ...(request?.initial ?? {}) })
const form = ref<HTMLFormElement | null>(null)

const preview = computed(() => (request ? fillPlaceholders(request.body, values.value) : ''))

function done(ok: boolean): void {
  request?.resolve(ok ? { ...values.value } : null)
}

onMounted(() => form.value?.querySelector<HTMLInputElement>('input')?.select())
</script>

<template>
  <div v-if="request" class="mt-overlay" @mousedown.self="done(false)">
    <form
      ref="form"
      class="mt-dialog"
      role="dialog"
      aria-label="Fill in placeholders"
      data-testid="placeholder-dialog"
      @submit.prevent="done(true)"
      @keydown.esc.stop="done(false)"
    >
      <h2>{{ request.title }}</h2>
      <label v-for="p in request.placeholders" :key="p.name" class="mt-field">
        {{ p.name }}
        <input
          v-model="values[p.name]"
          class="mt-input mt-mono"
          :placeholder="p.defaultValue"
          :data-placeholder="p.name"
        />
      </label>
      <pre class="preview">{{ preview }}</pre>
      <div class="mt-actions">
        <button type="button" class="mt-btn" @click="done(false)">Cancel</button>
        <button type="submit" class="mt-btn mt-btn--primary">Continue</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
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
