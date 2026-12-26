<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useWorkspaceStore } from '../stores/workspaces'

const props = defineProps<{ sessionId: string; visible: boolean }>()
const store = useWorkspaceStore()
const container = ref<HTMLDivElement | null>(null)
let observer: ResizeObserver | null = null
let frame = 0

function scheduleFit(): void {
  cancelAnimationFrame(frame)
  frame = requestAnimationFrame(() => store.registry.fit(props.sessionId))
}

onMounted(() => {
  if (!container.value) return
  store.registry.create(props.sessionId)
  store.registry.attach(props.sessionId, container.value)
  observer = new ResizeObserver(scheduleFit)
  observer.observe(container.value)
})

watch(
  () => props.visible,
  (visible) => {
    if (visible) scheduleFit()
  }
)

onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(frame)
})
</script>

<template>
  <div ref="container" class="terminal-container" :data-session="sessionId" />
</template>

<style scoped>
.terminal-container {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.terminal-container :deep(.terminal-host) {
  width: 100%;
  height: 100%;
}
/* Minimum gap around the text. The left matches the 14px strip the fit addon keeps
   free for the scrollbar on the right; the registry evens out any leftover width. */
.terminal-container :deep(.xterm) {
  padding: 6px 0 6px 14px;
}
/* xterm's stylesheet gives this empty layer a black background and a scrollbar
   gutter, which would show in the gap around the text. Its real scrollbar is separate. */
.terminal-container :deep(.xterm .xterm-viewport) {
  background-color: transparent;
  overflow-y: hidden;
}
</style>
