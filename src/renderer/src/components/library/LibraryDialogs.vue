<script setup lang="ts">
import { useLibraryStore } from '../../stores/library'
import CommandPalette from './CommandPalette.vue'
import ConfirmDialog from './ConfirmDialog.vue'
import ContextMenu from './ContextMenu.vue'
import HistoryImportDialog from './HistoryImportDialog.vue'
import ImportDialog from './ImportDialog.vue'
import ItemEditor from './ItemEditor.vue'
import LabelManager from './LabelManager.vue'
import PlaceholderDialog from './PlaceholderDialog.vue'
import PromptDialog from './PromptDialog.vue'
import { useSshStore } from '../../stores/ssh'
import QuickConnectDialog from '../ssh/QuickConnectDialog.vue'
import RunOnServersDialog from '../ssh/RunOnServersDialog.vue'
import ServerEditor from '../ssh/ServerEditor.vue'
import SshConfigImportDialog from '../ssh/SshConfigImportDialog.vue'

const library = useLibraryStore()
const ssh = useSshStore()
</script>

<template>
  <CommandPalette v-if="library.paletteOpen" />
  <ItemEditor v-if="library.editor" :key="library.editor.id ?? 'new'" />
  <ImportDialog v-if="library.importPreview" :key="library.importPreview.token" />
  <HistoryImportDialog v-if="library.history" />
  <ServerEditor v-if="ssh.editor" :key="ssh.editor.id ?? 'new-server'" />
  <QuickConnectDialog v-if="ssh.quickConnectOpen" />
  <SshConfigImportDialog v-if="ssh.configPreview" />
  <RunOnServersDialog v-if="ssh.runRequest" :key="ssh.runRequest.itemId" />
  <LabelManager v-if="library.labelManagerOpen" />
  <PlaceholderDialog v-if="library.placeholderRequest" :key="library.placeholderRequest.title" />
  <PromptDialog v-if="library.promptRequest" :key="library.promptRequest.title" />
  <ConfirmDialog v-if="library.confirmRequest" :key="library.confirmRequest.message" />
  <ContextMenu
    v-if="library.contextMenu"
    :key="`${library.contextMenu.x},${library.contextMenu.y}`"
  />
</template>
