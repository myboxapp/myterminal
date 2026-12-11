import { defineStore } from 'pinia'
import { computed, markRaw, ref, shallowRef, watch } from 'vue'
import type { ShellProfile } from '@shared/ipc-contract'
import {
  allPanes,
  allTabs,
  createPane,
  findPane,
  findPaneByTab,
  neighbourPane,
  removePane,
  setSplitSizes,
  splitPane,
  updatePane,
  type FocusDirection,
  type LayoutNode,
  type PaneNode,
  type SplitDirection,
  type SshTabInfo,
  type TabState
} from '@shared/layout'
import { newId } from '../lib/ids'
import { DEFAULT_FONT_SIZE, TerminalRegistry } from '../terminal/registry'
import { terminalThemes, type ThemeName } from '../terminal/themes'

export interface Workspace {
  id: string
  name: string
  root: LayoutNode
  focusedPaneId: string
}

const THEME_KEY = 'shellcraft.theme'
const FONT_KEY = 'shellcraft.fontSize'

export const useWorkspaceStore = defineStore('workspaces', () => {
  const workspaces = ref<Workspace[]>([])
  const activeWorkspaceId = ref<string | null>(null)
  const profiles = shallowRef<ShellProfile[]>([])
  const theme = ref<ThemeName>((localStorage.getItem(THEME_KEY) as ThemeName) || 'dark')
  const fontSize = ref<number>(Number(localStorage.getItem(FONT_KEY)) || DEFAULT_FONT_SIZE)
  const findOpenForPane = ref<string | null>(null)
  const terminalSize = ref<{ cols: number; rows: number } | null>(null)
  let workspaceCounter = 0

  // markRaw: xterm objects must never be wrapped in Vue proxies.
  const registry = markRaw(
    new TerminalRegistry({
      onInput: (sessionId, data) => {
        const tab = tabBySession(sessionId)
        if (tab?.status === 'exited') return
        window.api.pty.write(sessionId, data)
      },
      onResize: (sessionId, cols, rows) => {
        window.api.pty.resize(sessionId, cols, rows)
        if (sessionId === activeTab.value?.sessionId) terminalSize.value = { cols, rows }
      },
      // SSH tabs keep the server's name; remote prompts often set noisy titles.
      onTitle: (sessionId, title) =>
        updateTab(sessionId, (tab) => (tab.ssh ? tab : { ...tab, title })),
      onFocus: (sessionId) => {
        const ws = workspaceBySession(sessionId)
        const pane = ws && findPaneByTab(ws.root, tabBySession(sessionId)?.id ?? '')
        if (ws && pane && ws.focusedPaneId !== pane.id) ws.focusedPaneId = pane.id
      },
      onKey: (sessionId, event) => handleTerminalKey(sessionId, event),
      openLink: (url) => void window.api.links.open(url),
      copy: (text) => void window.api.clipboard.writeText(text)
    })
  )
  registry.setTheme(terminalThemes[theme.value])
  registry.setFontSize(fontSize.value)

  const activeWorkspace = computed(
    () => workspaces.value.find((ws) => ws.id === activeWorkspaceId.value) ?? null
  )
  const focusedPane = computed<PaneNode | null>(() => {
    const ws = activeWorkspace.value
    return ws ? findPane(ws.root, ws.focusedPaneId) : null
  })
  const activeTab = computed<TabState | null>(() => {
    const pane = focusedPane.value
    return pane?.tabs.find((tab) => tab.id === pane.activeTabId) ?? null
  })

  // ---- lookups -------------------------------------------------------------

  function workspaceBySession(sessionId: string): Workspace | undefined {
    return workspaces.value.find((ws) => allTabs(ws.root).some((t) => t.sessionId === sessionId))
  }

  function tabBySession(sessionId: string): TabState | undefined {
    for (const ws of workspaces.value) {
      const tab = allTabs(ws.root).find((t) => t.sessionId === sessionId)
      if (tab) return tab
    }
    return undefined
  }

  function updateTab(sessionId: string, fn: (tab: TabState) => TabState): void {
    const ws = workspaceBySession(sessionId)
    if (!ws) return
    const pane = allPanes(ws.root).find((p) => p.tabs.some((t) => t.sessionId === sessionId))
    if (!pane) return
    ws.root = updatePane(ws.root, pane.id, (p) => ({
      ...p,
      tabs: p.tabs.map((t) => (t.sessionId === sessionId ? fn(t) : t))
    }))
  }

  /** A tab is visible when it is the active tab of its pane in the active workspace. */
  function isVisible(sessionId: string): boolean {
    const ws = activeWorkspace.value
    if (!ws) return false
    return allPanes(ws.root).some(
      (p) => p.tabs.find((t) => t.id === p.activeTabId)?.sessionId === sessionId
    )
  }

  // ---- PTY events ----------------------------------------------------------

  window.api.pty.onData(({ sessionId, data }) => {
    registry.write(sessionId, data)
    const input = pendingInput.get(sessionId)
    if (input !== undefined) {
      pendingInput.delete(sessionId)
      // Give the shell a moment to finish drawing its prompt and enable line editing.
      setTimeout(() => sendToSession(sessionId, input, true), 250)
    }
    if (!isVisible(sessionId)) {
      updateTab(sessionId, (tab) => ({ ...tab, unread: Math.min(tab.unread + 1, 999) }))
    }
  })

  window.api.pty.onExit(({ sessionId, exitCode }) => {
    const tab = tabBySession(sessionId)
    if (!tab) return
    if (tab.ssh) {
      onSshExit(tab, exitCode)
      return
    }
    if (exitCode === 0) {
      // A clean `exit` closes the tab, like most terminals.
      closeTab(tab.id)
      return
    }
    updateTab(sessionId, (t) => ({ ...t, status: 'exited', exitCode }))
    registry.write(
      sessionId,
      `\r\n\x1b[90m[Process exited with code ${exitCode}. Press Enter to restart, Ctrl+Shift+W to close.]\x1b[0m\r\n`
    )
  })

  function onSshExit(tab: TabState, exitCode: number): void {
    const ran = tab.ssh?.run
    if (exitCode === 0 && !ran) {
      closeTab(tab.id) // `exit` in the remote shell closes the tab, like a local one
      return
    }
    // A finished command keeps its output on screen; Enter then opens a shell there.
    updateTab(tab.sessionId, (t) => ({
      ...t,
      status: 'exited',
      exitCode,
      ssh: t.ssh ? { ...t.ssh, run: undefined } : t.ssh
    }))
    const hint = ran
      ? `Press Enter to open a shell on ${tab.title}, Ctrl+Shift+W to close.`
      : 'Disconnected. Press Enter to reconnect, Ctrl+Shift+W to close.'
    registry.write(tab.sessionId, `\r\n\x1b[90m[${hint}]\x1b[0m\r\n`)
  }

  // ---- tabs ----------------------------------------------------------------

  function makeTab(profileId: string | null): TabState {
    const profile = profiles.value.find((p) => p.id === profileId) ?? defaultProfile()
    return {
      id: newId('tab'),
      sessionId: newId('pty'),
      profileId: profile?.id ?? null,
      title: profile?.name ?? 'Shell',
      status: 'starting',
      exitCode: null,
      unread: 0
    }
  }

  function defaultProfile(): ShellProfile | undefined {
    return profiles.value.find((p) => p.isDefault) ?? profiles.value[0]
  }

  /** Input to send once a new session's shell has printed its first output (its prompt). */
  const pendingInput = new Map<string, string>()

  async function startSsh(tab: TabState, ssh: SshTabInfo): Promise<void> {
    const handle = registry.create(tab.sessionId)
    // Plain copies: Vue proxies can't cross the context bridge.
    const result = await window.api.ssh.connect({
      sessionId: tab.sessionId,
      target: JSON.parse(JSON.stringify(ssh.target)) as SshTabInfo['target'],
      cols: Math.max(handle.term.cols, 2),
      rows: Math.max(handle.term.rows, 1),
      ...(ssh.run ? { run: { title: ssh.run.title, command: ssh.run.command } } : {})
    })
    if (result.ok) {
      updateTab(tab.sessionId, (t) => ({ ...t, status: 'running', exitCode: null }))
      registry.fit(tab.sessionId)
      window.api.pty.resize(tab.sessionId, handle.term.cols, handle.term.rows)
    } else {
      updateTab(tab.sessionId, (t) => ({ ...t, status: 'exited', exitCode: -1 }))
      registry.write(tab.sessionId, `\x1b[31mCould not connect: ${result.error.message}\x1b[0m\r\n`)
    }
  }

  async function startSession(tab: TabState): Promise<void> {
    if (tab.ssh) return startSsh(tab, tab.ssh)
    const handle = registry.create(tab.sessionId)
    const result = await window.api.pty.create({
      sessionId: tab.sessionId,
      ...(tab.profileId ? { profileId: tab.profileId } : {}),
      cols: Math.max(handle.term.cols, 2),
      rows: Math.max(handle.term.rows, 1)
    })
    if (result.ok) {
      updateTab(tab.sessionId, (t) => ({
        ...t,
        status: 'running',
        exitCode: null,
        profileId: result.data.profileId,
        title: t.title === 'Shell' ? result.data.title : t.title
      }))
      // The terminal may have been fitted before the PTY existed.
      registry.fit(tab.sessionId)
      window.api.pty.resize(tab.sessionId, handle.term.cols, handle.term.rows)
    } else {
      updateTab(tab.sessionId, (t) => ({ ...t, status: 'exited', exitCode: -1 }))
      registry.write(
        tab.sessionId,
        `\x1b[31mCould not start shell: ${result.error.message}\x1b[0m\r\n`
      )
    }
  }

  function restartTab(sessionId: string): void {
    const tab = tabBySession(sessionId)
    if (!tab || tab.status !== 'exited') return
    registry.write(sessionId, '\x1b[2J\x1b[3J\x1b[H')
    updateTab(sessionId, (t) => ({ ...t, status: 'starting' }))
    void startSession({ ...tab, status: 'starting' })
  }

  function newTab(
    paneId?: string,
    profileId?: string | null,
    initialInput?: string
  ): string | null {
    const ws = activeWorkspace.value
    if (!ws) return null
    const targetId = paneId ?? ws.focusedPaneId
    const tab = makeTab(profileId ?? null)
    if (initialInput !== undefined) pendingInput.set(tab.sessionId, initialInput)
    ws.root = updatePane(ws.root, targetId, (p) => ({
      ...p,
      tabs: [...p.tabs, tab],
      activeTabId: tab.id
    }))
    ws.focusedPaneId = targetId
    void startSession(tab)
    return tab.sessionId
  }

  /** Opens an SSH tab in a pane (the focused one by default). Returns its session id. */
  function newSshTab(
    ssh: SshTabInfo,
    title: string,
    options: { paneId?: string; workspaceId?: string; activate?: boolean } = {}
  ): string | null {
    const ws = options.workspaceId
      ? workspaces.value.find((w) => w.id === options.workspaceId)
      : activeWorkspace.value
    if (!ws) return null
    const targetId = options.paneId ?? ws.focusedPaneId
    const tab: TabState = {
      id: newId('tab'),
      sessionId: newId('ssh'),
      profileId: null,
      title,
      status: 'starting',
      exitCode: null,
      unread: 0,
      ssh
    }
    ws.root = updatePane(ws.root, targetId, (p) => ({
      ...p,
      tabs: [...p.tabs, tab],
      activeTabId: options.activate === false && p.activeTabId ? p.activeTabId : tab.id
    }))
    ws.focusedPaneId = targetId
    void startSession(tab)
    return tab.sessionId
  }

  /** A new workspace whose first pane holds one SSH tab per entry (for "run on servers"). */
  function newSshWorkspace(name: string, tabs: { ssh: SshTabInfo; title: string }[]): void {
    const [first, ...rest] = tabs
    if (!first) return
    workspaceCounter += 1
    const pane = createPane(newId('pane'), [])
    const ws: Workspace = {
      id: newId('ws'),
      name: name.slice(0, 64),
      root: pane,
      focusedPaneId: pane.id
    }
    workspaces.value.push(ws)
    activeWorkspaceId.value = ws.id
    newSshTab(first.ssh, first.title, { workspaceId: ws.id, paneId: pane.id })
    for (const t of rest) {
      newSshTab(t.ssh, t.title, { workspaceId: ws.id, paneId: pane.id, activate: false })
    }
  }

  function activateTab(paneId: string, tabId: string): void {
    const ws = activeWorkspace.value
    if (!ws) return
    ws.root = updatePane(ws.root, paneId, (p) => ({
      ...p,
      activeTabId: tabId,
      tabs: p.tabs.map((t) => (t.id === tabId ? { ...t, unread: 0 } : t))
    }))
    ws.focusedPaneId = paneId
  }

  function cycleTab(step: 1 | -1): void {
    const pane = focusedPane.value
    if (!pane || pane.tabs.length < 2) return
    const index = pane.tabs.findIndex((t) => t.id === pane.activeTabId)
    const next = pane.tabs[(index + step + pane.tabs.length) % pane.tabs.length]
    if (next) activateTab(pane.id, next.id)
  }

  function closeTab(tabId: string): void {
    const ws = workspaces.value.find((w) => findPaneByTab(w.root, tabId))
    if (!ws) return
    const pane = findPaneByTab(ws.root, tabId)
    if (!pane) return
    const tab = pane.tabs.find((t) => t.id === tabId)
    if (tab) {
      void window.api.pty.kill(tab.sessionId)
      registry.dispose(tab.sessionId)
    }

    const remaining = pane.tabs.filter((t) => t.id !== tabId)
    if (remaining.length > 0) {
      const index = pane.tabs.findIndex((t) => t.id === tabId)
      const nextActive =
        pane.activeTabId === tabId
          ? (remaining[Math.min(index, remaining.length - 1)]?.id ?? null)
          : pane.activeTabId
      ws.root = updatePane(ws.root, pane.id, (p) => ({
        ...p,
        tabs: remaining,
        activeTabId: nextActive
      }))
      return
    }
    closePane(ws.id, pane.id)
  }

  function moveTab(tabId: string, toPaneId: string, toIndex: number): void {
    const ws = activeWorkspace.value
    if (!ws) return
    const from = findPaneByTab(ws.root, tabId)
    const tab = from?.tabs.find((t) => t.id === tabId)
    if (!from || !tab) return
    let root = updatePane(ws.root, from.id, (p) => {
      const tabs = p.tabs.filter((t) => t.id !== tabId)
      return {
        ...p,
        tabs,
        activeTabId: p.activeTabId === tabId ? (tabs[0]?.id ?? null) : p.activeTabId
      }
    })
    root = updatePane(root, toPaneId, (p) => {
      const tabs = [...p.tabs]
      tabs.splice(Math.min(toIndex, tabs.length), 0, tab)
      return { ...p, tabs, activeTabId: tab.id }
    })
    const emptied = findPane(root, from.id)
    if (emptied && emptied.tabs.length === 0) root = removePane(root, from.id) ?? root
    ws.root = root
    ws.focusedPaneId = toPaneId
  }

  // ---- panes ---------------------------------------------------------------

  function split(direction: SplitDirection): void {
    const ws = activeWorkspace.value
    const current = focusedPane.value
    if (!ws || !current) return
    const currentTab = current.tabs.find((t) => t.id === current.activeTabId)
    // Splitting an SSH tab opens another session to the same server.
    const tab: TabState = currentTab?.ssh
      ? {
          ...makeTab(null),
          sessionId: newId('ssh'),
          title: currentTab.title,
          ssh: { target: currentTab.ssh.target, color: currentTab.ssh.color }
        }
      : makeTab(currentTab?.profileId ?? null)
    const pane = createPane(newId('pane'), [tab])
    ws.root = splitPane(ws.root, current.id, direction, pane, newId('split'))
    ws.focusedPaneId = pane.id
    void startSession(tab)
  }

  function closePane(workspaceId: string, paneId: string): void {
    const ws = workspaces.value.find((w) => w.id === workspaceId)
    if (!ws) return
    const pane = findPane(ws.root, paneId)
    pane?.tabs.forEach((t) => {
      void window.api.pty.kill(t.sessionId)
      registry.dispose(t.sessionId)
    })
    const root = removePane(ws.root, paneId)
    if (!root) {
      closeWorkspace(ws.id)
      return
    }
    ws.root = root
    if (ws.focusedPaneId === paneId) ws.focusedPaneId = allPanes(root)[0]?.id ?? ''
  }

  function focusPane(paneId: string): void {
    const ws = activeWorkspace.value
    if (ws) ws.focusedPaneId = paneId
  }

  function moveFocus(direction: FocusDirection): void {
    const ws = activeWorkspace.value
    if (!ws) return
    const next = neighbourPane(ws.root, ws.focusedPaneId, direction)
    if (next) ws.focusedPaneId = next
  }

  function resizeSplit(splitId: string, sizes: number[]): void {
    const ws = activeWorkspace.value
    if (ws) ws.root = setSplitSizes(ws.root, splitId, sizes)
  }

  // ---- workspaces ----------------------------------------------------------

  function newWorkspace(name?: string): void {
    workspaceCounter += 1
    const tab = makeTab(null)
    const pane = createPane(newId('pane'), [tab])
    const ws: Workspace = {
      id: newId('ws'),
      name: name ?? `Workspace ${workspaceCounter}`,
      root: pane,
      focusedPaneId: pane.id
    }
    workspaces.value.push(ws)
    activeWorkspaceId.value = ws.id
    void startSession(tab)
  }

  function selectWorkspace(id: string): void {
    if (workspaces.value.some((ws) => ws.id === id)) activeWorkspaceId.value = id
  }

  function selectWorkspaceIndex(index: number): void {
    const ws = workspaces.value[index]
    if (ws) activeWorkspaceId.value = ws.id
  }

  function renameWorkspace(id: string, name: string): void {
    const ws = workspaces.value.find((w) => w.id === id)
    const trimmed = name.trim()
    if (ws && trimmed) ws.name = trimmed.slice(0, 64)
  }

  function closeWorkspace(id: string): void {
    const index = workspaces.value.findIndex((w) => w.id === id)
    const ws = workspaces.value[index]
    if (!ws) return
    allTabs(ws.root).forEach((t) => {
      void window.api.pty.kill(t.sessionId)
      registry.dispose(t.sessionId)
    })
    workspaces.value.splice(index, 1)
    if (workspaces.value.length === 0) {
      // Closing the last workspace closes the window.
      window.close()
      return
    }
    if (activeWorkspaceId.value === id) {
      activeWorkspaceId.value = (workspaces.value[Math.max(0, index - 1)] as Workspace).id
    }
  }

  function moveWorkspace(fromIndex: number, toIndex: number): void {
    const list = workspaces.value
    if (fromIndex === toIndex || !list[fromIndex]) return
    const [moved] = list.splice(fromIndex, 1)
    list.splice(Math.min(toIndex, list.length), 0, moved as Workspace)
  }

  // ---- sending saved commands ------------------------------------------------

  /**
   * Pastes text into a session (bracketed paste when the shell supports it) and
   * optionally presses Enter. Returns false when there is no live session.
   */
  function sendToSession(sessionId: string, text: string, execute: boolean): boolean {
    const handle = registry.get(sessionId)
    const tab = tabBySession(sessionId)
    if (!handle || tab?.status !== 'running') return false
    handle.term.paste(text.replace(/\r?\n$/, ''))
    if (execute) window.api.pty.write(sessionId, '\r')
    registry.focus(sessionId)
    return true
  }

  /** Sends text to the focused tab, opening a new tab when there is no live one. */
  function sendToActive(text: string, execute: boolean): void {
    const tab = activeTab.value
    if (tab && sendToSession(tab.sessionId, text, execute)) return
    if (execute) newTab(undefined, null, text)
    else newTab(undefined, null)
  }

  function currentSelection(): string {
    const sessionId = activeTab.value?.sessionId
    const term = sessionId ? registry.get(sessionId)?.term : undefined
    return term?.hasSelection() ? term.getSelection() : ''
  }

  // ---- keyboard handled inside a terminal -----------------------------------

  function handleTerminalKey(sessionId: string, event: KeyboardEvent): boolean {
    const tab = tabBySession(sessionId)
    if (tab?.status === 'exited' && event.key === 'Enter') {
      restartTab(sessionId)
      return true
    }
    const ctrlOnly = event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey
    const isWindows = navigator.userAgent.includes('Windows')
    // Windows Terminal convention: Ctrl+C copies when text is selected, Ctrl+V pastes.
    if (isWindows && ctrlOnly && event.code === 'KeyC' && registry.copySelection(sessionId)) {
      return true
    }
    if (isWindows && ctrlOnly && event.code === 'KeyV') {
      void registry.paste(sessionId)
      return true
    }
    return false
  }

  // ---- view settings ---------------------------------------------------------

  function setTheme(name: ThemeName): void {
    theme.value = name
  }

  function zoom(delta: 1 | -1 | 0): void {
    fontSize.value = delta === 0 ? DEFAULT_FONT_SIZE : fontSize.value + delta
    registry.setFontSize(fontSize.value)
    fontSize.value = registry.getFontSize()
  }

  watch(
    theme,
    (name) => {
      registry.setTheme(terminalThemes[name])
      document.documentElement.dataset['theme'] = name
      localStorage.setItem(THEME_KEY, name)
    },
    { immediate: true }
  )
  watch(fontSize, (size) => localStorage.setItem(FONT_KEY, String(size)))

  // Focus follows the active tab of the focused pane.
  watch(
    () => activeTab.value?.sessionId,
    (sessionId) => {
      if (!sessionId) return
      requestAnimationFrame(() => {
        registry.fit(sessionId)
        registry.focus(sessionId)
        const term = registry.get(sessionId)?.term
        if (term) terminalSize.value = { cols: term.cols, rows: term.rows }
      })
      updateTab(sessionId, (t) => (t.unread ? { ...t, unread: 0 } : t))
    }
  )

  async function init(): Promise<void> {
    const result = await window.api.shells.list()
    profiles.value = result.ok ? result.data : []
    if (workspaces.value.length === 0) newWorkspace('Local')
  }

  return {
    // state
    workspaces,
    activeWorkspaceId,
    activeWorkspace,
    focusedPane,
    activeTab,
    profiles,
    theme,
    fontSize,
    findOpenForPane,
    terminalSize,
    registry,
    // actions
    init,
    newTab,
    newSshTab,
    newSshWorkspace,
    activateTab,
    cycleTab,
    closeTab,
    moveTab,
    split,
    closePane,
    focusPane,
    moveFocus,
    resizeSplit,
    newWorkspace,
    selectWorkspace,
    selectWorkspaceIndex,
    renameWorkspace,
    closeWorkspace,
    moveWorkspace,
    setTheme,
    zoom,
    sendToActive,
    sendToSession,
    currentSelection,
    tabBySession,
    workspaceBySession
  }
})
