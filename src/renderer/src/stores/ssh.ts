import { defineStore } from 'pinia'
import { ref, shallowRef } from 'vue'
import type { IpcResponse, IpcResult } from '@shared/ipc-contract'
import type { ItemSummary } from '@shared/library'
import { findPlaceholders, fillPlaceholders } from '@shared/placeholders'
import {
  DEFAULT_SSH_PORT,
  parseQuickConnect,
  remoteCommandFor,
  type AuthMethod,
  type QuickTarget
} from '@shared/ssh'
import { useLibraryStore } from './library'
import { useWorkspaceStore } from './workspaces'

/** What the server editor works on. */
export interface ServerDraft {
  id?: string
  folderId: string | null
  title: string
  description: string
  isFavorite: boolean
  labelIds: string[]
  tagNames: string[]
  host: string
  port: number
  username: string
  authMethod: AuthMethod
  keyPath: string
  jumpServerId: string | null
  defaultDir: string
  startupCommand: string
  hasSavedSecret: boolean
  /** keep | set (with `secret`) | clear */
  secretAction: 'keep' | 'set' | 'clear'
  secret: string
}

export type SshConfigPreview = IpcResponse<'ssh:readConfig'>

/** A command, snippet or script to run on servers the user picks. */
export interface RunOnServersRequest {
  itemId: string
  title: string
  kind: 'command' | 'snippet' | 'script'
  body: string
  language: string | null
}

