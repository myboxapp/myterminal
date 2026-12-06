import type { MyTerminalApi } from './index'

declare global {
  interface Window {
    api: MyTerminalApi
  }
}

export {}
