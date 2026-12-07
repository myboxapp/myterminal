<script setup lang="ts">
import {
  ArrowUp,
  Download,
  File,
  FileQuestionMark,
  Folder,
  House,
  Link,
  RefreshCw,
  Upload,
  X
} from '@lucide/vue'
import type { Component } from 'vue'
import { computed, ref } from 'vue'
import {
  fileNameSchema,
  formatBytes,
  formatMode,
  parseMode,
  type RemoteEntry
} from '@shared/remote'
import { shellQuote } from '@shared/ssh'
import { useLibraryStore } from '../../stores/library'
import { useRemoteStore } from '../../stores/remote'
import { useWorkspaceStore } from '../../stores/workspaces'

const props = defineProps<{ sessionId: string }>()
const remote = useRemoteStore()
const library = useLibraryStore()
const workspaces = useWorkspaceStore()

const state = computed(() => remote.filesOf(props.sessionId))
const anchor = ref<string | null>(null)
const dropTarget = ref<string | null>(null)
const sessionTransfers = computed(() =>
  [...remote.transfers.values()].filter((t) => t.sessionId === props.sessionId).reverse()
)

const isDir = (e: RemoteEntry) => e.type === 'dir' || e.linkToDir
const ICON: Record<RemoteEntry['type'], Component> = {
  dir: Folder,
  file: File,
  link: Link,
  other: FileQuestionMark
}
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' })

function select(entry: RemoteEntry, event: MouseEvent): void {
  const selected = new Set(state.value.selected)
  if (event.shiftKey && anchor.value) {
    const names = state.value.entries.map((e) => e.path)
    const [a, b] = [names.indexOf(anchor.value), names.indexOf(entry.path)].sort((x, y) => x - y)
    for (const p of names.slice(a, (b as number) + 1)) selected.add(p)
  } else if (event.ctrlKey || event.metaKey) {
    if (selected.has(entry.path)) selected.delete(entry.path)
    else selected.add(entry.path)
    anchor.value = entry.path
  } else {
    selected.clear()
    selected.add(entry.path)
    anchor.value = entry.path
  }
  state.value.selected = selected
}

function selectedPaths(entry?: RemoteEntry): string[] {
  if (entry && !state.value.selected.has(entry.path)) return [entry.path]
  return [...state.value.selected]
}

function open(entry: RemoteEntry): void {
  if (isDir(entry)) void remote.navigate(props.sessionId, entry.path)
  else void remote.download(props.sessionId, [entry.path])
}

async function newFolder(): Promise<void> {
  const name = await library.prompt('New folder', 'Folder name')
  if (!name) return
  const valid = fileNameSchema.safeParse(name)
  if (!valid.success) state.value.error = 'Not a valid folder name.'
  else await remote.mkdir(props.sessionId, valid.data)
}

async function rename(entry: RemoteEntry): Promise<void> {
  const name = await library.prompt('Rename', 'New name', entry.name)
  if (!name || name === entry.name) return
  const valid = fileNameSchema.safeParse(name)
  if (!valid.success) state.value.error = 'Not a valid name.'
  else await remote.rename(props.sessionId, entry.path, valid.data)
}

async function remove(paths: string[]): Promise<void> {
  if (!paths.length) return
  const names = paths.map((p) => p.split('/').pop()).join(', ')
  const ok = await library.confirm(
    'Delete on the server',
    `Delete ${paths.length === 1 ? names : `${paths.length} items (${names})`}? Folders are deleted with everything in them. This can't be undone.`
  )
  if (ok) await remote.remove(props.sessionId, paths)
}

async function permissions(entry: RemoteEntry): Promise<void> {
  const text = await library.prompt(
    `Permissions of ${entry.name}`,
    `Octal (e.g. 644) or rwxr-xr-x. Now: ${(entry.mode & 0o777).toString(8)} (${formatMode(entry.mode)})`,
    (entry.mode & 0o777).toString(8)
  )
  if (text === null) return
  const mode = parseMode(text)
  if (mode === null) state.value.error = 'Permissions must look like 644 or rw-r--r--.'
  else await remote.chmod(props.sessionId, entry.path, mode)
}

