<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useLibraryStore } from '../../stores/library'

const library = useLibraryStore()
const cancelButton = ref<HTMLButtonElement | null>(null)

onMounted(() => cancelButton.value?.focus())
</script>

<template>
  <div
    v-if="library.confirmRequest"
    class="mt-overlay"
    @mousedown.self="library.confirmRequest.resolve(false)"
  >
    <div
      class="mt-dialog confirm"
      role="alertdialog"
      :aria-label="library.confirmRequest.title"
      @keydown.esc.stop="library.confirmRequest.resolve(false)"
    >
      <h2>{{ library.confirmRequest.title }}</h2>
      <p class="confirm__message">{{ library.confirmRequest.message }}</p>
      <div class="mt-actions">
        <button ref="cancelButton" class="mt-btn" @click="library.confirmRequest.resolve(false)">
          Cancel
        </button>
        <button
          class="mt-btn"
          :class="library.confirmRequest.danger ? 'mt-btn--danger' : 'mt-btn--primary'"
          data-testid="confirm-ok"
          @click="library.confirmRequest.resolve(true)"
        >
          {{ library.confirmRequest.confirmLabel }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.confirm {
  width: 420px;
}
.confirm__message {
  margin: 0;
  max-height: 240px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
