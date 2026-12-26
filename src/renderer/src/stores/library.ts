import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import {
  parseSearchQuery,
  type BadgeColor,
  type Folder,
  type Item,
  type ItemKind,
  type ItemSummary,
  type Label,
  type LibrarySnapshot,
  type PromptSettings,
  type ScriptLanguage,
  type Tag
} from '@shared/library'
import {
  fillPlaceholders,
  findBuiltins,
  findPlaceholders,
  timeBuiltins,
  type BuiltinVariable,
  type Placeholder
} from '@shared/placeholders'
import type { IpcResponse, IpcResult } from '@shared/ipc-contract'
import type { ExportFormat, ImportMode, ImportSummary } from '@shared/exchange'
import { useAiStore } from './ai'
import { useSshStore } from './ssh'
import { useWorkspaceStore } from './workspaces'

/** How a saved item is sent to a terminal. */
export type RunMode = 'auto' | 'run' | 'paste' | 'newTab'

/** What the item editor works on: an existing item, or a new one with prefilled fields. */
export interface ItemDraft {
  id?: string
  kind: ItemKind
  folderId: string | null
  title: string
  body: string
  description: string
  language: ScriptLanguage | null
  isFavorite: boolean
  labelIds: string[]
  tagNames: string[]
  /** For kind "prompt". */
  prompt?: PromptSettings
}

export interface PlaceholderRequest {
  title: string
  placeholders: Placeholder[]
  initial: Record<string, string>
  body: string
  /** Built-in values already worked out, for the preview. */
  builtins: Partial<Record<BuiltinVariable, string>>
  resolve: (values: Record<string, string> | null) => void
}

/** An item's text with its variables filled in. */
export interface ResolvedText {
  /** What runs. */
  text: string
  /** The same with secrets masked, for confirmations. */
  display: string
}

export interface PromptRequest {
  title: string
  label: string
  value: string
  resolve: (value: string | null) => void
}

export interface ConfirmRequest {
  title: string
  message: string
  confirmLabel: string
  danger: boolean
  resolve: (ok: boolean) => void
}

export interface MenuEntry {
  label: string
  hint?: string
  danger?: boolean
  separator?: boolean
  action?: () => void
}

export interface ContextMenuState {
  x: number
  y: number
  entries: MenuEntry[]
}

export type ImportPreview = NonNullable<IpcResponse<'library:importOpen'>>
export type ShellHistory = IpcResponse<'library:readHistory'>

