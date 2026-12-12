<script setup lang="ts">
import { computed, ref } from 'vue'
import { useLibraryStore } from '../../stores/library'
import { useSshStore } from '../../stores/ssh'
import LibBadge from '../library/LibBadge.vue'

const ssh = useSshStore()
const library = useLibraryStore()
const request = ssh.runRequest!
const selected = ref<Set<string>>(new Set())
const filter = ref('')

const servers = computed(() => {
  const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean)
  return ssh.servers().filter((s) => {
    const labels = s.labelIds.map((id) => library.labelById.get(id)?.name ?? '').join(' ')
    const text = `${s.title} ${s.preview} ${labels}`.toLowerCase()
    return words.every((w) => text.includes(w))
  })
})

function toggle(id: string): void {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selected.value = next
}

function selectVisible(): void {
  const next = new Set(selected.value)
  for (const s of servers.value) next.add(s.id)
  selected.value = next
}

function close(): void {
  ssh.runRequest = null
}

async function run(): Promise<void> {
  if (selected.value.size === 0) return
  await ssh.runOnServers(request, [...selected.value])
}
</script>

<template>
  <div class="mt-overlay" @mousedown.self="close">
    <form
      class="mt-dialog dialog"
      role="dialog"
      aria-label="Run on servers"
      data-testid="run-on-servers"
      @submit.prevent="run"
      @keydown.esc.stop="close"
    >
      <h2>Run “{{ request.title }}” on servers</h2>
      <p class="hint">
        Each server opens in its own tab of a new workspace, runs the
        {{ request.kind }} and shows its exit code. Press Enter in a tab afterwards for a shell.
      </p>
      <div class="filter">
        <input
          v-model="filter"
          class="mt-input"
          placeholder="Filter by name, host or label (e.g. prod)"
          spellcheck="false"
        />
        <button type="button" class="mt-btn" @click="selectVisible">Select shown</button>
      </div>
      <ul class="list">
        <li v-for="server in servers" :key="server.id">
          <label>
            <input
              type="checkbox"
              :checked="selected.has(server.id)"
              :data-server-id="server.id"
              @change="toggle(server.id)"
            />
            <span class="title">{{ server.title }}</span>
            <span class="addr">{{ server.preview }}</span>
            <span class="badges">
              <template v-for="id in server.labelIds" :key="id">
                <LibBadge
                  v-if="library.labelById.get(id)"
                  :name="library.labelById.get(id)!.name"
                  :color="library.labelById.get(id)!.color"
                />
              </template>
            </span>
          </label>
        </li>
        <li v-if="!servers.length" class="empty">No saved servers match.</li>
      </ul>
      <div class="mt-actions">
        <button type="button" class="mt-btn" @click="close">Cancel</button>
        <button
          type="submit"
          class="mt-btn mt-btn--primary"
          :disabled="selected.size === 0"
          data-testid="run-on-servers-apply"
        >
          Run on {{ selected.size }} server{{ selected.size === 1 ? '' : 's' }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.dialog {
  width: min(620px, calc((100vw - 48px) / var(--ui-scale)));
}
.hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.filter {
  display: flex;
  gap: 8px;
}
.filter .mt-input {
  flex: 1;
}
.list {
  max-height: calc(45vh / var(--ui-scale));
  margin: 0;
  padding: 0;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: 6px;
  list-style: none;
}
.list li label {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 8px;
  font-size: 12px;
}
.list li + li {
  border-top: 1px solid var(--border);
}
.title {
  font-weight: 600;
}
.addr {
  font-family: var(--font-mono);
  color: var(--text-muted);
}
.badges {
  display: flex;
  gap: 4px;
  margin-left: auto;
}
.empty {
  padding: 8px;
  color: var(--text-muted);
  font-size: 12px;
}
</style>
