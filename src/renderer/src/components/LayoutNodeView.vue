<script setup lang="ts">
import { ref } from 'vue'
import type { LayoutNode } from '@shared/layout'
import { useWorkspaceStore } from '../stores/workspaces'
import PaneView from './PaneView.vue'

defineOptions({ name: 'LayoutNodeView' })

const props = defineProps<{ node: LayoutNode; workspaceVisible: boolean; multiPane: boolean }>()
const store = useWorkspaceStore()
const container = ref<HTMLDivElement | null>(null)

/** Dragging the divider after child `index` moves space between it and the next child. */
function startResize(event: PointerEvent, index: number): void {
  const node = props.node
  if (node.kind !== 'split' || !container.value) return
  event.preventDefault()
  const horizontal = node.direction === 'horizontal'
  const rect = container.value.getBoundingClientRect()
  const total = horizontal ? rect.width : rect.height
  const start = horizontal ? event.clientX : event.clientY
  const initial = [...node.sizes]
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)

  const onMove = (move: PointerEvent): void => {
    const delta = ((horizontal ? move.clientX : move.clientY) - start) / total
    const sizes = [...initial]
    const a = (initial[index] ?? 0) + delta
    const b = (initial[index + 1] ?? 0) - delta
    if (a < 0.05 || b < 0.05) return
    sizes[index] = a
    sizes[index + 1] = b
    store.resizeSplit(node.id, sizes)
  }
  const onUp = (): void => {
    target.removeEventListener('pointermove', onMove)
    target.removeEventListener('pointerup', onUp)
  }
  target.addEventListener('pointermove', onMove)
  target.addEventListener('pointerup', onUp)
}
</script>

<template>
  <PaneView
    v-if="node.kind === 'pane'"
    :pane="node"
    :workspace-visible="workspaceVisible"
    :multi-pane="multiPane"
  />
  <div v-else ref="container" class="split" :class="`split--${node.direction}`">
    <template v-for="(child, index) in node.children" :key="child.id">
      <div class="split__child" :style="{ flexBasis: `${(node.sizes[index] ?? 0) * 100}%` }">
        <LayoutNodeView
          :node="child"
          :workspace-visible="workspaceVisible"
          :multi-pane="multiPane"
        />
      </div>
      <div
        v-if="index < node.children.length - 1"
        class="split__divider"
        role="separator"
        :aria-orientation="node.direction === 'horizontal' ? 'vertical' : 'horizontal'"
        @pointerdown="startResize($event, index)"
      />
    </template>
  </div>
</template>

<style scoped>
.split {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}
.split--vertical {
  flex-direction: column;
}
.split__child {
  display: flex;
  flex-grow: 0;
  flex-shrink: 1;
  min-width: 0;
  min-height: 0;
}
.split__divider {
  flex: none;
  background: transparent;
}
.split--horizontal > .split__divider {
  width: 8px;
  cursor: col-resize;
}
.split--vertical > .split__divider {
  height: 8px;
  cursor: row-resize;
}
.split__divider:hover {
  background: var(--accent-soft);
}
</style>
