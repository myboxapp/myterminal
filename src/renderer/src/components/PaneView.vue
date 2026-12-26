<script setup lang="ts">
import { ChevronDown, Columns2, Plus, Rows2, X } from '@lucide/vue'
import { computed, ref } from 'vue'
import type { PaneNode } from '@shared/layout'
import { useWorkspaceStore } from '../stores/workspaces'
import { useLoggingStore } from '../stores/logging'
import TerminalView from './TerminalView.vue'
import FindBar from './FindBar.vue'

const props = defineProps<{ pane: PaneNode; workspaceVisible: boolean; multiPane: boolean }>()
const store = useWorkspaceStore()
const logging = useLoggingStore()

const focused = computed(() => store.activeWorkspace?.focusedPaneId === props.pane.id)
const activeTab = computed(() => props.pane.tabs.find((t) => t.id === props.pane.activeTabId))
const showProfiles = ref(false)
const dropIndex = ref<number | null>(null)

function onTabMouseDown(event: MouseEvent, tabId: string): void {
  if (event.button === 1) {
    event.preventDefault()
    store.closeTab(tabId)
  }
}

function newTabWith(profileId: string): void {
  showProfiles.value = false
  store.newTab(props.pane.id, profileId)
}

function onDragStart(event: DragEvent, tabId: string): void {
  event.dataTransfer?.setData('application/x-shellcraft-tab', tabId)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}

function onDragOver(event: DragEvent, index: number): void {
  if (!event.dataTransfer?.types.includes('application/x-shellcraft-tab')) return
  event.preventDefault()
  dropIndex.value = index
}

function onDrop(event: DragEvent, index: number): void {
  const tabId = event.dataTransfer?.getData('application/x-shellcraft-tab')
  dropIndex.value = null
  if (tabId) store.moveTab(tabId, props.pane.id, index)
}

function statusOf(status: string, exitCode: number | null): string {
  if (status === 'exited') return exitCode === 0 ? 'idle' : 'error'
  return status === 'running' ? 'running' : 'idle'
}
</script>

<template>
  <section
    class="pane"
    :class="{ 'pane--focused': focused && multiPane }"
    data-testid="pane"
    :data-pane-id="pane.id"
    @mousedown="store.focusPane(pane.id)"
  >
    <div class="pane__bar" @dragleave="dropIndex = null">
      <div class="pane__tabs" role="tablist">
        <div
          v-for="(tab, index) in pane.tabs"
          :key="tab.id"
          class="tab"
          :class="{
            'tab--active': tab.id === pane.activeTabId,
            'tab--drop': dropIndex === index
          }"
          role="tab"
          :aria-selected="tab.id === pane.activeTabId"
          :title="tab.title"
          draggable="true"
          data-testid="tab"
          @click="store.activateTab(pane.id, tab.id)"
          @mousedown="onTabMouseDown($event, tab.id)"
          @dragstart="onDragStart($event, tab.id)"
          @dragover="onDragOver($event, index)"
          @drop="onDrop($event, index)"
        >
          <span class="tab__dot" :data-status="statusOf(tab.status, tab.exitCode)" />
          <span
            v-if="tab.ssh"
            class="tab__ssh"
            :style="tab.ssh.color ? { background: `var(--badge-${tab.ssh.color})` } : undefined"
            title="SSH"
            data-testid="tab-ssh"
            >SSH</span
          >
          <span class="tab__title">{{ tab.title }}</span>
          <span
            v-if="logging.isLogging(tab.sessionId)"
            class="tab__rec"
            :title="`Logging to ${logging.active[tab.sessionId]}`"
            data-testid="tab-logging"
            >REC</span
          >
          <span v-if="tab.unread > 0" class="tab__unread" aria-label="Unread output" />
          <button
            class="tab__close"
            title="Close tab (Ctrl+Shift+W)"
            @click.stop="store.closeTab(tab.id)"
          >
            <X :size="12" />
          </button>
        </div>
        <div
          class="pane__drop-end"
          @dragover="onDragOver($event, pane.tabs.length)"
          @drop="onDrop($event, pane.tabs.length)"
        />
      </div>
      <div class="pane__actions">
        <button
          class="icon-btn"
          title="New tab (Ctrl+Shift+T)"
          data-testid="new-tab"
          @click="store.newTab(pane.id)"
        >
          <Plus :size="16" />
        </button>
        <div class="profiles">
          <button
            class="icon-btn"
            title="New tab with shell..."
            @click="showProfiles = !showProfiles"
          >
            <ChevronDown :size="16" />
          </button>
          <ul v-if="showProfiles" class="profiles__menu" @mouseleave="showProfiles = false">
            <li v-for="profile in store.profiles" :key="profile.id">
              <button @click="newTabWith(profile.id)">
                {{ profile.name }}<span v-if="profile.isDefault" class="muted"> (default)</span>
              </button>
            </li>
          </ul>
        </div>
        <button
          class="icon-btn"
          title="Split right (Ctrl+Shift+D)"
          @click="store.split('horizontal')"
        >
          <Columns2 :size="15" />
        </button>
        <button class="icon-btn" title="Split down (Ctrl+Shift+E)" @click="store.split('vertical')">
          <Rows2 :size="15" />
        </button>
      </div>
    </div>
    <div class="pane__body">
      <TerminalView
        v-for="tab in pane.tabs"
        v-show="tab.id === pane.activeTabId"
        :key="tab.sessionId"
        :session-id="tab.sessionId"
        :visible="workspaceVisible && tab.id === pane.activeTabId"
      />
      <FindBar
        v-if="activeTab && store.findOpenForPane === pane.id"
        :key="activeTab.sessionId"
        :session-id="activeTab.sessionId"
        @close="store.findOpenForPane = null"
      />
    </div>
  </section>
