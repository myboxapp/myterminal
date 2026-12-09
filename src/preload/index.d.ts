import type { ShellCraftApi } from './index'

declare global {
  interface Window {
    api: ShellCraftApi
  }
}

export {}
