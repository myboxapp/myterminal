<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useLibraryStore } from '../../stores/library'

const library = useLibraryStore()
const menu = ref<HTMLElement | null>(null)
const pos = ref({ x: 0, y: 0 })

function place(): void {
  const state = library.contextMenu
  const el = menu.value
  if (!state || !el) return
  const { width, height } = el.getBoundingClientRect()
  pos.value = {
    x: Math.max(4, Math.min(state.x, window.innerWidth - width - 4)),
    y: Math.max(4, Math.min(state.y, window.innerHeight - height - 4))
  }
}

function choose(action?: () => void): void {
  library.closeMenu()
  action?.()
}

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') library.closeMenu()
}

onMounted(async () => {
  pos.value = { x: library.contextMenu?.x ?? 0, y: library.contextMenu?.y ?? 0 }
  await nextTick()
  place()
  window.addEventListener('keydown', onKey, true)
  window.addEventListener('blur', library.closeMenu)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey, true)
  window.removeEventListener('blur', library.closeMenu)
})
</script>

<template>
  <div
    class="backdrop"
    @mousedown.self="library.closeMenu()"
    @contextmenu.prevent="library.closeMenu()"
  >
    <ul
      ref="menu"
      class="menu"
      role="menu"
      data-testid="context-menu"
      :style="{ left: `${pos.x}px`, top: `${pos.y}px` }"
    >
      <template v-for="(entry, i) in library.contextMenu?.entries ?? []" :key="i">
        <li v-if="entry.separator" class="menu__sep" role="separator" />
        <li v-else role="none">
          <button
            class="menu__item"
            :class="{ 'menu__item--danger': entry.danger }"
            role="menuitem"
            @click="choose(entry.action)"
          >
            <span>{{ entry.label }}</span>
            <span v-if="entry.hint" class="menu__hint">{{ entry.hint }}</span>
          </button>
        </li>
      </template>
    </ul>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 70;
}
.menu {
  position: fixed;
  min-width: 200px;
  margin: 0;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-sidebar);
  box-shadow: 0 8px 24px rgb(0 0 0 / 35%);
  list-style: none;
}
.menu__item {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  width: 100%;
  padding: 5px 10px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}
.menu__item:hover {
  background: var(--accent-soft);
}
.menu__item--danger {
  color: var(--danger);
}
.menu__hint {
  color: var(--text-muted);
  font-size: 11px;
}
.menu__sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border);
}
</style>
