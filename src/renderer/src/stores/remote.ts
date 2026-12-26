import { defineStore } from 'pinia'
import { computed, reactive, ref, shallowRef } from 'vue'
import type { IpcResult } from '@shared/ipc-contract'
import type {
  ForwardInput,
  ForwardSpec,
  RemoteEntry,
  SavedForward,
  Transfer,
  TunnelStatus
} from '@shared/remote'
import { remoteParent } from '@shared/remote'
import { useWorkspaceStore } from './workspaces'

export type PanelTab = 'files' | 'tunnels'

/** What the Files panel shows for one SSH session. */
export interface FilesState {
  path: string
  entries: RemoteEntry[]
  loading: boolean
  error: string | null
  selected: Set<string>
  /** Folder whose path is typed in the path bar. */
  pathDraft: string
}

const PANEL_KEY = 'shelltron.remotePanel'

/**
 * SFTP and port forwarding for SSH tabs. Both ride on the tab's own
 * connection, so they are available once the tab has connected and stop when
 * it disconnects.
 */
export const useRemoteStore = defineStore('remote', () => {
  const saved = JSON.parse(localStorage.getItem(PANEL_KEY) ?? '{}') as {
    open?: boolean
    tab?: PanelTab
  }
  const panelOpen = ref(saved.open ?? false)
  const panelTab = ref<PanelTab>(saved.tab ?? 'files')
  const persist = () =>
    localStorage.setItem(PANEL_KEY, JSON.stringify({ open: panelOpen.value, tab: panelTab.value }))

  /** Connected SSH sessions → their saved server (null for quick connect). */
  const ready = reactive(new Map<string, string | null>())
  const files = reactive(new Map<string, FilesState>())
  const transfers = reactive(new Map<string, Transfer>())
  const tunnels = reactive(new Map<string, Map<string, TunnelStatus>>())
  const savedForwards = reactive(new Map<string, SavedForward[]>())
  const error = ref<string | null>(null)
  const notice = shallowRef<string | null>(null)

  const workspaces = useWorkspaceStore()

  /** The active tab's SSH session, if it is connected. */
  const activeSession = computed(() => {
    const tab = workspaces.activeTab
    if (!tab?.ssh || tab.status !== 'running') return null
    return ready.has(tab.sessionId) ? tab.sessionId : null
  })
  const activeIsSsh = computed(() => !!workspaces.activeTab?.ssh)
  const activeServerId = computed(() =>
    activeSession.value ? (ready.get(activeSession.value) ?? null) : null
  )

  function unwrap<T>(result: IpcResult<T>): T | null {
    if (result.ok) return result.data
    error.value = result.error.message
    return null
  }

  function togglePanel(tab?: PanelTab): void {
    if (tab && panelOpen.value && panelTab.value !== tab) panelTab.value = tab
    else panelOpen.value = !panelOpen.value
    if (tab) panelTab.value = tab
    persist()
  }

  function setTab(tab: PanelTab): void {
    panelTab.value = tab
    persist()
  }

  let started = false
  function init(): void {
    if (started) return
    started = true
    window.api.ssh.onReady(({ sessionId, serverId }) => {
      ready.set(sessionId, serverId)
      if (panelOpen.value && sessionId === activeSession.value) void openFiles(sessionId)
    })
    window.api.pty.onExit(({ sessionId }) => forget(sessionId))
    window.api.sftp.onTransfer((t) => transfers.set(t.id, t))
    window.api.tunnels.onStatus((status) => {
      let map = tunnels.get(status.sessionId)
      if (!map) {
        map = new Map()
        tunnels.set(status.sessionId, map)
      }
      if (status.state === 'stopped' && status.forwardId === null) map.delete(status.key)
      else map.set(status.key, status)
      // Keep the Map reactive when replaced inside.
      tunnels.set(status.sessionId, new Map(map))
    })
  }

  function forget(sessionId: string): void {
    ready.delete(sessionId)
    files.delete(sessionId)
    // Tunnels are stopped by main; keep failed rows visible until the tab reconnects.
    tunnels.delete(sessionId)
  }

  // ---- files ---------------------------------------------------------------------

  function filesOf(sessionId: string): FilesState {
    let state = files.get(sessionId)
    if (!state) {
      state = {
        path: '',
        entries: [],
        loading: false,
        error: null,
        selected: new Set(),
        pathDraft: ''
      }
      files.set(sessionId, state)
    }
    return files.get(sessionId) as FilesState
  }

  async function openFiles(sessionId: string): Promise<void> {
    const state = filesOf(sessionId)
    if (state.path) return
    await navigate(sessionId)
  }

  /** Lists a folder (the home folder when no path is given). */
  async function navigate(sessionId: string, path?: string): Promise<boolean> {
    const state = filesOf(sessionId)
    state.loading = true
    const result = await window.api.sftp.list(sessionId, path)
    state.loading = false
    if (!result.ok) {
      state.error = result.error.message
      state.pathDraft = state.path
      return false
    }
    state.error = null
    // Keep the selection across a refresh of the same folder.
    const sameFolder = state.path === result.data.path
    const kept = sameFolder ? state.selected : new Set<string>()
    state.path = result.data.path
    state.pathDraft = result.data.path
    state.entries = result.data.entries
    state.selected = new Set(result.data.entries.map((e) => e.path).filter((p) => kept.has(p)))
    return true
  }

  function refresh(sessionId: string): Promise<boolean> {
    return navigate(sessionId, filesOf(sessionId).path || undefined)
  }

  function up(sessionId: string): Promise<boolean> {
    const state = filesOf(sessionId)
    return navigate(sessionId, remoteParent(state.path))
  }

  async function run<T>(sessionId: string, call: Promise<IpcResult<T>>): Promise<T | null> {
    const result = await call
    const state = filesOf(sessionId)
    if (!result.ok) {
      state.error = result.error.message
      return null
    }
    state.error = null
    return result.data
  }

  async function mkdir(sessionId: string, name: string): Promise<void> {
    const state = filesOf(sessionId)
    if (await run(sessionId, window.api.sftp.mkdir(sessionId, state.path, name))) {
      await refresh(sessionId)
    }
  }

  async function rename(sessionId: string, path: string, newName: string): Promise<void> {
    if (await run(sessionId, window.api.sftp.rename(sessionId, path, newName))) {
      await refresh(sessionId)
    }
  }

  async function remove(sessionId: string, paths: string[]): Promise<void> {
    if (await run(sessionId, window.api.sftp.delete(sessionId, [...paths]))) {
      await refresh(sessionId)
    }
  }

  async function chmod(sessionId: string, path: string, mode: number): Promise<void> {
    if (await run(sessionId, window.api.sftp.chmod(sessionId, path, mode))) {
      await refresh(sessionId)
    }
  }

  /** Uploads into `dir` (the current folder by default). */
  async function upload(
    sessionId: string,
    source: { pick: 'files' | 'folder' } | { localPaths: string[] },
    dir?: string
  ): Promise<void> {
    const remoteDir = dir ?? filesOf(sessionId).path
    await run(sessionId, window.api.sftp.upload({ sessionId, remoteDir, ...source }))
  }

  async function download(sessionId: string, paths: string[]): Promise<void> {
    const result = await run(sessionId, window.api.sftp.download(sessionId, [...paths]))
    if (result?.folder) notice.value = `Downloading to ${result.folder}`
  }

  function cancelTransfer(t: Transfer): void {
    void window.api.sftp.cancel(t.sessionId, t.id)
  }

  function clearFinishedTransfers(): void {
    for (const [id, t] of transfers) if (t.state !== 'running') transfers.delete(id)
  }

  // Refresh the listing when an upload into the shown folder finishes.
  window.api.sftp.onTransfer((t) => {
    if (t.direction !== 'upload' || t.state !== 'done') return
    const state = files.get(t.sessionId)
    if (state && state.path === t.destination) void refresh(t.sessionId)
  })

  // ---- tunnels -------------------------------------------------------------------

  async function loadTunnels(sessionId: string): Promise<void> {
    const serverId = ready.get(sessionId)
    const list = await window.api.tunnels.list(sessionId)
    if (list.ok) tunnels.set(sessionId, new Map(list.data.map((s) => [s.key, s])))
    if (serverId) await loadSaved(serverId)
  }

  async function loadSaved(serverId: string): Promise<void> {
    const result = unwrap(await window.api.tunnels.listSaved(serverId))
    if (result) savedForwards.set(serverId, result)
  }

  async function saveForward(input: ForwardInput): Promise<SavedForward | null> {
    const result = unwrap(await window.api.tunnels.save(JSON.parse(JSON.stringify(input))))
    if (result) await loadSaved(input.serverId)
    return result
  }

  async function deleteForward(forward: SavedForward): Promise<void> {
    unwrap(await window.api.tunnels.delete(forward.id))
    await loadSaved(forward.serverId)
  }

  async function startForward(sessionId: string, forwardId: string): Promise<void> {
    error.value = null
    unwrap(await window.api.tunnels.start({ sessionId, forwardId }))
  }

  /** Opens a running forward's local address in the default browser. */
  async function openForward(url: string): Promise<void> {
    error.value = null
    const result = unwrap(await window.api.links.open(url))
    if (result && !result.opened) error.value = `Could not open ${url}.`
  }

  async function startTemporary(sessionId: string, spec: ForwardSpec, name = ''): Promise<void> {
    error.value = null
    unwrap(
      await window.api.tunnels.start({ sessionId, spec: JSON.parse(JSON.stringify(spec)), name })
    )
  }

  async function stopTunnel(sessionId: string, key: string): Promise<void> {
    unwrap(await window.api.tunnels.stop(sessionId, key))
  }

  return {
    panelOpen,
    panelTab,
    ready,
    files,
    transfers,
    tunnels,
    savedForwards,
    error,
    notice,
    activeSession,
    activeIsSsh,
    activeServerId,
    init,
    togglePanel,
    setTab,
    filesOf,
    openFiles,
    navigate,
    refresh,
    up,
    mkdir,
    rename,
    remove,
    chmod,
    upload,
    download,
    cancelTransfer,
    clearFinishedTransfers,
    loadTunnels,
    loadSaved,
    saveForward,
    deleteForward,
    startForward,
    openForward,
    startTemporary,
    stopTunnel
  }
})
