<script setup lang="ts">
import { Ellipsis, FolderPlus, Play, Plus, Server, X } from '@lucide/vue'
import { computed, nextTick, ref, watch } from 'vue'
import { useLibraryStore } from '../../stores/library'
import { useSshStore } from '../../stores/ssh'
import { useSecurityStore } from '../../stores/security'
import FolderNode from './FolderNode.vue'
import ItemRow from './ItemRow.vue'
import LibBadge from './LibBadge.vue'

const library = useLibraryStore()
const ssh = useSshStore()
const security = useSecurityStore()
const showNudge = computed(
  () => security.status?.state === 'none' && !security.nudgeDismissed && library.items.length > 0
)
const searchInput = ref<HTMLInputElement | null>(null)
const rootDrop = ref(false)

const rootFolders = computed(() => library.childFolders(null))
const rootItems = computed(() => library.folderItems(null))
const empty = computed(
  () => library.loaded && library.items.length === 0 && library.folders.length === 0
)

watch(
  () => library.searchFocusRequest,
  async () => {
    await nextTick()
    searchInput.value?.focus()
    searchInput.value?.select()
  }
)

function onSearchKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    library.clearSearch()
    searchInput.value?.blur()
  } else if (event.key === 'ArrowDown' || event.key === 'Enter') {
    const first = document.querySelector<HTMLElement>('.library [data-testid="library-item"]')
    if (!first) return
    event.preventDefault()
    if (event.key === 'Enter') void library.runItem(first.dataset.itemId ?? '')
    else first.focus()
  }
}

function onRootDrop(event: DragEvent): void {
  rootDrop.value = false
  const itemId = event.dataTransfer?.getData('application/x-shellcraft-item')
  const folderId = event.dataTransfer?.getData('application/x-shellcraft-folder')
  if (itemId) void library.moveItem(itemId, null)
  else if (folderId) {
    const folder = library.folders.find((f) => f.id === folderId)
    if (folder) void library.moveFolder(folder, null)
  }
}

function openLibraryMenu(event: MouseEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  library.libraryMenu(rect.left, rect.bottom + 4)
}

function onListKey(event: KeyboardEvent): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const rows = [
    ...document.querySelectorAll<HTMLElement>(
      '.library [data-testid="library-item"], .library .folder__row'
    )
  ]
  const index = rows.indexOf(document.activeElement as HTMLElement)
  if (index < 0) return
  event.preventDefault()
  const next = rows[index + (event.key === 'ArrowDown' ? 1 : -1)]
  if (next) next.focus()
  else if (event.key === 'ArrowUp') searchInput.value?.focus()
}
</script>

<template>
  <section class="library" aria-label="Library">
    <header class="library__header">
      <h2 class="library__heading">Library</h2>
      <span class="library__tools">
        <button
          class="mt-icon-btn"
          title="New command, snippet or script (Ctrl+Shift+S)"
          data-testid="library-new-item"
          @click="library.newItem()"
        >
          <Plus :size="15" />
        </button>
        <button
          class="mt-icon-btn"
          title="New SSH server"
          data-testid="library-new-server"
          @click="ssh.newServer()"
        >
          <Server :size="14" />
        </button>
        <button
          class="mt-icon-btn"
          title="Connect to a server (Ctrl+Shift+R)"
          data-testid="library-quick-connect"
          @click="ssh.quickConnectOpen = true"
        >
          <Play :size="13" />
        </button>
        <button
          class="mt-icon-btn"
          title="New folder"
          data-testid="library-new-folder"
          @click="library.newFolder()"
        >
          <FolderPlus :size="14" />
        </button>
        <button
          class="mt-icon-btn"
          title="Import, export, labels and tags"
          data-testid="library-menu"
          @click="openLibraryMenu"
        >
          <Ellipsis :size="15" />
        </button>
      </span>
    </header>

    <div v-if="showNudge" class="library__nudge" data-testid="security-nudge">
      <span>Your library isn't encrypted.</span>
      <button class="library__nudge-btn" @click="security.dialogOpen = true">
        Set a master password
      </button>
      <button
        class="mt-icon-btn"
        title="Dismiss"
        aria-label="Dismiss"
        @click="security.dismissNudge()"
      >
        <X :size="13" />
      </button>
    </div>

    <input
      ref="searchInput"
      class="library__search"
      type="search"
      placeholder="Search library  (Ctrl+Shift+L)"
      title="Filters: label:prod tag:docker type:script is:fav"
      spellcheck="false"
      data-testid="library-search"
      :value="library.query"
      @input="library.setQuery(($event.target as HTMLInputElement).value)"
      @keydown="onSearchKey"
    />

    <div v-if="library.labels.length" class="library__chips" aria-label="Filter by label">
      <button
        v-for="label in library.labels"
        :key="label.id"
        class="library__chip"
        :aria-pressed="library.activeLabelIds.includes(label.id)"
        :title="`Show only items labelled ${label.name}`"
        @click="library.toggleLabelFilter(label.id)"
      >
        <LibBadge
          :name="label.name"
          :color="label.color"
          :active="library.activeLabelIds.includes(label.id)"
        />
      </button>
    </div>

    <p v-if="library.error" class="mt-error">{{ library.error }}</p>
    <p v-if="library.notice" class="library__notice" role="status" data-testid="library-notice">
      {{ library.notice }}
    </p>

    <ul v-if="library.searching" class="library__list" @keydown="onListKey">
      <ItemRow v-for="item in library.results ?? []" :key="item.id" :item="item" show-path />
      <li v-if="library.results && library.results.length === 0" class="library__empty">
        No matches.
      </li>
    </ul>

    <ul
      v-else
      class="library__list library__tree"
      :class="{ 'library__tree--drop': rootDrop }"
      @keydown="onListKey"
      @dragover.prevent="rootDrop = true"
      @dragleave.self="rootDrop = false"
      @drop.prevent="onRootDrop"
    >
      <FolderNode v-for="folder in rootFolders" :key="folder.id" :folder="folder" :depth="0" />
      <ItemRow v-for="item in rootItems" :key="item.id" :item="item" />
      <li v-if="empty" class="library__empty">
        Nothing saved yet. Select text in a terminal and press Ctrl+Shift+S, click + to add a
        command, or use the <Ellipsis :size="12" class="inline-icon" /> menu to import from a file
        or your shell history.
      </li>
    </ul>
  </section>
</template>

<style scoped>
.library {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
}
.library__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.library__heading {
  margin: 0 0 0 4px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.library__tools {
  display: flex;
  gap: 2px;
}
.library__search {
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font: inherit;
}
.library__search:focus {
  border-color: var(--accent);
  outline: none;
}
.library__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.library__chip {
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
}
.library__list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.library__tree {
  min-height: 40px;
  border-radius: 4px;
}
.library__tree--drop {
  box-shadow: inset 0 0 0 1px var(--accent);
}
.library__notice {
  margin: 0;
  padding: 6px 8px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--ok) 15%, transparent);
  color: var(--text);
  font-size: 12px;
}
.library__nudge {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 10px 6px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 5px;
  font-size: 12px;
  color: var(--text-muted);
}
.library__nudge span {
  flex: 1;
}
.library__nudge-btn {
  padding: 0;
  border: none;
  background: none;
  color: var(--accent);
  font: inherit;
  cursor: pointer;
}
.library__empty {
  padding: 4px;
  font-size: 12px;
  color: var(--text-muted);
}
</style>
