<script setup lang="ts">
import { X } from '@lucide/vue'
import { SHORTCUT_HELP } from '../lib/shortcuts'

const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div class="overlay" @click.self="emit('close')" @keydown.esc="emit('close')">
    <div class="dialog" role="dialog" aria-label="Keyboard shortcuts">
      <header class="dialog__header">
        <h2>Keyboard shortcuts</h2>
        <button class="dialog__close" title="Close" @click="emit('close')"><X :size="16" /></button>
      </header>
      <table>
        <tbody>
          <tr v-for="item in SHORTCUT_HELP" :key="item.keys">
            <td class="keys">{{ item.keys }}</td>
            <td>{{ item.label }}</td>
          </tr>
          <tr>
            <td class="keys">Ctrl+click link</td>
            <td>Open link in browser</td>
          </tr>
          <tr>
            <td class="keys">Right-click</td>
            <td>Copy selection, or paste</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  background: rgb(0 0 0 / 40%);
}
.dialog {
  zoom: var(--ui-scale);
  min-width: 420px;
  padding: 16px 20px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--bg-sidebar);
}
.dialog__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.dialog__header h2 {
  margin: 0 0 8px;
  font-size: 15px;
}
.dialog__close {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 18px;
  cursor: pointer;
}
table {
  border-collapse: collapse;
  width: 100%;
}
td {
  padding: 5px 0;
  border-bottom: 1px solid var(--border);
}
.keys {
  padding-right: 24px;
  font-family: var(--font-mono);
  color: var(--text-muted);
  white-space: nowrap;
}
</style>
