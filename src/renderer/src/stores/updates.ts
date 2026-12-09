import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { UpdateStatus } from '@shared/updates'

export const useUpdateStore = defineStore('updates', () => {
  const status = ref<UpdateStatus | null>(null)
  /** Show "Up to date" / errors only right after the user asked; background checks stay quiet. */
  const showResult = ref(false)
  let unsubscribe: (() => void) | null = null
  let hideTimer: ReturnType<typeof setTimeout> | undefined

  async function init(): Promise<void> {
    unsubscribe ??= window.api.updates.onChanged((next) => {
      status.value = next
    })
    const result = await window.api.updates.status()
    if (result.ok) status.value = result.data
  }

  async function check(): Promise<void> {
    clearTimeout(hideTimer)
    showResult.value = true
    const result = await window.api.updates.check()
    if (result.ok) status.value = result.data
    hideTimer = setTimeout(() => {
      showResult.value = false
    }, 10_000)
  }

  async function install(): Promise<void> {
    await window.api.updates.install()
  }

  return { status, showResult, init, check, install }
})