/** Types `cd <folder>` in the SSH tab (the tab must be the active one, which it is). */
function cdHere(path: string): void {
  workspaces.sendToActive(`cd ${shellQuote(path)}`, true)
}

function menu(entry: RemoteEntry, event: MouseEvent): void {
  if (!state.value.selected.has(entry.path)) select(entry, event)
  const paths = selectedPaths(entry)
  const single = paths.length === 1
  library.openMenu(event.clientX, event.clientY, [
    ...(single && isDir(entry)
      ? [
          { label: 'Open', action: () => open(entry) },
          { label: 'cd here in the terminal', action: () => cdHere(entry.path) }
        ]
      : []),
    {
      label: single ? 'Download...' : `Download ${paths.length} items...`,
      action: () => void remote.download(props.sessionId, paths)
    },
    ...(single
      ? [
          { label: 'Rename...', hint: 'F2', action: () => void rename(entry) },
          { label: 'Permissions...', action: () => void permissions(entry) },
          {
            label: 'Copy path',
            action: () => void window.api.clipboard.writeText(entry.path)
          },
          {
            label: 'Paste path into terminal',
            action: () => workspaces.sendToActive(shellQuote(entry.path), false)
          }
        ]
      : []),
    { separator: true, label: '' },
    {
      label: single ? 'Delete' : `Delete ${paths.length} items`,
      hint: 'Del',
      danger: true,
      action: () => void remove(paths)
    }
  ])
}

function backgroundMenu(event: MouseEvent): void {
  library.openMenu(event.clientX, event.clientY, [
    { label: 'New folder...', action: () => void newFolder() },
    {
      label: 'Upload files...',
      action: () => void remote.upload(props.sessionId, { pick: 'files' })
    },
    {
      label: 'Upload a folder...',
      action: () => void remote.upload(props.sessionId, { pick: 'folder' })
    },
    { label: 'Refresh', action: () => void remote.refresh(props.sessionId) },
    { separator: true, label: '' },
    { label: 'cd here in the terminal', action: () => cdHere(state.value.path) }
  ])
}

