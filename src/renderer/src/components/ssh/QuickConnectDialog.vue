<script setup lang="ts">
import { Play, Server } from '@lucide/vue'
import { computed, onMounted, ref } from 'vue'
import { serverAddress } from '@shared/ssh'
import { useLibraryStore } from '../../stores/library'
import { useSshStore } from '../../stores/ssh'

const ssh = useSshStore()
const library = useLibraryStore()
const text = ref('')
const input = ref<HTMLInputElement | null>(null)
const selected = ref(0)

const parsed = computed(() => ssh.parse(text.value))
/** Saved servers matching what is typed, so the box doubles as a server picker. */
const matches = computed(() => {
  const words = text.value.toLowerCase().split(/\s+/).filter(Boolean)
  return ssh
    .servers()
    .filter((s) =>
      words.every((w) => s.title.toLowerCase().includes(w) || s.preview.toLowerCase().includes(w))
    )
    .sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite) || b.useCount - a.useCount)
    .slice(0, 8)
})
const quickIndex = computed(() => matches.value.length)

function close(): void {
  ssh.quickConnectOpen = false
}

function choose(index: number): void {
  const server = matches.value[index]
  if (server) {
    close()
    ssh.connect(server.id)
  } else if (parsed.value) {
    const target = parsed.value
    close()
    ssh.quickConnect(target)
  }
}

function saveToLibrary(): void {
  const target = parsed.value
  if (!target) return
  close()
  ssh.newServer({
    host: target.host,
    port: target.port,
    username: target.username ?? '',
    title: target.username ? serverAddress({ ...target, username: target.username }) : target.host
  })
}

function onKey(event: KeyboardEvent): void {
  const count = matches.value.length + (parsed.value ? 1 : 0)
  if (event.key === 'ArrowDown') selected.value = count ? (selected.value + 1) % count : 0
  else if (event.key === 'ArrowUp')
    selected.value = count ? (selected.value - 1 + count) % count : 0
  else if (event.key === 'Enter') {
    if (event.ctrlKey) saveToLibrary()
    else choose(selected.value)
  } else return
  event.preventDefault()
}

function onInput(): void {
  // Prefer the typed address once it no longer matches a saved server.
  selected.value = matches.value.length ? 0 : quickIndex.value
}

onMounted(() => input.value?.focus())
</script>

<template>
  <div class="mt-overlay quick-overlay" @mousedown.self="close">
    <div
      class="mt-dialog quick"
      role="dialog"
      aria-label="Connect to a server"
      data-testid="quick-connect"
      @keydown.esc.stop="close"
    >
      <input
        ref="input"
        v-model="text"
        class="mt-input mt-mono"
        placeholder="user@host:port, or search saved servers"
        spellcheck="false"
        data-testid="quick-connect-input"
        @keydown="onKey"
        @input="onInput"
      />
      <ul class="list" role="listbox">
        <li
          v-for="(server, i) in matches"
          :key="server.id"
          role="option"
          class="row"
          :class="{ 'row--on': selected === i }"
          :aria-selected="selected === i"
          @mouseenter="selected = i"
          @click="choose(i)"
        >
          <span class="row__icon"><Server :size="14" /></span>
          <span class="row__title">{{ server.title }}</span>
          <span class="row__hint">{{ server.preview }}</span>
        </li>
        <li
          v-if="parsed"
          role="option"
          class="row"
          :class="{ 'row--on': selected === quickIndex }"
          :aria-selected="selected === quickIndex"
          data-testid="quick-connect-new"
          @mouseenter="selected = quickIndex"
          @click="choose(quickIndex)"
        >
          <span class="row__icon"><Play :size="13" fill="currentColor" /></span>
          <span class="row__title">
            Connect to
            {{ parsed.username ? `${parsed.username}@` : '' }}{{ parsed.host
            }}{{ parsed.port !== 22 ? `:${parsed.port}` : '' }}
          </span>
          <button class="link" @click.stop="saveToLibrary">Save to library (Ctrl+Enter)</button>
        </li>
        <li v-if="!parsed && !matches.length" class="empty">
          {{
            text.trim()
              ? 'Not a host name. Try user@host or user@host:2222.'
              : library.items.some((i) => i.kind === 'server')
                ? 'Type to search your servers, or enter user@host.'
                : 'Enter user@host to connect. Save servers to the library to reuse them.'
          }}
        </li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.quick-overlay {
  place-items: start center;
  padding-top: 12vh;
}
.quick {
  width: min(560px, calc((100vw - 48px) / var(--ui-scale)));
  gap: 8px;
}
.list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 5px;
  cursor: pointer;
}
.row--on {
  background: var(--accent-soft);
}
.row__icon {
  width: 18px;
  color: var(--text-muted);
  text-align: center;
}
.row__title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row__hint {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
}
.link {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
}
.empty {
  padding: 6px 8px;
  color: var(--text-muted);
  font-size: 12px;
}
</style>
