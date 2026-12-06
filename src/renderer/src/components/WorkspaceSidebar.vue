<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { allPanes, allTabs } from '@shared/layout'
import { useWorkspaceStore, type Workspace } from '../stores/workspaces'

const store = useWorkspaceStore()
const editingId = ref<string | null>(null)
const draft = ref('')
const editInput = ref<HTMLInputElement[] | null>(null)
const dragIndex = ref<number | null>(null)
const dropIndex = ref<number | null>(null)

function summary(ws: Workspace): string {
  const panes = allPanes(ws.root).length
  const tabs = allTabs(ws.root)
  const active = tabs[0]?.title ?? 'Empty'
  return panes > 1
    ? `${active}, ${panes} panes`
    : tabs.length > 1
      ? `${active}, ${tabs.length} tabs`
      : active
}

function status(ws: Workspace): 'running' | 'error' | 'idle' {
  const tabs = allTabs(ws.root)
  if (tabs.some((t) => t.status === 'exited' && t.exitCode !== 0)) return 'error'
  if (tabs.some((t) => t.status === 'running')) return 'running'
  return 'idle'
}

function unread(ws: Workspace): number {
  if (ws.id === store.activeWorkspaceId) return 0
  return allTabs(ws.root).filter((t) => t.unread > 0).length
}

async function startRename(ws: Workspace): Promise<void> {
  editingId.value = ws.id
  draft.value = ws.name
  await nextTick()
  editInput.value?.[0]?.select()
}

function commitRename(): void {
  if (editingId.value) store.renameWorkspace(editingId.value, draft.value)
  editingId.value = null
}

function onDrop(index: number): void {
  if (dragIndex.value !== null) store.moveWorkspace(dragIndex.value, index)
  dragIndex.value = null
  dropIndex.value = null
}
</script>

<template>
  <aside class="sidebar" aria-label="Sidebar">
    <section>
      <header class="sidebar__header">
        <h2 class="sidebar__heading">Workspaces</h2>
        <button
          class="sidebar__add"
          title="New workspace (Ctrl+Shift+O)"
          data-testid="new-workspace"
          @click="store.newWorkspace()"
        >
          +
        </button>
      </header>
      <ul class="sidebar__list">
        <li
          v-for="(ws, index) in store.workspaces"
          :key="ws.id"
          class="ws"
          :class="{
            'ws--active': ws.id === store.activeWorkspaceId,
            'ws--drop': dropIndex === index
          }"
          data-testid="workspace"
          draggable="true"
          @click="store.selectWorkspace(ws.id)"
          @dblclick="startRename(ws)"
          @dragstart="dragIndex = index"
          @dragover.prevent="dropIndex = index"
          @dragleave="dropIndex = null"
          @drop="onDrop(index)"
        >
          <input
            v-if="editingId === ws.id"
            ref="editInput"
            v-model="draft"
            class="ws__edit"
            maxlength="64"
            @click.stop
            @keydown.enter="commitRename"
            @keydown.esc="editingId = null"
            @blur="commitRename"
          />
          <span v-else class="ws__name">{{ ws.name }}</span>
          <span class="ws__detail">{{ summary(ws) }}</span>
          <span class="ws__meta">
            <span
              v-if="unread(ws) > 0"
              class="ws__unread"
              :title="`${unread(ws)} tabs with new output`"
            >
              {{ unread(ws) }}
            </span>
            <span v-else class="ws__dot" :data-status="status(ws)" />
          </span>
          <span v-if="index < 9" class="ws__key">Ctrl+{{ index + 1 }}</span>
          <button
            class="ws__close"
            title="Close workspace"
            @click.stop="store.closeWorkspace(ws.id)"
          >
            &times;
          </button>
        </li>
      </ul>
    </section>
    <section>
      <h2 class="sidebar__heading">Library</h2>
      <input class="sidebar__search" type="search" placeholder="Search (Ctrl+K)" disabled />
      <p class="sidebar__empty">Saved commands, scripts and servers arrive in Phase 2.</p>
    </section>
  </aside>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 12px;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border);
  overflow-y: auto;
}
.sidebar__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.sidebar__heading {
  margin: 0 0 8px 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.sidebar__header .sidebar__heading {
  margin-bottom: 0;
}
.sidebar__add {
  width: 22px;
  height: 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  font-size: 16px;
  cursor: pointer;
}
.sidebar__add:hover {
  background: var(--hover);
  color: var(--text);
}
.sidebar__list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}
.ws {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 8px 36px 8px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  cursor: default;
}
.ws:hover {
  background: var(--hover);
}
.ws--active {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.ws--drop {
  box-shadow: 0 -3px 0 var(--accent);
}
.ws__name {
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws__edit {
  padding: 0 4px;
  border: 1px solid var(--accent);
  border-radius: 3px;
  background: var(--bg);
  color: var(--text);
  font: inherit;
  font-weight: 600;
}
.ws__detail {
  overflow: hidden;
  font-size: 12px;
  color: var(--text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws__meta {
  position: absolute;
  top: 10px;
  right: 12px;
}
.ws__dot {
  display: block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-muted);
}
.ws__dot[data-status='running'] {
  background: var(--ok);
}
.ws__dot[data-status='error'] {
  background: var(--danger);
}
.ws__unread {
  display: inline-block;
  min-width: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: var(--warn);
  color: #1b1d23;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
}
.ws__key {
  position: absolute;
  right: 10px;
  bottom: 6px;
  font-size: 10px;
  color: var(--text-muted);
  opacity: 0;
}
.ws:hover .ws__key {
  opacity: 1;
}
.ws__close {
  position: absolute;
  top: 26px;
  right: 8px;
  display: none;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.ws:hover .ws__close {
  display: block;
}
.ws:hover .ws__key {
  display: none;
}
.ws__close:hover {
  color: var(--text);
  background: var(--hover);
}
.sidebar__search {
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
}
.sidebar__empty {
  margin: 8px 4px 0;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
