<script setup lang="ts">
import { ChevronRight } from '@lucide/vue'
import { computed, ref } from 'vue'
import type { Folder } from '@shared/library'
import { useLibraryStore } from '../../stores/library'
import ItemRow from './ItemRow.vue'

const props = defineProps<{ folder: Folder; depth: number }>()
const library = useLibraryStore()
const dropping = ref(false)

const open = computed(() => library.expanded.has(props.folder.id))
const children = computed(() => library.childFolders(props.folder.id))
const items = computed(() => library.folderItems(props.folder.id))
const count = computed(() => items.value.length)

function onDragStart(event: DragEvent): void {
  event.dataTransfer?.setData('application/x-myterminal-folder', props.folder.id)
}

function onDrop(event: DragEvent): void {
  dropping.value = false
  const itemId = event.dataTransfer?.getData('application/x-myterminal-item')
  const folderId = event.dataTransfer?.getData('application/x-myterminal-folder')
  if (itemId) void library.moveItem(itemId, props.folder.id)
  else if (folderId && folderId !== props.folder.id) {
    const moved = library.folders.find((f) => f.id === folderId)
    if (moved) void library.moveFolder(moved, props.folder.id)
  }
}
</script>

<template>
  <li class="folder" data-testid="library-folder" :data-folder-name="folder.name">
    <div
      class="folder__row"
      :class="{ 'folder__row--drop': dropping }"
      :style="{ paddingLeft: `${4 + depth * 12}px` }"
      tabindex="0"
      draggable="true"
      @click="library.toggleFolder(folder.id)"
      @keydown.enter.prevent="library.toggleFolder(folder.id)"
      @keydown.right.prevent="library.toggleFolder(folder.id, true)"
      @keydown.left.prevent="library.toggleFolder(folder.id, false)"
      @keydown.f2.prevent="library.renameFolder(folder)"
      @contextmenu.prevent="library.folderMenu(folder, $event.clientX, $event.clientY)"
      @dragstart.stop="onDragStart"
      @dragover.prevent="dropping = true"
      @dragleave="dropping = false"
      @drop.prevent.stop="onDrop"
    >
      <span class="folder__chevron" :class="{ 'folder__chevron--open': open }"
        ><ChevronRight :size="12"
      /></span>
      <span class="folder__name">{{ folder.name }}</span>
      <span class="folder__count">{{ count || '' }}</span>
    </div>
    <ul v-if="open" class="folder__children">
      <FolderNode v-for="child in children" :key="child.id" :folder="child" :depth="depth + 1" />
      <ItemRow v-for="item in items" :key="item.id" :item="item" :depth="depth + 1" />
      <li
        v-if="!children.length && !items.length"
        class="folder__empty"
        :style="{ paddingLeft: `${24 + depth * 12}px` }"
      >
        Empty
      </li>
    </ul>
  </li>
</template>

<style scoped>
.folder {
  list-style: none;
}
.folder__row {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px 3px 4px;
  border-radius: 4px;
  cursor: default;
}
.folder__row:hover,
.folder__row:focus-visible {
  background: var(--hover);
  outline: none;
}
.folder__row--drop {
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px var(--accent);
}
.folder__chevron {
  width: 12px;
  color: var(--text-muted);
  font-size: 10px;
  transition: transform 0.1s;
}
.folder__chevron--open {
  transform: rotate(90deg);
}
.folder__name {
  flex: 1;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.folder__count {
  font-size: 11px;
  color: var(--text-muted);
}
.folder__children {
  margin: 0;
  padding: 0;
}
.folder__empty {
  padding-top: 2px;
  padding-bottom: 2px;
  font-size: 12px;
  color: var(--text-muted);
  list-style: none;
}
</style>
