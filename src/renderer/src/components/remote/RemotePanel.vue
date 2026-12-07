<script setup lang="ts">
import { X } from '@lucide/vue'
import { watch } from 'vue'
import { useRemoteStore } from '../../stores/remote'
import { useWorkspaceStore } from '../../stores/workspaces'
import FilesView from './FilesView.vue'
import TunnelsView from './TunnelsView.vue'

const remote = useRemoteStore()
const workspaces = useWorkspaceStore()

// Load the file list the first time a connected SSH tab is shown.
watch(
  () => [remote.activeSession, remote.panelTab, remote.panelOpen] as const,
  ([sessionId, tab, open]) => {
    if (open && sessionId && tab === 'files') void remote.openFiles(sessionId)
  },
  { immediate: true }
)
</script>

<template>
  <aside class="panel" aria-label="Files and tunnels" data-testid="remote-panel">
    <header class="head">
      <div class="tabs" role="tablist">
        <button
          role="tab"
          class="tab"
          :aria-selected="remote.panelTab === 'files'"
          data-testid="remote-tab-files"
          @click="remote.setTab('files')"
        >
          Files
        </button>
        <button
          role="tab"
          class="tab"
          :aria-selected="remote.panelTab === 'tunnels'"
          data-testid="remote-tab-tunnels"
          @click="remote.setTab('tunnels')"
        >
          Tunnels
        </button>
      </div>
      <button class="mt-icon-btn" title="Close (Ctrl+Shift+U)" @click="remote.togglePanel()">
        <X :size="14" />
      </button>
    </header>
    <p v-if="remote.activeSession" class="where">{{ workspaces.activeTab?.title }}</p>

    <template v-if="remote.activeSession">
      <FilesView
        v-if="remote.panelTab === 'files'"
        :key="remote.activeSession"
        :session-id="remote.activeSession"
      />
      <TunnelsView
        v-else
        :key="remote.activeSession"
        :session-id="remote.activeSession"
        :server-id="remote.activeServerId"
      />
    </template>
    <p v-else-if="remote.activeIsSsh" class="hint">Waiting for the SSH tab to connect...</p>
    <p v-else class="hint">
      Open an SSH tab to browse its files and manage port forwards. Double-click a server in the
      library, or press Ctrl+Shift+R to connect.
    </p>
    <p v-if="remote.notice" class="notice" role="status">{{ remote.notice }}</p>
  </aside>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  min-height: 0;
  padding: 10px 12px;
  border-left: 1px solid var(--border);
  background: var(--bg-sidebar);
  overflow: hidden;
  user-select: none;
}
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.tabs {
  display: flex;
  gap: 2px;
}
.tab {
  padding: 4px 12px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.tab[aria-selected='true'] {
  border-color: var(--border);
  background: var(--bg);
  color: var(--text);
}
.where {
  margin: 0;
  overflow: hidden;
  font-size: 12px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.notice {
  margin: 0;
  font-size: 11px;
  color: var(--text-muted);
}
.panel > :deep(.files),
.panel > :deep(.tunnels) {
  flex: 1;
}
</style>