const EXPANDED_KEY = 'shellcraft.library.expanded'
const PLACEHOLDER_KEY = 'shellcraft.library.placeholderValues'
const DANGEROUS_LABEL = 'dangerous'

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export const useLibraryStore = defineStore('library', () => {
  const folders = shallowRef<Folder[]>([])
  const labels = shallowRef<Label[]>([])
  const tags = shallowRef<Tag[]>([])
  const items = shallowRef<ItemSummary[]>([])
  const loaded = ref(false)
  const error = ref<string | null>(null)

  const query = ref('')
  const activeLabelIds = ref<string[]>([])
  const results = shallowRef<ItemSummary[] | null>(null)
  const expanded = ref<Set<string>>(new Set(loadJson<string[]>(EXPANDED_KEY, [])))

  // Dialogs and menus (one of each at a time).
  const editor = ref<ItemDraft | null>(null)
  const labelManagerOpen = ref(false)
  const paletteOpen = ref(false)
  const placeholderRequest = shallowRef<PlaceholderRequest | null>(null)
  const promptRequest = shallowRef<PromptRequest | null>(null)
  const confirmRequest = shallowRef<ConfirmRequest | null>(null)
  const contextMenu = shallowRef<ContextMenuState | null>(null)
  const searchFocusRequest = ref(0)
  const importPreview = shallowRef<ImportPreview | null>(null)
  const history = shallowRef<ShellHistory | null>(null)
  const notice = ref<string | null>(null)

  const labelById = computed(() => new Map(labels.value.map((l) => [l.id, l])))
  const tagById = computed(() => new Map(tags.value.map((t) => [t.id, t])))
  const searching = computed(() => query.value.trim() !== '' || activeLabelIds.value.length > 0)

  function unwrap<T>(result: IpcResult<T>): T | null {
    if (result.ok) {
      error.value = null
      return result.data
    }
    error.value = result.error.message
    return null
  }

  function applySnapshot(snapshot: LibrarySnapshot): void {
    folders.value = snapshot.folders
    labels.value = snapshot.labels
    tags.value = snapshot.tags
    items.value = snapshot.items
    loaded.value = true
  }

  async function refresh(): Promise<void> {
    const snapshot = unwrap(await window.api.library.snapshot())
    if (snapshot) applySnapshot(snapshot)
    if (searching.value) await runSearch()
  }

  /** Forgets the library in this window (it was locked) and closes what shows it. */
  function clear(): void {
    folders.value = []
    labels.value = []
    tags.value = []
    items.value = []
    results.value = null
    loaded.value = false
    editor.value = null
    labelManagerOpen.value = false
    paletteOpen.value = false
    importPreview.value = null
    history.value = null
    placeholderRequest.value?.resolve(null)
    promptRequest.value?.resolve(null)
    confirmRequest.value?.resolve(false)
  }

  let unsubscribe: (() => void) | null = null
  async function init(): Promise<void> {
    unsubscribe ??= window.api.library.onChanged(() => void refresh())
    await refresh()
  }

  // ---- search ----------------------------------------------------------------

  let searchSeq = 0
  async function search(text: string, labelIds: string[] = [], limit = 100) {
    const parsed = parseSearchQuery(text)
    const result = await window.api.library.search({
      text: parsed.text,
      kinds: parsed.kinds,
      labelNames: parsed.labelNames,
      tagNames: parsed.tagNames,
      favoritesOnly: parsed.favoritesOnly,
      labelIds: [...labelIds],
      limit
    })
    return unwrap(result) ?? []
  }

  async function runSearch(): Promise<void> {
    if (!searching.value) {
      results.value = null
      return
    }
    const seq = ++searchSeq
    const found = await search(query.value, activeLabelIds.value)
    if (seq === searchSeq) results.value = found
  }

  let searchTimer: ReturnType<typeof setTimeout> | undefined
  function setQuery(value: string): void {
    query.value = value
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => void runSearch(), 120)
  }

  function toggleLabelFilter(id: string): void {
    const list = activeLabelIds.value
    activeLabelIds.value = list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
    void runSearch()
  }

  function clearSearch(): void {
    query.value = ''
    activeLabelIds.value = []
    results.value = null
  }

  function focusSearch(): void {
    searchFocusRequest.value++
  }

  // ---- tree ----------------------------------------------------------------

  function childFolders(parentId: string | null): Folder[] {
    return folders.value
      .filter((f) => f.parentId === parentId)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
  }

  function folderItems(folderId: string | null): ItemSummary[] {
    return items.value
      .filter((i) => i.folderId === folderId)
      .sort(
        (a, b) =>
          Number(b.isFavorite) - Number(a.isFavorite) ||
          a.sortOrder - b.sortOrder ||
          a.title.localeCompare(b.title)
      )
  }

  function toggleFolder(id: string, open?: boolean): void {
    const next = new Set(expanded.value)
    if (open ?? !next.has(id)) next.add(id)
    else next.delete(id)
    expanded.value = next
    localStorage.setItem(EXPANDED_KEY, JSON.stringify([...next]))
  }

  function folderPath(id: string | null): string {
    const names: string[] = []
    let current = folders.value.find((f) => f.id === id)
    while (current) {
      names.unshift(current.name)
      const parentId: string | null = current.parentId
      current = folders.value.find((f) => f.id === parentId)
    }
    return names.join(' / ')
  }

  // ---- dialogs ---------------------------------------------------------------

  function prompt(title: string, label: string, value = ''): Promise<string | null> {
    return new Promise((resolve) => {
      promptRequest.value = {
        title,
        label,
        value,
        resolve: (v) => {
          promptRequest.value = null
          resolve(v)
        }
      }
    })
  }

  function confirm(
    title: string,
    message: string,
    confirmLabel = 'Delete',
    danger = true
  ): Promise<boolean> {
    return new Promise((resolve) => {
      confirmRequest.value = {
        title,
        message,
        confirmLabel,
        danger,
        resolve: (ok) => {
          confirmRequest.value = null
          resolve(ok)
        }
      }
    })
  }

  function openMenu(x: number, y: number, entries: MenuEntry[]): void {
    contextMenu.value = { x, y, entries }
  }

  function closeMenu(): void {
    contextMenu.value = null
  }

  // ---- items -----------------------------------------------------------------

  function newItem(partial: Partial<ItemDraft> = {}): void {
    editor.value = {
      kind: 'command',
      folderId: null,
      title: '',
      body: '',
      description: '',
      language: null,
      isFavorite: false,
      labelIds: [],
      tagNames: [],
      ...partial
    }
  }

  async function getItem(id: string): Promise<Item | null> {
    return unwrap(await window.api.library.getItem(id))
  }

  async function editItem(id: string): Promise<void> {
    if (isServer(id)) return useSshStore().editServer(id)
    const item = await getItem(id)
    if (!item) return
    const tagNames = item.tagIds
      .map((tagId) => tagById.value.get(tagId)?.name)
      .filter((n): n is string => !!n)
    editor.value = {
      id: item.id,
      kind: item.kind,
      folderId: item.folderId,
      title: item.title,
      body: item.body,
      description: item.description,
      language: item.language,
      isFavorite: item.isFavorite,
      labelIds: [...item.labelIds],
      tagNames,
      ...(item.prompt ? { prompt: item.prompt } : {})
    }
  }

  async function duplicateItem(id: string): Promise<void> {
    if (isServer(id)) return useSshStore().editServer(id, true)
    await editItem(id)
    if (editor.value)
      editor.value = { ...editor.value, id: undefined, title: `${editor.value.title} (copy)` }
  }

  async function saveItem(draft: ItemDraft): Promise<boolean> {
    // Plain copy: Vue proxies can't cross the context bridge.
    const input = JSON.parse(JSON.stringify(draft)) as ItemDraft
    const saved = unwrap(
      await window.api.library.saveItem({
        ...input,
        language: input.kind === 'script' ? input.language : null,
        prompt: input.kind === 'prompt' ? input.prompt : undefined
      })
    )
    if (!saved) return false
    if (saved.folderId) revealFolder(saved.folderId)
    await refresh()
    return true
  }

  function isServer(id: string): boolean {
    return items.value.some((i) => i.id === id && i.kind === 'server')
  }

  function revealFolder(folderId: string): void {
    let current = folders.value.find((f) => f.id === folderId)
    while (current) {
      if (!expanded.value.has(current.id)) toggleFolder(current.id, true)
      const parentId: string | null = current.parentId
      current = folders.value.find((f) => f.id === parentId)
    }
  }

  async function deleteItem(item: Pick<ItemSummary, 'id' | 'title'>): Promise<void> {
    const ok = await confirm('Delete item', `Delete "${item.title}"? This can't be undone.`)
    if (!ok) return
    unwrap(await window.api.library.deleteItem(item.id))
    await refresh()
  }

  async function moveItem(id: string, folderId: string | null): Promise<void> {
    unwrap(await window.api.library.moveItem(id, folderId))
    if (folderId) revealFolder(folderId)
    await refresh()
  }

  async function setFavorite(id: string, value: boolean): Promise<void> {
    unwrap(await window.api.library.setFavorite(id, value))
    await refresh()
  }

  // ---- folders ---------------------------------------------------------------

  async function newFolder(parentId: string | null = null): Promise<void> {
    const name = await prompt('New folder', 'Folder name')
    if (!name?.trim()) return
    const folder = unwrap(await window.api.library.saveFolder({ name, parentId }))
    if (parentId) toggleFolder(parentId, true)
    if (folder) toggleFolder(folder.id, true)
    await refresh()
  }

  async function renameFolder(folder: Folder): Promise<void> {
    const name = await prompt('Rename folder', 'Folder name', folder.name)
    if (!name?.trim() || name === folder.name) return
    unwrap(await window.api.library.saveFolder({ id: folder.id, name, parentId: folder.parentId }))
    await refresh()
  }

  async function moveFolder(folder: Folder, parentId: string | null): Promise<void> {
    if (folder.parentId === parentId || folder.id === parentId) return
    unwrap(await window.api.library.saveFolder({ id: folder.id, name: folder.name, parentId }))
    await refresh()
  }

  async function deleteFolder(folder: Folder): Promise<void> {
    const ok = await confirm(
      'Delete folder',
      `Delete "${folder.name}" with all its subfolders and items? This can't be undone.`
    )
    if (!ok) return
    unwrap(await window.api.library.deleteFolder(folder.id))
    await refresh()
  }

  // ---- labels and tags ---------------------------------------------------------

  async function saveLabel(input: { id?: string; name: string; color: BadgeColor }) {
    const label = unwrap(await window.api.library.saveLabel(input))
    await refresh()
    return label
  }

  async function deleteLabel(label: Label): Promise<void> {
    const ok = await confirm(
      'Delete label',
      `Delete the label "${label.name}"? Items keep everything else.`
    )
    if (!ok) return
    unwrap(await window.api.library.deleteLabel(label.id))
    activeLabelIds.value = activeLabelIds.value.filter((id) => id !== label.id)
    await refresh()
  }

  async function saveTag(input: { id: string; name?: string; color: BadgeColor }): Promise<void> {
    unwrap(await window.api.library.saveTag(input))
    await refresh()
  }

  async function deleteTag(tag: Tag): Promise<void> {
    const ok = await confirm('Delete tag', `Remove the tag "${tag.name}" from every item?`)
    if (!ok) return
    unwrap(await window.api.library.deleteTag(tag.id))
    await refresh()
  }

  // ---- export and import ---------------------------------------------------------

  let noticeTimer: ReturnType<typeof setTimeout> | undefined
  function showNotice(message: string): void {
    notice.value = message
    clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => (notice.value = null), 6000)
  }

  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

  async function exportLibrary(folderId: string | null, format: ExportFormat): Promise<void> {
    const result = unwrap(await window.api.library.exportToFile(folderId, format))
    if (result?.saved) {
      showNotice(`Exported ${plural(result.items, 'item')} to ${result.fileName ?? 'file'}.`)
    }
  }

  async function openImport(): Promise<void> {
    const preview = unwrap(await window.api.library.importOpen())
    if (preview) importPreview.value = preview
  }

  function describeImport(summary: ImportSummary): string {
    const parts = [`${plural(summary.itemsAdded, 'item')} added`]
    if (summary.itemsUpdated) parts.push(`${summary.itemsUpdated} updated`)
    if (summary.itemsSkipped) parts.push(`${summary.itemsSkipped} unchanged`)
    if (summary.foldersAdded) parts.push(plural(summary.foldersAdded, 'folder') + ' created')
    if (summary.labelsAdded) parts.push(plural(summary.labelsAdded, 'label') + ' created')
    return parts.join(', ')
  }

  async function applyImport(mode: ImportMode, folderName?: string): Promise<boolean> {
    const preview = importPreview.value
    if (!preview) return false
    const summary = unwrap(
      await window.api.library.importApply({ token: preview.token, mode, folderName })
    )
    if (!summary) return false
    importPreview.value = null
    showNotice(`Imported ${preview.fileName}: ${describeImport(summary)}.`)
    await refresh()
    return true
  }

  async function openHistoryImport(): Promise<void> {
    const result = unwrap(await window.api.library.readHistory())
    if (result) history.value = result
  }

  async function importCommands(
    commands: string[],
    target: { folderId: string | null } | { newFolderName: string }
  ): Promise<boolean> {
    const result = unwrap(
      await window.api.library.importCommands({ commands: [...commands], ...target })
    )
    if (!result) return false
    history.value = null
    showNotice(
      `Saved ${plural(result.added, 'command')}` +
        (result.skipped ? ` (${result.skipped} already in the library)` : '') +
        '.'
    )
    await refresh()
    if (result.folderId) revealFolder(result.folderId)
    return true
  }

  function libraryMenu(x: number, y: number): void {
    openMenu(x, y, [
      { label: 'Import from file...', action: () => void openImport() },
      { label: 'Import from shell history...', action: () => void openHistoryImport() },
      {
        label: 'Import servers from ~/.ssh/config...',
        action: () => void useSshStore().openConfigImport()
      },
      { separator: true, label: '' },
      { label: 'Export library...', action: () => void exportLibrary(null, 'shellcraft') },
      {
        label: 'Export as Markdown cheat sheet...',
        action: () => void exportLibrary(null, 'markdown')
      },
      { separator: true, label: '' },
      { label: 'Labels and tags...', action: () => (labelManagerOpen.value = true) }
    ])
  }

  // ---- running -----------------------------------------------------------------

  function rememberedValues(): Record<string, Record<string, string>> {
    return loadJson<Record<string, Record<string, string>>>(PLACEHOLDER_KEY, {})
  }

  /** The values to start the form with: last used (if still valid), else defaults. */
  function initialValues(itemId: string, placeholders: Placeholder[]): Record<string, string> {
    const last = rememberedValues()[itemId] ?? {}
    return Object.fromEntries(
      placeholders.map((p) => {
        const previous = Object.hasOwn(last, p.name) ? last[p.name] : undefined
        const usable =
          previous !== undefined &&
          p.type !== 'secret' &&
          (p.type !== 'choice' || p.choices.includes(previous))
        return [p.name, usable ? previous : p.defaultValue]
      })
    )
  }

  function askPlaceholders(
    item: Pick<Item, 'id' | 'title' | 'body'>,
    placeholders: Placeholder[],
    builtins: Partial<Record<BuiltinVariable, string>> = {}
  ) {
    return new Promise<Record<string, string> | null>((resolve) => {
      placeholderRequest.value?.resolve(null)
      placeholderRequest.value = {
        title: item.title,
        placeholders,
        initial: initialValues(item.id, placeholders),
        body: item.body,
        builtins,
        resolve: (values) => {
          placeholderRequest.value = null
          if (values) {
            // Secrets are never written to disk.
            const secret = new Set(
              placeholders.filter((p) => p.type === 'secret').map((p) => p.name)
            )
            const remembered = rememberedValues()
            remembered[item.id] = Object.fromEntries(
              Object.entries(values).filter(([name]) => !secret.has(name))
            )
            localStorage.setItem(PLACEHOLDER_KEY, JSON.stringify(remembered))
          }
          resolve(values)
        }
      }
    })
  }

  /** Works out the built-in values a body uses. */
  async function builtinValues(body: string): Promise<Partial<Record<BuiltinVariable, string>>> {
    const used = findBuiltins(body)
    if (used.length === 0) return {}
    const values: Partial<Record<BuiltinVariable, string>> = { ...timeBuiltins(new Date()) }
    if (used.includes('selection')) values.selection = useWorkspaceStore().currentSelection()
    if (used.includes('clipboard')) {
      const result = await window.api.clipboard.readText()
      values.clipboard = result.ok ? result.data.text : ''
    }
    return values
  }

  /**
   * Fills an item's variables: built-ins automatically, the rest from a form.
   * Null when the person cancels.
   */
  async function resolveVariables(
    item: Pick<Item, 'id' | 'title' | 'body'>
  ): Promise<ResolvedText | null> {
    const answers = await askVariables(item)
    if (!answers) return null
    const { values, builtins } = answers
    return {
      text: fillPlaceholders(item.body, values, { builtins }),
      display: fillPlaceholders(item.body, values, { builtins, maskSecrets: true })
    }
  }

  /** Built-in values, and the form's answers for the rest. Null when cancelled. */
  async function askVariables(item: Pick<Item, 'id' | 'title' | 'body'>): Promise<{
    values: Record<string, string>
    builtins: Partial<Record<BuiltinVariable, string>>
  } | null> {
    const builtins = await builtinValues(item.body)
    const placeholders = findPlaceholders(item.body)
    let values: Record<string, string> = {}
    if (placeholders.length > 0) {
      const answered = await askPlaceholders(item, placeholders, builtins)
      if (!answered) return null
      values = answered
    }
    return { values, builtins }
  }

  /**
   * Sends a saved AI prompt or workflow to the AI sidebar. Variables are asked
   * for once, for all steps.
   */
  async function runPrompt(item: Item, options: { newChat?: boolean } = {}): Promise<void> {
    const settings = item.prompt ?? {
      connectionId: null,
      model: '',
      effort: '',
      newChat: false,
      steps: [{ text: item.body, pause: false }]
    }
    const answers = await askVariables(item)
    if (!answers) return
    void window.api.library.markUsed(item.id)
    await useAiStore().runPrompt({
      itemId: item.id,
      title: item.title,
      connectionId: settings.connectionId,
      model: settings.model,
      effort: settings.effort,
      newChat: options.newChat ?? settings.newChat,
      steps: settings.steps.map((step) => ({
        text: fillPlaceholders(step.text, answers.values, { builtins: answers.builtins }),
        pause: step.pause
      }))
    })
  }

  /**
   * Points a saved prompt at another AI connection. Its model and thinking level
   * belonged to the old connection, so they are cleared.
   */
  async function setPromptConnection(id: string, connectionId: string): Promise<boolean> {
    const item = await getItem(id)
    if (!item || item.kind !== 'prompt' || !item.prompt) return false
    const tagNames = item.tagIds
      .map((tagId) => tagById.value.get(tagId)?.name)
      .filter((n): n is string => !!n)
    return saveItem({
      id: item.id,
      kind: item.kind,
      folderId: item.folderId,
      title: item.title,
      body: item.body,
      description: item.description,
      language: item.language,
      isFavorite: item.isFavorite,
      labelIds: [...item.labelIds],
      tagNames,
      prompt: { ...item.prompt, connectionId, model: '', effort: '' }
    })
  }

  function isDangerous(item: Pick<ItemSummary, 'labelIds'>): boolean {
    return item.labelIds.some(
      (id) => labelById.value.get(id)?.name.toLowerCase() === DANGEROUS_LABEL
    )
  }

  /**
   * Sends a saved item to a terminal.
   * auto: commands run in the focused tab, snippets are pasted without Enter, scripts
   * run in a new tab of their language's shell.
   */
  async function runItem(id: string, mode: RunMode = 'auto'): Promise<void> {
    if (isServer(id)) {
      useSshStore().connect(id)
      return
    }
    const item = await getItem(id)
    if (!item) return
    if (item.kind === 'prompt') {
      // Prompts go to the AI sidebar. "New tab" starts a new chat.
      if (mode === 'paste') {
        const filled = await resolveVariables(item)
        if (filled) useAiStore().draftText(filled.text)
      } else await runPrompt(item, mode === 'newTab' ? { newChat: true } : {})
      return
    }
    const resolved: Exclude<RunMode, 'auto'> =
      mode !== 'auto'
        ? mode
        : item.kind === 'snippet'
          ? 'paste'
          : item.kind === 'script'
            ? 'newTab'
            : 'run'

    const filled = await resolveVariables(item)
    if (!filled) return
    const { text } = filled

    if (resolved !== 'paste' && isDangerous(item)) {
      const ok = await confirm(
        'Run dangerous item?',
        `"${item.title}" is labelled ${DANGEROUS_LABEL}.\n\n${filled.display}`,
        'Run',
        true
      )
      if (!ok) return
    }

    const workspaces = useWorkspaceStore()
    if (resolved === 'newTab') {
      const profileId =
        item.kind === 'script' &&
        item.language &&
        workspaces.profiles.some((p) => p.id === item.language)
          ? item.language
          : null
      workspaces.newTab(undefined, profileId, text)
    } else {
      workspaces.sendToActive(text, resolved === 'run')
    }
    void window.api.library.markUsed(item.id)
  }

  /** Asks before running a "dangerous" item on servers. True when it may run. */
  async function confirmRun(id: string, text: string, servers: number): Promise<boolean> {
    const item = items.value.find((i) => i.id === id)
    if (!item || !isDangerous(item)) return true
    return confirm(
      'Run dangerous item?',
      `"${item.title}" is labelled ${DANGEROUS_LABEL} and will run on ${servers} server${servers === 1 ? '' : 's'}.\n\n${text}`,
      'Run',
      true
    )
  }

  async function copyItem(id: string): Promise<void> {
    const item = await getItem(id)
    if (item) await window.api.clipboard.writeText(item.body)
  }

  /** Ctrl+Shift+S: opens the editor with the terminal selection as the body. */
  function saveSelection(): void {
    const workspaces = useWorkspaceStore()
    const selection = workspaces.currentSelection().trim()
    const firstLine = selection.split(/\r?\n/)[0] ?? ''
    newItem({
      kind: selection.includes('\n') ? 'snippet' : 'command',
      body: selection,
      title: firstLine.slice(0, 60)
    })
  }

  function itemMenu(item: ItemSummary, x: number, y: number): void {
    const ssh = useSshStore()
    const actions: MenuEntry[] =
      item.kind === 'prompt'
        ? [
            {
              label: item.steps > 1 ? 'Run workflow in AI chat' : 'Send to AI chat',
              hint: 'Enter',
              action: () => void runItem(item.id, 'run')
            },
            { label: 'Run in a new AI chat', action: () => void runItem(item.id, 'newTab') },
            { label: 'Put in the AI message box', action: () => void runItem(item.id, 'paste') },
            { label: 'Copy to clipboard', action: () => void copyItem(item.id) }
          ]
        : item.kind === 'server'
          ? [
              { label: 'Connect', hint: 'Enter', action: () => ssh.connect(item.id) },
              { label: 'Copy address', action: () => void copyItem(item.id) }
            ]
          : [
              {
                label: 'Run in current tab',
                hint: 'Enter',
                action: () => void runItem(item.id, 'run')
              },
              { label: 'Paste without running', action: () => void runItem(item.id, 'paste') },
              { label: 'Run in new tab', action: () => void runItem(item.id, 'newTab') },
              ...(item.kind !== 'snippet' && ssh.servers().length
                ? [{ label: 'Run on servers...', action: () => void ssh.openRunOnServers(item.id) }]
                : []),
              { label: 'Copy to clipboard', action: () => void copyItem(item.id) }
            ]
    openMenu(x, y, [
      ...actions,
      { separator: true, label: '' },
      { label: 'Edit...', action: () => void editItem(item.id) },
      { label: 'Duplicate', action: () => void duplicateItem(item.id) },
      {
        label: item.isFavorite ? 'Remove from favourites' : 'Add to favourites',
        action: () => void setFavorite(item.id, !item.isFavorite)
      },
      {
        label: 'Move to library root',
        action: () => void moveItem(item.id, null)
      },
      { separator: true, label: '' },
      { label: 'Delete', danger: true, action: () => void deleteItem(item) }
    ])
  }

  function folderMenu(folder: Folder, x: number, y: number): void {
    openMenu(x, y, [
      { label: 'New item here...', action: () => newItem({ folderId: folder.id }) },
      {
        label: 'New server here...',
        action: () => useSshStore().newServer({ folderId: folder.id })
      },
      { label: 'New subfolder...', action: () => void newFolder(folder.id) },
      { label: 'Rename...', action: () => void renameFolder(folder) },
      { label: 'Move to library root', action: () => void moveFolder(folder, null) },
      { separator: true, label: '' },
      { label: 'Export folder...', action: () => void exportLibrary(folder.id, 'shellcraft') },
      {
        label: 'Export folder as Markdown...',
        action: () => void exportLibrary(folder.id, 'markdown')
      },
      { separator: true, label: '' },
      { label: 'Delete folder', danger: true, action: () => void deleteFolder(folder) }
    ])
  }

  return {
    clear,
    // data
    folders,
    labels,
    tags,
    items,
    loaded,
    error,
    labelById,
    tagById,
    // search
    query,
    activeLabelIds,
    results,
    searching,
    searchFocusRequest,
    setQuery,
    search,
    toggleLabelFilter,
    clearSearch,
    focusSearch,
    // tree
    expanded,
    childFolders,
    folderItems,
    toggleFolder,
    folderPath,
    // dialogs
    editor,
    labelManagerOpen,
    paletteOpen,
    placeholderRequest,
    promptRequest,
    confirmRequest,
    contextMenu,
    importPreview,
    history,
    notice,
    openMenu,
    closeMenu,
    prompt,
    confirm,
    // actions
    init,
    refresh,
    newItem,
    editItem,
    saveItem,
    deleteItem,
    moveItem,
    setFavorite,
    newFolder,
    renameFolder,
    moveFolder,
    deleteFolder,
    saveLabel,
    deleteLabel,
    saveTag,
    deleteTag,
    runItem,
    copyItem,
    saveSelection,
    itemMenu,
    folderMenu,
    libraryMenu,
    isDangerous,
    exportLibrary,
    openImport,
    applyImport,
    openHistoryImport,
    importCommands,
    showNotice,
    getItem,
    revealFolder,
    askPlaceholders,
    resolveVariables,
    runPrompt,
    setPromptConnection,
    confirmRun
  }
})
