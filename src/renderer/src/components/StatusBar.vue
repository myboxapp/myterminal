<script setup lang="ts">
import {
  Bot,
  Circle,
  Download,
  FolderOpen,
  Lock,
  LockOpen,
  Moon,
  RefreshCw,
  Settings,
  Sun
} from '@lucide/vue'
import { computed } from 'vue'
import { useAppStore } from '../stores/app'
import { useWorkspaceStore } from '../stores/workspaces'
import { useRemoteStore } from '../stores/remote'
import { useSecurityStore } from '../stores/security'
import { useUpdateStore } from '../stores/updates'
import { useAiStore } from '../stores/ai'
import { useSettingsStore } from '../stores/settings'
import { useLoggingStore } from '../stores/logging'
import { updateLabel } from '@shared/updates'

const app = useAppStore()
const store = useWorkspaceStore()
const remote = useRemoteStore()
const security = useSecurityStore()
const updates = useUpdateStore()
const ai = useAiStore()
const settings = useSettingsStore()
const logging = useLoggingStore()

const activeSession = computed(() => store.activeTab?.sessionId)
const logPath = computed(() =>
  activeSession.value ? (logging.active[activeSession.value] ?? null) : null
)

/** Progress is always shown; "up to date" and errors only after a manual check. */
const updateText = computed(() => {
  const status = updates.status
  if (!status) return null
  if (status.state === 'downloaded') return null // shown as its own button
  if (status.state === 'disabled') return updates.showResult ? status.message : null
  if ((status.state === 'not-available' || status.state === 'error') && !updates.showResult) {
    return null
  }
  return updateLabel(status)
})
const versionTitle = computed(() => {
  const status = updates.status
  const base = 'Click to check for updates'
  if (!status) return base
  if (status.state === 'disabled') return status.message ?? 'Updates are off'
  if (status.state === 'error') return `${base}. Last check failed: ${status.message ?? ''}`
  if (status.checkedAt)
    return `${base}. Last checked ${new Date(status.checkedAt).toLocaleString()}`
  return base
})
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
      <span v-if="logging.message" class="status__msg" role="status" data-testid="log-message">{{
        logging.message
      }}</span>
      <span v-if="store.activeTab" class="status__group">
        <button
          class="status__btn"
          :class="{ 'status__btn--rec': logPath }"
          :title="
            logPath
              ? `Logging to ${logPath}. Click to stop (Ctrl+Shift+G).`
              : 'Log this terminal to a file (Ctrl+Shift+G). Folder and format in Settings.'
          "
          data-testid="log-toggle"
          @click="logging.toggle()"
        >
          <Circle :size="9" :fill="logPath ? 'currentColor' : 'none'" />
          {{ logPath ? 'Logging' : 'Log' }}
        </button>
        <button
          v-if="logPath"
          class="status__btn"
          title="Show the log file"
          data-testid="log-reveal"
          @click="logging.reveal(activeSession)"
        >
          <FolderOpen :size="12" />
        </button>
      </span>
      <button
        class="status__btn"
        :class="{ 'status__btn--on': ai.panelOpen, 'status__btn--warn': ai.pendingApprovals > 0 }"
        title="AI assistant (Ctrl+Shift+A)"
        data-testid="ai-panel-toggle"
        @click="ai.togglePanel()"
      >
        <Bot :size="12" /> AI<template v-if="ai.pendingApprovals">
          ({{ ai.pendingApprovals }})</template
        >
      </button>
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
        :title="`Switch to ${settings.uiMode === 'dark' ? 'light' : 'dark'} theme (more themes in Settings)`"
        data-testid="theme-toggle"
        @click="settings.update({ uiTheme: settings.uiMode === 'dark' ? 'light' : 'dark' })"
      >
        <Moon v-if="settings.uiMode === 'dark'" :size="12" /><Sun v-else :size="12" />
        {{ settings.uiMode === 'dark' ? 'Dark' : 'Light' }}
      </button>
      <button
        class="status__btn"
        title="Terminal font (Ctrl+= / Ctrl+- / Ctrl+0 to zoom)"
        data-testid="status-font-size"
        @click="settings.openSettings('terminal')"
      >
        {{ settings.appearance.fontSize }}px
      </button>
      <button
        class="status__btn"
        title="Settings (Ctrl+,)"
        data-testid="settings-open"
        @click="settings.openSettings()"
      >
        <Settings :size="12" /> Settings
      </button>
      <span
        v-if="updateText"
        :class="{ status__warn: updates.status?.state === 'error' }"
        :title="updates.status?.message ?? ''"
        data-testid="update-status"
        >{{ updateText }}</span
      >
      <button
        v-if="updates.status?.state === 'downloaded'"
        class="status__btn status__btn--on"
        :title="`ShellCraft ${updates.status.version} is ready. Restart to install it (open terminals will close). It also installs the next time you quit.`"
        data-testid="update-install"
        @click="updates.install()"
      >
        <Download :size="12" /> Restart to update to {{ updates.status.version }}
      </button>
      <button
        v-if="app.info"
        class="status__btn"
        :title="versionTitle"
        :disabled="updates.status?.state === 'checking'"
        data-testid="status-version"
        @click="updates.check()"
      >
        <RefreshCw
          v-if="updates.status?.state === 'checking'"
          :size="12"
          class="status__spin"
        />ShellCraft {{ app.info.version }}
      </button>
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
.status__btn--warn,
.status__warn {
  color: var(--warn);
}
.status__btn--rec {
  color: var(--danger);
}
.status__group {
  display: flex;
  align-items: center;
}
.status__msg {
  max-width: 420px;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text);
}
.status__btn:disabled {
  cursor: default;
}
.status__spin {
  margin-right: 4px;
  animation: status-spin 1s linear infinite;
}
@keyframes status-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