function onKey(event: KeyboardEvent): void {
  const entries = state.value.entries
  const current = entries.find((e) => e.path === anchor.value)
  if (event.key === 'Enter' && current) open(current)
  else if (event.key === 'Backspace') void remote.up(props.sessionId)
  else if (event.key === 'Delete') void remove([...state.value.selected])
  else if (event.key === 'F2' && current) void rename(current)
  else if (event.key === 'F5') void remote.refresh(props.sessionId)
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    const index = entries.findIndex((e) => e.path === anchor.value)
    const next =
      entries[
        Math.max(0, Math.min(entries.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
      ]
    if (next) {
      state.value.selected = new Set([next.path])
      anchor.value = next.path
      document
        .querySelector(`[data-remote-path="${CSS.escape(next.path)}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    }
  } else if (event.key === 'a' && (event.ctrlKey || event.metaKey)) {
    state.value.selected = new Set(entries.map((e) => e.path))
  } else return
  event.preventDefault()
}

// ---- drag and drop from the file manager ----

function hasFiles(event: DragEvent): boolean {
  return [...(event.dataTransfer?.types ?? [])].includes('Files')
}

function onDragOver(event: DragEvent, folder: string | null): void {
  if (!hasFiles(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  dropTarget.value = folder ?? state.value.path
}

async function onDrop(event: DragEvent, folder: string | null): Promise<void> {
  if (!hasFiles(event)) return
  event.preventDefault()
  dropTarget.value = null
  const dir = folder ?? state.value.path
  const files = [...(event.dataTransfer?.files ?? [])]
  const localPaths = files.map((f) => window.api.sftp.pathForFile(f)).filter((p) => !!p)
  if (!localPaths.length) return
  if (dir === state.value.path) {
    const existing = new Set(state.value.entries.map((e) => e.name))
    const clashes = files.map((f) => f.name).filter((n) => existing.has(n))
    if (clashes.length) {
      const ok = await library.confirm(
        'Replace files?',
        `${clashes.join(', ')} already ${clashes.length === 1 ? 'exists' : 'exist'} in ${dir}. Uploading replaces ${clashes.length === 1 ? 'it' : 'them'}.`,
        'Replace',
        true
      )
      if (!ok) return
    }
  }
  await remote.upload(props.sessionId, { localPaths }, dir)
}

function percent(done: number, total: number): number {
  return total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0
}
</script>

<template>
  <div class="files" data-testid="sftp-panel">
    <div class="toolbar">
      <button
        class="mt-icon-btn"
        title="Up (Backspace)"
        data-testid="sftp-up"
        @click="remote.up(sessionId)"
      >
        <ArrowUp :size="14" />
      </button>
      <button class="mt-icon-btn" title="Home folder" @click="remote.navigate(sessionId)">
        <House :size="14" />
      </button>
      <button class="mt-icon-btn" title="Refresh (F5)" @click="remote.refresh(sessionId)">
        <RefreshCw :size="13" />
      </button>
      <input
        v-model="state.pathDraft"
        class="path mt-mono"
        spellcheck="false"
        aria-label="Remote folder"
        data-testid="sftp-path"
        @keydown.enter="remote.navigate(sessionId, state.pathDraft)"
        @keydown.esc="state.pathDraft = state.path"
      />
    </div>
    <div class="toolbar">
      <button
        class="mt-btn small"
        data-testid="sftp-upload"
        @click="remote.upload(sessionId, { pick: 'files' })"
      >
        Upload
      </button>
      <button class="mt-btn small" @click="remote.upload(sessionId, { pick: 'folder' })">
        Upload folder
      </button>
      <button class="mt-btn small" data-testid="sftp-mkdir" @click="newFolder">New folder</button>
      <button
        class="mt-btn small"
        :disabled="state.selected.size === 0"
        data-testid="sftp-download"
        @click="remote.download(sessionId, [...state.selected])"
      >
        Download
      </button>
    </div>
    <p v-if="state.error" class="mt-error" role="alert" data-testid="sftp-error">
      {{ state.error }}
    </p>

    <div
      class="list"
      :class="{ 'list--drop': dropTarget === state.path }"
      tabindex="0"
      data-testid="sftp-list"
      @keydown="onKey"
      @dragover="onDragOver($event, null)"
      @dragleave.self="dropTarget = null"
      @drop="onDrop($event, null)"
      @contextmenu.self.prevent="backgroundMenu"
    >
      <p v-if="state.loading && !state.entries.length" class="empty">Loading...</p>
      <p
        v-else-if="!state.entries.length && !state.loading"
        class="empty"
        @contextmenu.prevent="backgroundMenu"
      >
        Empty folder. Drop files here to upload them.
      </p>
      <div
        v-for="entry in state.entries"
        :key="entry.path"
        class="row"
        :class="{
          'row--selected': state.selected.has(entry.path),
          'row--drop': dropTarget === entry.path
        }"
        :title="`${entry.path}\n${formatMode(entry.mode)} · ${formatBytes(entry.size)}`"
        data-testid="sftp-entry"
        :data-remote-path="entry.path"
        :data-name="entry.name"
        @click="select(entry, $event)"
        @dblclick="open(entry)"
        @contextmenu.prevent.stop="menu(entry, $event)"
        @dragover.stop="isDir(entry) ? onDragOver($event, entry.path) : onDragOver($event, null)"
        @drop.stop="onDrop($event, isDir(entry) ? entry.path : null)"
      >
        <span class="row__icon"><component :is="ICON[entry.type]" :size="14" /></span>
        <span class="row__name">{{ entry.name }}</span>
        <span class="row__size">{{ isDir(entry) ? '' : formatBytes(entry.size) }}</span>
        <span class="row__date">{{ dateFormat.format(entry.mtime) }}</span>
      </div>
    </div>

    <section v-if="sessionTransfers.length" class="transfers" aria-label="Transfers">
      <header class="transfers__head">
        <span>Transfers</span>
        <button class="link" @click="remote.clearFinishedTransfers()">Clear finished</button>
      </header>
      <div
        v-for="t in sessionTransfers"
        :key="t.id"
        class="transfer"
        :data-state="t.state"
        data-testid="sftp-transfer"
        :data-transfer-name="t.name"
      >
        <span class="transfer__dir"
          ><component :is="t.direction === 'upload' ? Upload : Download" :size="13"
        /></span>
        <span class="transfer__main">
          <span
            class="transfer__name"
            :title="`${t.direction === 'upload' ? 'To' : 'Into'} ${t.destination}`"
            >{{ t.name }}</span
          >
          <span class="bar"
            ><span class="bar__fill" :style="{ width: `${percent(t.doneBytes, t.totalBytes)}%` }"
          /></span>
          <span class="transfer__info">
            <template v-if="t.state === 'running'"
              >{{ formatBytes(t.doneBytes) }} of {{ formatBytes(t.totalBytes) }}</template
            >
            <template v-else-if="t.state === 'done'"
              >Done · {{ t.files }} {{ t.files === 1 ? 'file' : 'files' }},
              {{ formatBytes(t.totalBytes) }}</template
            >
            <template v-else-if="t.state === 'cancelled'">Cancelled</template>
            <template v-else>{{ t.error ?? 'Failed' }}</template>
          </span>
        </span>
        <button
          v-if="t.state === 'running'"
          class="mt-icon-btn"
          title="Cancel"
          @click="remote.cancelTransfer(t)"
        >
          <X :size="13" />
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.files {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
  height: 100%;
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}
.path {
  flex: 1;
  min-width: 0;
  padding: 3px 6px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--text);
  font-size: 12px;
}
.small {
  padding: 3px 8px;
  font-size: 12px;
}
.list {
  flex: 1;
  min-height: 80px;
  border: 1px solid var(--border);
  border-radius: 6px;
  overflow-y: auto;
  outline: none;
}
.list:focus-visible {
  border-color: var(--accent);
}
.list--drop {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.empty {
  margin: 0;
  padding: 10px;
  color: var(--text-muted);
  font-size: 12px;
}
.row {
  display: grid;
  grid-template-columns: 20px 1fr auto auto;
  gap: 8px;
  align-items: center;
  padding: 3px 8px;
  font-size: 12px;
  cursor: default;
}
.row:hover {
  background: var(--hover);
}
.row--selected {
  background: var(--accent-soft);
}
.row--drop {
  box-shadow: inset 0 0 0 1px var(--accent);
}
.row__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row__size,
.row__date {
  color: var(--text-muted);
  font-size: 11px;
  white-space: nowrap;
}
.transfers {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 35%;
  overflow-y: auto;
}
.transfers__head {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-muted);
}
.link {
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 11px;
  text-transform: none;
  letter-spacing: 0;
  cursor: pointer;
}
.transfer {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 12px;
}
.transfer__dir {
  color: var(--text-muted);
}
.transfer__main {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.transfer__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.transfer__info {
  font-size: 11px;
  color: var(--text-muted);
}
.transfer[data-state='failed'] .transfer__info {
  color: var(--danger);
}
.transfer[data-state='done'] .transfer__info {
  color: var(--ok);
}
.bar {
  height: 3px;
  border-radius: 2px;
  background: var(--border);
  overflow: hidden;
}
.bar__fill {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width 0.15s;
}
.transfer[data-state='done'] .bar__fill {
  background: var(--ok);
}
.transfer[data-state='failed'] .bar__fill {
  background: var(--danger);
}
</style>
