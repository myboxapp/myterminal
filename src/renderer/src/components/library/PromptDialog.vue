<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useLibraryStore } from '../../stores/library'

const library = useLibraryStore()
const value = ref(library.promptRequest?.value ?? '')
const input = ref<HTMLInputElement | null>(null)

function done(ok: boolean): void {
  library.promptRequest?.resolve(ok ? value.value.trim() : null)
}

onMounted(() => input.value?.select())
</script>

<template>
  <div class="mt-overlay" @mousedown.self="done(false)">
    <form
      class="mt-dialog prompt"
      role="dialog"
      :aria-label="library.promptRequest?.title"
      @submit.prevent="done(true)"
      @keydown.esc.stop="done(false)"
    >
      <h2>{{ library.promptRequest?.title }}</h2>
      <label class="mt-field">
        {{ library.promptRequest?.label }}
        <input
          ref="input"
          v-model="value"
          class="mt-input"
          maxlength="255"
          data-testid="prompt-input"
        />
      </label>
      <div class="mt-actions">
        <button type="button" class="mt-btn" @click="done(false)">Cancel</button>
        <button type="submit" class="mt-btn mt-btn--primary" :disabled="!value.trim()">OK</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.prompt {
  width: 360px;
}
</style>
