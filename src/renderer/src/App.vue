<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppStore } from './stores/app'
import { useWorkspaceStore } from './stores/workspaces'
import { useLibraryStore } from './stores/library'
import { useSshStore } from './stores/ssh'
import { matchShortcut, type ShortcutAction } from './lib/shortcuts'
import WorkspaceSidebar from './components/WorkspaceSidebar.vue'
import LayoutNodeView from './components/LayoutNodeView.vue'
import StatusBar from './components/StatusBar.vue'
import ShortcutHelp from './components/ShortcutHelp.vue'
import LibraryDialogs from './components/library/LibraryDialogs.vue'
import RemotePanel from './components/remote/RemotePanel.vue'
import { useRemoteStore } from './stores/remote'
import { useSecurityStore } from './stores/security'
import { useUpdateStore } from './stores/updates'
import LockScreen from './components/security/LockScreen.vue'
import SecurityDialog from './components/security/SecurityDialog.vue'
import AiPanel from './components/ai/AiPanel.vue'
import AiSettingsDialog from './components/ai/AiSettingsDialog.vue'
import { useAiStore } from './stores/ai'
import { useSettingsStore } from './stores/settings'
import { useLoggingStore } from './stores/logging'
import SettingsDialog from './components/settings/SettingsDialog.vue'

const app = useAppStore()
const store = useWorkspaceStore()
const library = useLibraryStore()
const ssh = useSshStore()
const remote = useRemoteStore()
const security = useSecurityStore()
const updates = useUpdateStore()
const ai = useAiStore()
// Created up front: it applies the theme, fonts and cursor as the app starts.
const settings = useSettingsStore()
const logging = useLoggingStore()
const locked = computed(() => security.status?.state === 'locked')

const dialogOpen = computed(
  () =>
    library.paletteOpen ||
    !!library.editor ||
    library.labelManagerOpen ||
    !!library.placeholderRequest ||
    !!library.promptRequest ||
    !!library.confirmRequest ||
    !!library.importPreview ||
    !!library.history ||
    !!ssh.editor ||
    ssh.quickConnectOpen ||
    !!ssh.configPreview ||
    !!ssh.runRequest ||
    security.dialogOpen ||
    ai.settingsOpen ||
    settings.open
)
// Give the keyboard back to the terminal when the last dialog closes.
watch(dialogOpen, (open) => {
  const sessionId = store.activeTab?.sessionId
  if (!open && sessionId) requestAnimationFrame(() => store.registry.focus(sessionId))
})
const showHelp = ref(false)

function run(action: ShortcutAction): void {
  const sessionId = store.activeTab?.sessionId
  switch (action.type) {
    case 'newTab':
      store.newTab()
      return
    case 'closeTab':
      if (store.activeTab) store.closeTab(store.activeTab.id)
      return
    case 'nextTab':
      return store.cycleTab(1)
    case 'prevTab':
      return store.cycleTab(-1)
    case 'splitRight':
      return store.split('horizontal')
    case 'splitDown':
      return store.split('vertical')
    case 'newWindow':
      void window.api.window.open()
      return
    case 'newWorkspace':
      return store.newWorkspace()
    case 'selectWorkspace':
      return store.selectWorkspaceIndex(action.index)
    case 'toggleSidebar':
      return app.toggleSidebar()
    case 'find':
      store.findOpenForPane = store.focusedPane?.id ?? null
      return
    case 'copy':
      if (sessionId) store.registry.copySelection(sessionId)
      return
    case 'paste':
      if (sessionId) void store.registry.paste(sessionId)
      return
    case 'focusPane':
      return store.moveFocus(action.direction)
    case 'zoom':
      return settings.zoom(action.delta)
    case 'palette':
      library.paletteOpen = !library.paletteOpen
      return
    case 'saveSelection':
      if (!library.editor) library.saveSelection()
      return
    case 'focusLibrary':
      if (!app.sidebarVisible) app.toggleSidebar()
      return library.focusSearch()
    case 'quickConnect':
      ssh.quickConnectOpen = !ssh.quickConnectOpen
      return
    case 'toggleRemotePanel':
      return remote.togglePanel()
    case 'lock':
      if (security.status?.state === 'unlocked') void security.lock()
      else security.dialogOpen = true
      return
    case 'toggleAi':
      return ai.togglePanel()
    case 'toggleLog':
      void logging.toggle()
      return
    case 'settings':
      if (settings.open) settings.open = false
      else settings.openSettings()
      return
  }
}

function onKeydown(event: KeyboardEvent): void {
  // While locked only the lock screen takes keys (terminals keep running underneath).
  if (locked.value) return
  if (event.key === 'Escape' && settings.open) {
    settings.open = false
    return
  }
  if (event.key === 'Escape' && showHelp.value) {
    showHelp.value = false
    return
  }
  const action = matchShortcut(event)
  if (!action) return
  event.preventDefault()
  event.stopPropagation()
  run(action)
}