</template>

<style scoped>
.tab__ssh {
  flex: 0 0 auto;
  padding: 0 4px;
  border-radius: 3px;
  background: var(--text-muted);
  color: #fff;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
}
.pane {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow: hidden;
  background: var(--bg);
}
.pane--focused {
  border-color: var(--accent);
}
.pane__bar {
  zoom: var(--ui-scale);
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 4px 4px 6px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-sidebar);
}
.pane__tabs {
  display: flex;
  flex: 1;
  gap: 4px;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}
.pane__drop-end {
  flex: 1;
  min-width: 16px;
}
.tab {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 200px;
  padding: 3px 4px 3px 10px;
  border: 1px solid var(--border);
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-muted);
  cursor: default;
  white-space: nowrap;
}
.tab:hover {
  background: var(--hover);
}
.tab--active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--text);
}
.tab--drop {
  box-shadow: -3px 0 0 var(--accent);
}
.tab__title {
  overflow: hidden;
  text-overflow: ellipsis;
}
.tab__dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-muted);
}
.tab__dot[data-status='running'] {
  background: var(--ok);
}
.tab__dot[data-status='error'] {
  background: var(--danger);
}
.tab__rec {
  flex: none;
  padding: 0 3px;
  border-radius: 3px;
  background: var(--danger);
  color: #fff;
  font-size: 8px;
  font-weight: 700;
  line-height: 13px;
}
.tab__unread {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warn);
}
.tab__close {
  border: none;
  border-radius: 3px;
  background: transparent;
  color: inherit;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.6;
}
.tab__close:hover {
  opacity: 1;
  background: var(--hover);
}
.pane__actions {
  display: flex;
  gap: 2px;
}
.icon-btn {
  min-width: 24px;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.icon-btn:hover {
  background: var(--hover);
  color: var(--text);
}
.profiles {
  position: relative;
}
.profiles__menu {
  position: absolute;
  top: 26px;
  right: 0;
  z-index: 10;
  min-width: 180px;
  margin: 0;
  padding: 4px;
  list-style: none;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-sidebar);
  box-shadow: 0 6px 20px rgb(0 0 0 / 30%);
}
.profiles__menu button {
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.profiles__menu button:hover {
  background: var(--hover);
}
.muted {
  color: var(--text-muted);
}
.pane__body {
  position: relative;
  flex: 1;
  min-height: 0;
}
</style>
