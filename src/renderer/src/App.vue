<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { useAppStore } from './stores/app'
import AppSidebar from './components/AppSidebar.vue'
import PaneArea from './components/PaneArea.vue'
import StatusBar from './components/StatusBar.vue'

const store = useAppStore()

function onKeydown(event: KeyboardEvent): void {
  const mod = event.ctrlKey || event.metaKey
  if (mod && event.shiftKey && event.key.toLowerCase() === 'b') {
    event.preventDefault()
    store.toggleSidebar()
  } else if (mod && event.shiftKey && event.key.toLowerCase() === 'n') {
    event.preventDefault()
    void window.api.window.open()
  }
}

onMounted(() => {
  void store.load()
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="shell" :class="{ 'shell--no-sidebar': !store.sidebarVisible }">
    <AppSidebar v-if="store.sidebarVisible" class="shell__sidebar" />
    <PaneArea class="shell__main" />
    <StatusBar class="shell__status" />
  </div>
</template>

<style scoped>
.shell {
  display: grid;
  grid-template-columns: var(--sidebar-width) 1fr;
  grid-template-rows: 1fr var(--statusbar-height);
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
.shell__sidebar {
  grid-area: sidebar;
}
.shell__main {
  grid-area: main;
}
.shell__status {
  grid-area: status;
}
</style>
