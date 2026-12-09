import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { IpcResult } from '@shared/ipc-contract'
import type { SecuritySettings, SecurityStatus } from '@shared/security'

const NUDGE_DISMISSED_KEY = 'shellcraft.security.nudgeDismissed'

/** Master password state and actions. Passwords go to main and are not kept here. */
export const useSecurityStore = defineStore('security', () => {
  const status = ref<SecurityStatus | null>(null)
  const dialogOpen = ref(false)
  const nudgeDismissed = ref(localStorage.getItem(NUDGE_DISMISSED_KEY) === '1')

  let subscribed = false
  async function load(): Promise<void> {
    if (!subscribed) {
      subscribed = true
      window.api.security.onChanged((next) => (status.value = next))
    }
    const result = await window.api.security.status()
    if (result.ok) status.value = result.data
  }

  /** Runs an action; returns an error message, or null when it worked. */
  async function act<T>(
    call: Promise<IpcResult<T>>,
    apply: (data: T) => SecurityStatus
  ): Promise<string | null> {
    const result = await call
    if (!result.ok) return result.error.message
    status.value = apply(result.data)
    return null
  }

  const same = (s: SecurityStatus) => s

  return {
    status,
    dialogOpen,
    nudgeDismissed,
    load,
    unlock: (password: string, remember: boolean) =>
      act(window.api.security.unlock(password, remember), same),
    lock: () => act(window.api.security.lock(), same),
    enable: (password: string, remember: boolean) =>
      act(window.api.security.enable(password, remember), same),
    change: (current: string, next: string) => act(window.api.security.change(current, next), same),
    async disable(current: string): Promise<{ error: string | null; droppedSecrets: number }> {
      let dropped = 0
      const error = await act(window.api.security.disable(current), (data) => {
        dropped = data.droppedSecrets
        return data.status
      })
      return { error, droppedSecrets: dropped }
    },
    setRemember: (remember: boolean) => act(window.api.security.setRemember(remember), same),
    updateSettings: (settings: SecuritySettings) =>
      act(window.api.security.updateSettings(settings), same),
    dismissNudge(): void {
      nudgeDismissed.value = true
      localStorage.setItem(NUDGE_DISMISSED_KEY, '1')
    }
  }
})
