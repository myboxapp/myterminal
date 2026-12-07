<script setup lang="ts">
import { Lock, LockOpen } from '@lucide/vue'
import { computed } from 'vue'
import { useAppStore } from '../stores/app'
import { useWorkspaceStore } from '../stores/workspaces'
import { useRemoteStore } from '../stores/remote'
import { useSecurityStore } from '../stores/security'

const app = useAppStore()
const store = useWorkspaceStore()
const remote = useRemoteStore()
const security = useSecurityStore()
const lockTitle = computed(() =>
  security.status?.state === 'unlocked'
    ? 'Library encrypted with your master password. Click for settings; Ctrl+Shift+K locks.'
    : 'No master password: the library file is not encrypted. Click to set one.'
)
const emit = defineEmits<{ help: [] }>()

const left = computed(() => {
  if (app.error) return `IPC error: ${app.error}`
  const parts: string[] = []
  if (store.activeWorkspace) parts.push(store.activeWorkspace.name)
  if (store.activeTab) parts.push(store.activeTab.title)
  if (store.terminalSize) parts.push(`${store.terminalSize.cols}x${store.terminalSize.rows}`)
  return parts.join('  |  ')
})
</script>

<template>
  <footer class="status" data-testid="status-bar">
    <span data-testid="status-left">{{ left }}</span>
    <span class="status__right">
      <button
        class="status__btn"
        :class="{ 'status__btn--on': remote.panelOpen }"
        title="Files (SFTP) and tunnels of the SSH tab (Ctrl+Shift+U)"
        data-testid="remote-panel-toggle"
        @click="remote.togglePanel()"
      >
        Files &amp; tunnels
      </button>
      <button
        v-if="security.status"
        class="status__btn"
        :class="{ 'status__btn--warn': security.status.state === 'none' }"
        :title="lockTitle"
        data-testid="security-toggle"
        @click="security.dialogOpen = true"
      >
        <template v-if="security.status.state === 'none'"
          ><LockOpen :size="12" /> Not protected</template
        >
        <template v-else><Lock :size="12" /> Protected</template>
      </button>
      <button class="status__btn" title="Keyboard shortcuts" @click="emit('help')">
        Shortcuts
      </button>
      <button
        class="status__btn"
        title="Toggle light/dark theme"
        data-testid="theme-toggle"
        @click="store.setTheme(store.theme === 'dark' ? 'light' : 'dark')"
      >
        {{ store.theme === 'dark' ? 'Dark' : 'Light' }}
      </button>
      <span>{{ store.fontSize }}px</span>
      <span v-if="app.info" data-testid="status-version">MyTerminal {{ app.info.version }}</span>
    </span>
  </footer>
</template>

<style scoped>
.status {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 0 12px;
  font-size: 12px;
  color: var(--text-muted);
  border-top: 1px solid var(--border);
  background: var(--bg-sidebar);
  white-space: nowrap;
}
.status__right {
  display: flex;
  align-items: center;
  gap: 12px;
}
.status__btn {
  padding: 1px 6px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.status__btn:hover {
  background: var(--hover);
  color: var(--text);
}
.status__btn--on {
  color: var(--accent);
}
.status__btn--warn {
  color: var(--warn);
}
</style>
