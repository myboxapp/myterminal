import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { IpcResponse } from '@shared/ipc-contract'

export type AppInfo = IpcResponse<'app:getInfo'>

export const useAppStore = defineStore('app', () => {
  const info = ref<AppInfo | null>(null)
  const error = ref<string | null>(null)
  const sidebarVisible = ref(true)

  async function load(): Promise<void> {
    const result = await window.api.app.getInfo()
    if (result.ok) info.value = result.data
    else error.value = result.error.message
  }

  function toggleSidebar(): void {
    sidebarVisible.value = !sidebarVisible.value
  }

  return { info, error, sidebarVisible, load, toggleSidebar }
})
