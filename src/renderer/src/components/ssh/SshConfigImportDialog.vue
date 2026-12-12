<script setup lang="ts">
import { computed, ref } from 'vue'
import { serverAddress } from '@shared/ssh'
import { useSshStore } from '../../stores/ssh'

const ssh = useSshStore()
const preview = ssh.configPreview!
const selected = ref<Set<string>>(
  new Set(preview.hosts.filter((h) => !h.exists).map((h) => h.alias))
)
const intoFolder = ref(true)
const folderName = ref('SSH config')
const busy = ref(false)

const importable = computed(() => preview.hosts.filter((h) => !h.exists))
const allSelected = computed(
  () => importable.value.length > 0 && importable.value.every((h) => selected.value.has(h.alias))
)

function toggle(alias: string): void {
  const next = new Set(selected.value)
  if (next.has(alias)) next.delete(alias)
  else next.add(alias)
  selected.value = next
}

function toggleAll(): void {
  selected.value = allSelected.value ? new Set() : new Set(importable.value.map((h) => h.alias))
}

async function save(): Promise<void> {
  if (busy.value || selected.value.size === 0) return
  busy.value = true
  try {
    await ssh.importConfig(
      [...selected.value],
      intoFolder.value ? folderName.value.trim() || 'SSH config' : undefined
    )
  } finally {
    busy.value = false
  }
}

function close(): void {
  ssh.configPreview = null
}
</script>

<template>
  <div class="mt-overlay" @mousedown.self="close">
    <form
      class="mt-dialog dialog"
      role="dialog"
      aria-label="Import servers from SSH config"
      data-testid="ssh-config-import"
      @submit.prevent="save"
      @keydown.esc.stop="close"
    >
      <h2>Import servers from {{ preview.path }}</h2>
      <p class="hint">
        Each <code>Host</code> entry becomes a saved server. Key files are referenced by path, and
        <code>ProxyJump</code> hosts from the same file become jump hosts.
      </p>

      <label class="all">
        <input type="checkbox" :checked="allSelected" @change="toggleAll" />
        Select all ({{ importable.length }})
      </label>
      <ul class="list">
        <li v-for="host in preview.hosts" :key="host.alias" :class="{ dim: host.exists }">
          <label>
            <input
              type="checkbox"
              :disabled="host.exists"
              :checked="selected.has(host.alias)"
              :data-alias="host.alias"
              @change="toggle(host.alias)"
            />
            <span class="alias">{{ host.alias }}</span>
            <span class="addr">{{ serverAddress(host) }}</span>
            <span v-if="host.jumpAlias" class="note">via {{ host.jumpAlias }}</span>
            <span v-if="host.keyPath" class="note">{{ host.keyPath }}</span>
            <span v-if="host.exists" class="note">already saved</span>
          </label>
        </li>
      </ul>

      <label class="all">
        <input v-model="intoFolder" type="checkbox" />
        Put them in a new folder
        <input v-if="intoFolder" v-model="folderName" class="mt-input folder" maxlength="64" />
      </label>

      <p v-if="ssh.error" class="mt-error">{{ ssh.error }}</p>
      <div class="mt-actions">
        <button type="button" class="mt-btn" @click="close">Cancel</button>
        <button
          type="submit"
          class="mt-btn mt-btn--primary"
          :disabled="busy || selected.size === 0"
          data-testid="ssh-config-import-apply"
        >
          Import {{ selected.size }}
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.dialog {
  width: min(640px, calc((100vw - 48px) / var(--ui-scale)));
}
.hint {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}
.hint code {
  font-family: var(--font-mono);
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
.dim {
  opacity: 0.55;
}
.alias {
  font-weight: 600;
}
.addr {
  font-family: var(--font-mono);
  color: var(--text-muted);
}
.note {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-muted);
}
.note + .note {
  margin-left: 8px;
}
.all {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.folder {
  width: 200px;
}
</style>
