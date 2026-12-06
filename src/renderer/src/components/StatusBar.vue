<script setup lang="ts">
import { computed } from 'vue'
import { useAppStore } from '../stores/app'

const store = useAppStore()
const left = computed(() => {
  if (store.error) return `IPC error: ${store.error}`
  if (!store.info) return 'Loading...'
  const { version, platform, arch } = store.info
  return `MyTerminal ${version}  |  ${platform} ${arch}`
})
const right = computed(() =>
  store.info ? `Electron ${store.info.versions.electron}  |  Node ${store.info.versions.node}` : ''
)
</script>

<template>
  <footer class="status" data-testid="status-bar">
    <span data-testid="status-left">{{ left }}</span>
    <span>{{ right }}</span>
  </footer>
</template>

<style scoped>
.status {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 0 12px;
  font-size: 12px;
  color: var(--text-muted);
  border-top: 1px solid var(--border);
  background: var(--bg-sidebar);
}
</style>