onMounted(async () => {
  // Capture phase: app shortcuts win before xterm sees the key.
  window.addEventListener('keydown', onKeydown, true)
  await app.load()
  void updates.init()
  await security.load()
  await logging.init() // before the first terminal, which may auto-start a log
  await store.init()
  if (!locked.value) await library.init()
  await ssh.init()
  remote.init()
  void ai.init()
  if (app.info?.testMode) {
    ;(window as unknown as { __shellcraft: unknown }).__shellcraft = {
      activeBufferText: () =>
        store.activeTab ? store.registry.bufferText(store.activeTab.sessionId) : '',
      tabCount: () => document.querySelectorAll('[data-testid="tab"]').length,
      activeTerminalOptions: () => {
        const term = store.activeTab && store.registry.get(store.activeTab.sessionId)?.term
        if (!term) return null
        const { fontFamily, fontSize, lineHeight, letterSpacing, cursorStyle, cursorBlink } =
          term.options
        return {
          fontFamily,
          fontSize,
          lineHeight,
          letterSpacing,
          cursorStyle,
          cursorBlink,
          background: term.options.theme?.background,
          foreground: term.options.theme?.foreground
        }
      }
    }
  }
})
/** Locking hides the library in every window; unlocking loads it again. */
watch(
  () => security.status?.state,
  (next, prev) => {
    if (!next || !prev) return
    if (next === 'locked') {
      showHelp.value = false
      security.dialogOpen = false
      ai.settingsOpen = false
      settings.open = false
      library.clear()
      ssh.closeDialogs()
    } else if (prev === 'locked') {
      void library.init()
      const sessionId = store.activeTab?.sessionId
      if (sessionId) requestAnimationFrame(() => store.registry.focus(sessionId))
    }
    void ssh.init() // whether passwords can be saved depends on the lock
    void ai.refresh()
  }
)

onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <div
    class="shell"
    :class="{
      'shell--no-sidebar': !app.sidebarVisible,
      'shell--panel': remote.panelOpen || ai.panelOpen
    }"
  >
    <WorkspaceSidebar v-if="app.sidebarVisible" class="shell__sidebar" />
    <main class="shell__main">
      <div
        v-for="ws in store.workspaces"
        v-show="ws.id === store.activeWorkspaceId"
        :key="ws.id"
        class="workspace"
        :data-workspace-id="ws.id"
      >
        <LayoutNodeView
          :node="ws.root"
          :workspace-visible="ws.id === store.activeWorkspaceId"
          :multi-pane="ws.root.kind === 'split'"
        />
      </div>
    </main>
    <AiPanel v-if="ai.panelOpen" class="shell__panel" />
    <RemotePanel v-else-if="remote.panelOpen" class="shell__panel" />
    <StatusBar class="shell__status" @help="showHelp = true" />
    <ShortcutHelp v-if="showHelp" @close="showHelp = false" />
    <LibraryDialogs />
    <SecurityDialog v-if="security.dialogOpen && !locked" />
    <AiSettingsDialog v-if="ai.settingsOpen && !locked" />
    <SettingsDialog v-if="settings.open && !locked" @shortcuts="showHelp = true" />
    <LockScreen v-if="locked" />
  </div>
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: var(--sidebar-w) 1fr;
  grid-template-rows: 1fr var(--statusbar-h);
  grid-template-areas:
    'sidebar main'
    'status status';
  height: 100vh;
}
.shell--no-sidebar {
  grid-template-columns: 1fr;
  grid-template-areas:
    'main'
    'status';
}
.shell--panel {
  grid-template-columns: var(--sidebar-w) 1fr var(--panel-w);
  grid-template-areas:
    'sidebar main panel'
    'status status status';
}
.shell--panel.shell--no-sidebar {
  grid-template-columns: 1fr var(--panel-w);
  grid-template-areas:
    'main panel'
    'status status';
}
.shell__panel {
  grid-area: panel;
}
.shell__sidebar {
  grid-area: sidebar;
}
/* UI text size (Settings): side columns and the status bar scale as a whole. */
.shell__sidebar,
.shell__panel,
.shell__status {
  zoom: var(--ui-scale);
  min-width: 0;
  min-height: 0;
}
.shell__main {
  grid-area: main;
  position: relative;
  min-width: 0;
  min-height: 0;
  background: var(--bg-app);
}
.workspace {
  position: absolute;
  inset: 0;
  display: flex;
  padding: 8px;
}
.shell__status {
  grid-area: status;
}
</style>