export const useSshStore = defineStore('ssh', () => {
  const editor = ref<ServerDraft | null>(null)
  const quickConnectOpen = ref(false)
  const configPreview = shallowRef<SshConfigPreview | null>(null)
  const runRequest = shallowRef<RunOnServersRequest | null>(null)
  const canSaveSecrets = ref(true)
  const error = ref<string | null>(null)

  function unwrap<T>(result: IpcResult<T>): T | null {
    if (result.ok) {
      error.value = null
      return result.data
    }
    error.value = result.error.message
    return null
  }

  async function init(): Promise<void> {
    const caps = unwrap(await window.api.ssh.capabilities())
    if (caps) canSaveSecrets.value = caps.canSaveSecrets
  }

  function servers(): ItemSummary[] {
    return useLibraryStore().items.filter((i) => i.kind === 'server')
  }

  function serverColor(item: Pick<ItemSummary, 'labelIds'>): string | undefined {
    const library = useLibraryStore()
    const first = item.labelIds.map((id) => library.labelById.get(id)).find((l) => !!l)
    return first?.color
  }

  // ---- connecting ---------------------------------------------------------------

  function connect(serverId: string): void {
    const item = servers().find((s) => s.id === serverId)
    if (!item) return
    const color = serverColor(item)
    useWorkspaceStore().newSshTab({ target: { serverId }, ...(color ? { color } : {}) }, item.title)
  }

  function quickConnect(target: QuickTarget): void {
    const title = target.username
      ? `${target.username}@${target.host}${target.port !== DEFAULT_SSH_PORT ? `:${target.port}` : ''}`
      : target.host
    useWorkspaceStore().newSshTab({ target: { quick: { ...target } } }, title)
  }

  function parse(text: string): QuickTarget | null {
    return parseQuickConnect(text)
  }

  // ---- editing --------------------------------------------------------------------

  function newServer(partial: Partial<ServerDraft> = {}): void {
    error.value = null
    editor.value = {
      folderId: null,
      title: '',
      description: '',
      isFavorite: false,
      labelIds: [],
      tagNames: [],
      host: '',
      port: DEFAULT_SSH_PORT,
      username: '',
      authMethod: 'auto',
      keyPath: '',
      jumpServerId: null,
      defaultDir: '',
      startupCommand: '',
      hasSavedSecret: false,
      secretAction: 'keep',
      secret: '',
      ...partial
    }
  }

  async function editServer(id: string, copy = false): Promise<void> {
    const server = unwrap(await window.api.ssh.getServer(id))
    if (!server) return
    const library = useLibraryStore()
    const s = server.settings
    newServer({
      ...(copy ? {} : { id: server.id, hasSavedSecret: server.hasSavedSecret }),
      folderId: server.folderId,
      title: copy ? `${server.title} (copy)` : server.title,
      description: server.description,
      isFavorite: server.isFavorite,
      labelIds: [...server.labelIds],
      tagNames: server.tagIds
        .map((tagId) => library.tagById.get(tagId)?.name)
        .filter((n): n is string => !!n),
      host: s.host,
      port: s.port,
      username: s.username,
      authMethod: s.authMethod,
      keyPath: s.keyPath ?? '',
      jumpServerId: s.jumpServerId,
      defaultDir: s.defaultDir,
      startupCommand: s.startupCommand
    })
  }

  async function saveServer(draft: ServerDraft): Promise<string | null> {
    const d = JSON.parse(JSON.stringify(draft)) as ServerDraft
    const saved = unwrap(
      await window.api.ssh.saveServer({
        ...(d.id ? { id: d.id } : {}),
        folderId: d.folderId,
        title: d.title.trim() || d.host.trim(),
        description: d.description,
        isFavorite: d.isFavorite,
        labelIds: d.labelIds,
        tagNames: d.tagNames,
        settings: {
          host: d.host.trim(),
          port: Number(d.port) || DEFAULT_SSH_PORT,
          username: d.username.trim(),
          authMethod: d.authMethod,
          keyPath: d.keyPath.trim() || null,
          jumpServerId: d.jumpServerId,
          defaultDir: d.defaultDir.trim(),
          startupCommand: d.startupCommand
        },
        secret:
          d.secretAction === 'set' && d.secret
            ? { action: 'set', value: d.secret }
            : d.secretAction === 'clear'
              ? { action: 'clear' }
              : { action: 'keep' }
      })
    )
    if (!saved) return null
    const library = useLibraryStore()
    await library.refresh()
    if (saved.folderId) library.revealFolder(saved.folderId)
    return saved.id
  }

  async function pickKeyFile(): Promise<string | null> {
    const result = unwrap(await window.api.ssh.pickKeyFile())
    return result?.path ?? null
  }

  async function forgetHostKeys(serverId: string): Promise<number> {
    return unwrap(await window.api.ssh.forgetHostKeys(serverId))?.removed ?? 0
  }

  // ---- ~/.ssh/config ---------------------------------------------------------------

  async function openConfigImport(): Promise<void> {
    const preview = unwrap(await window.api.ssh.readConfig())
    if (!preview) return
    const library = useLibraryStore()
    if (!preview.found) {
      library.showNotice(`No SSH config found at ${preview.path}.`)
      return
    }
    if (preview.hosts.length === 0) {
      library.showNotice(`${preview.path} has no Host entries to import.`)
      return
    }
    configPreview.value = preview
  }

  async function importConfig(aliases: string[], newFolderName?: string): Promise<boolean> {
    const result = unwrap(
      await window.api.ssh.importConfig({
        aliases: [...aliases],
        ...(newFolderName ? { newFolderName } : {})
      })
    )
    if (!result) return false
    configPreview.value = null
    const library = useLibraryStore()
    library.showNotice(
      `Imported ${result.added} server${result.added === 1 ? '' : 's'}` +
        (result.skipped ? ` (${result.skipped} already in the library)` : '') +
        '.'
    )
    await library.refresh()
    if (result.folderId) library.revealFolder(result.folderId)
    return true
  }

  // ---- run on servers ------------------------------------------------------------------

  async function openRunOnServers(itemId: string): Promise<void> {
    const library = useLibraryStore()
    const item = await library.getItem(itemId)
    if (!item || item.kind === 'server') return
    if (remoteCommandFor(item.kind, item.body, item.language) === null) {
      library.showNotice(`${item.language} scripts can't run over SSH. Use bash, sh or zsh.`)
      return
    }
    runRequest.value = {
      itemId: item.id,
      title: item.title,
      kind: item.kind,
      body: item.body,
      language: item.language
    }
  }

  /** Opens one tab per server, each running the item, in a new workspace. */
  async function runOnServers(request: RunOnServersRequest, serverIds: string[]): Promise<void> {
    const library = useLibraryStore()
    let body = request.body
    const placeholders = findPlaceholders(body)
    if (placeholders.length) {
      const item = await library.getItem(request.itemId)
      if (!item) return
      const values = await library.askPlaceholders(item, placeholders)
      if (!values) return
      body = fillPlaceholders(body, values)
    }
    const command = remoteCommandFor(request.kind, body, request.language)
    if (!command) return
    const chosen = servers().filter((s) => serverIds.includes(s.id))
    if (chosen.length === 0) return
    const ok = await library.confirmRun(request.itemId, body, chosen.length)
    if (!ok) return
    runRequest.value = null
    useWorkspaceStore().newSshWorkspace(
      `${request.title} (${chosen.length})`,
      chosen.map((s) => {
        const color = serverColor(s)
        return {
          title: s.title,
          ssh: {
            target: { serverId: s.id },
            run: { title: request.title, command },
            ...(color ? { color } : {})
          }
        }
      })
    )
    void window.api.library.markUsed(request.itemId)
  }

  /** Closes server dialogs when the library locks. */
  function closeDialogs(): void {
    editor.value = null
    quickConnectOpen.value = false
    configPreview.value = null
    runRequest.value = null
  }

  return {
    closeDialogs,
    editor,
    quickConnectOpen,
    configPreview,
    runRequest,
    canSaveSecrets,
    error,
    init,
    servers,
    connect,
    quickConnect,
    parse,
    newServer,
    editServer,
    saveServer,
    pickKeyFile,
    forgetHostKeys,
    openConfigImport,
    importConfig,
    openRunOnServers,
    runOnServers
  }
})
