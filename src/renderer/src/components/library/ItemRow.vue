<script setup lang="ts">
import {
  Braces,
  FileCode,
  Play,
  Server,
  Sparkles,
  SquareTerminal,
  Star,
  Workflow,
  Variable
} from '@lucide/vue'
import { computed } from 'vue'
import type { ItemSummary } from '@shared/library'
import { useLibraryStore } from '../../stores/library'
import LibBadge from './LibBadge.vue'

const props = defineProps<{ item: ItemSummary; depth?: number; showPath?: boolean }>()
const library = useLibraryStore()

const KIND_ICON = {
  command: SquareTerminal,
  snippet: Braces,
  script: FileCode,
  server: Server,
  prompt: Sparkles
} as const
const labels = computed(() =>
  props.item.labelIds.map((id) => library.labelById.get(id)).filter((l) => !!l)
)
const tags = computed(() =>
  props.item.tagIds.map((id) => library.tagById.get(id)).filter((t) => !!t)
)
const tooltip = computed(() => {
  const action =
    props.item.kind === 'snippet'
      ? 'Double-click to paste'
      : props.item.kind === 'script'
        ? 'Double-click to run in a new tab'
        : props.item.kind === 'server'
          ? 'Double-click to connect'
          : props.item.kind === 'prompt'
            ? 'Double-click to send to the AI chat'
            : 'Double-click to run'
  const asks = props.item.variables.length ? `\nAsks for: ${props.item.variables.join(', ')}` : ''
  return `${props.item.preview}${asks}\n\n${action}. Right-click for more.`
})

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Enter') void library.runItem(props.item.id)
  else if (event.key === 'F2') void library.editItem(props.item.id)
  else if (event.key === 'Delete') void library.deleteItem(props.item)
  else if (event.key === 'ContextMenu') {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    library.itemMenu(props.item, rect.left + 24, rect.bottom)
  } else return
  event.preventDefault()
}

function onDragStart(event: DragEvent): void {
  event.dataTransfer?.setData('application/x-shellcraft-item', props.item.id)
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'
}
</script>

<template>
  <li
    class="item"
    :style="{ paddingLeft: `${8 + (depth ?? 0) * 12}px` }"
    tabindex="0"
    :title="tooltip"
    draggable="true"
    data-testid="library-item"
    :data-item-id="item.id"
    :data-item-title="item.title"
    @dblclick="library.runItem(item.id)"
    @keydown="onKey"
    @contextmenu.prevent="library.itemMenu(item, $event.clientX, $event.clientY)"
    @dragstart="onDragStart"
  >
    <span class="item__icon" :data-kind="item.kind"
      ><component
        :is="item.kind === 'prompt' && item.steps > 1 ? Workflow : KIND_ICON[item.kind]"
        :size="14"
    /></span>
    <span class="item__main">
      <span class="item__title">
        <span v-if="item.isFavorite" class="item__star" title="Favourite"
          ><Star :size="11" fill="currentColor"
        /></span>
        {{ item.title }}
        <span
          v-if="item.variables.length"
          class="item__vars"
          :title="`Asks for: ${item.variables.join(', ')}`"
          data-testid="item-has-variables"
          ><Variable :size="11"
        /></span>
      </span>
      <span v-if="showPath && item.folderId" class="item__path">
        {{ library.folderPath(item.folderId) }}
      </span>
      <span v-if="labels.length || tags.length" class="item__badges">
        <LibBadge v-for="l in labels" :key="l.id" :name="l.name" :color="l.color" />
        <LibBadge v-for="t in tags" :key="t.id" kind="tag" :name="t.name" :color="t.color" />
      </span>
    </span>
    <button
      class="item__run mt-icon-btn"
      :title="
        item.kind === 'snippet'
          ? 'Paste'
          : item.kind === 'server'
            ? 'Connect'
            : item.kind === 'prompt'
              ? 'Send to AI chat'
              : 'Run'
      "
      @click.stop="library.runItem(item.id)"
      @dblclick.stop
    >
      <Play :size="11" fill="currentColor" />
    </button>
  </li>
</template>

<style scoped>
.item {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 4px 28px 4px 8px;
  border-radius: 4px;
  cursor: default;
}
.item:hover,
.item:focus-visible {
  background: var(--hover);
  outline: none;
}
.item:focus-visible {
  box-shadow: inset 0 0 0 1px var(--accent);
}
.item__icon {
  flex: 0 0 auto;
  width: 22px;
  margin-top: 1px;
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  color: var(--text-muted);
}
.item__icon[data-kind='command'] {
  color: var(--badge-green);
}
.item__icon[data-kind='snippet'] {
  color: var(--badge-blue);
}
.item__icon[data-kind='script'] {
  color: var(--badge-purple);
}
.item__icon[data-kind='server'] {
  color: var(--badge-teal);
}
.item__icon[data-kind='prompt'] {
  color: var(--badge-amber);
}
.item__vars {
  display: inline-flex;
  margin-left: 4px;
  vertical-align: -1px;
  color: var(--text-muted);
}
.item__main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.item__title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item__star {
  color: var(--warn);
}
.item__path {
  font-size: 11px;
  color: var(--text-muted);
}
.item__badges {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}
.item__run {
  position: absolute;
  top: 3px;
  right: 4px;
  display: none;
  font-size: 9px;
}
.item:hover .item__run,
.item:focus-within .item__run {
  display: inline-grid;
}
</style>
