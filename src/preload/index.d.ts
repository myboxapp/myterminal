import type { ShelltronApi } from './index'

declare global {
  interface Window {
    api: ShelltronApi
  }
}

export {}
