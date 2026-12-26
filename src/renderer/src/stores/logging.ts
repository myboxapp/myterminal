import { defineStore } from 'pinia'
import { ref } from 'vue'
import { defaultLogSettings, type LogSettings } from '@shared/logging'
import { useWorkspaceStore } from './workspaces'

/**
 * Session logging in the renderer: which tabs are being recorded (main pushes
 * every start/stop, auto-started logs included) and the logging settings.
 */
export const useLoggingStore = defineStore('logging', () => {
  const workspaces = useWorkspaceStore()
  /** sessionId -> log file path. */
  const active = ref<Record<string, string>>({})
  const settings = ref<LogSettings>(defaultLogSettings())
  const resolvedDirectory = ref('')
  const message = ref<string | null>(null)
  let messageTimer: ReturnType<typeof setTimeout> | undefined
  let started = false

  function say(text: string): void {
    message.value = text
    clearTimeout(messageTimer)
    messageTimer = setTimeout(() => (message.value = null), 6000)
  }

  function applyState(state: {
    settings: LogSettings
    resolvedDirectory: string
    active: { sessionId: string; path: string }[]
  }): void {
    settings.value = state.settings
    resolvedDirectory.value = state.resolvedDirectory
    active.value = Object.fromEntries(state.active.map((a) => [a.sessionId, a.path]))
  }

  async function init(): Promise<void> {
    if (!started) {
      started = true
      window.api.logs.onChanged(({ sessionId, path }) => {
        const next = { ...active.value }
        if (path) next[sessionId] = path
        else delete next[sessionId]
        active.value = next
      })
    }
    const result = await window.api.logs.state()
    if (result.ok) applyState(result.data)
  }

  async function updateSettings(patch: Partial<LogSettings>): Promise<void> {
    const result = await window.api.logs.updateSettings(patch)
    if (result.ok) applyState(result.data)
    else say(result.error.message)
  }

  async function chooseDirectory(): Promise<void> {
    const result = await window.api.logs.chooseDirectory()
    if (result.ok && result.data.directory) {
      await updateSettings({ directory: result.data.directory })
    }
  }

  const isLogging = (sessionId: string | undefined): boolean =>
    !!sessionId && sessionId in active.value

  async function start(sessionId: string): Promise<void> {
    const title = workspaces.tabBySession(sessionId)?.title ?? 'terminal'
    const result = await window.api.logs.start(sessionId, title)
    if (result.ok) {
      active.value = { ...active.value, [sessionId]: result.data.path }
      say(`Logging to ${result.data.path}`)
    } else {
      say(result.error.message)
    }
  }

  async function stop(sessionId: string): Promise<void> {
    const result = await window.api.logs.stop(sessionId)
    const next = { ...active.value }
    delete next[sessionId]
    active.value = next
    if (result.ok && result.data.path) say(`Log saved: ${result.data.path}`)
  }

  /** Ctrl+Shift+G and the status bar button: start or stop the active tab's log. */
  async function toggle(sessionId = workspaces.activeTab?.sessionId): Promise<void> {
    if (!sessionId) return
    const tab = workspaces.tabBySession(sessionId)
    if (tab?.status === 'exited' && !isLogging(sessionId)) {
      say('This terminal has exited; there is nothing left to log.')
      return
    }
    if (isLogging(sessionId)) await stop(sessionId)
    else await start(sessionId)
  }

  function reveal(sessionId?: string): void {
    void window.api.logs.reveal(sessionId && isLogging(sessionId) ? sessionId : undefined)
  }

  return {
    active,
    settings,
    resolvedDirectory,
    message,
    init,
    updateSettings,
    chooseDirectory,
    isLogging,
    start,
    stop,
    toggle,
    reveal
  }
})
