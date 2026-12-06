import { contextBridge, ipcRenderer } from 'electron'
// Type-only import: zod schemas stay in main, the preload bundles no runtime deps.
import type { IpcChannel, IpcRequest, IpcResponse, IpcResult } from '@shared/ipc-contract'
import { isIpcChannelName } from '@shared/ipc-channels'

function invoke<C extends IpcChannel>(
  channel: C,
  request: IpcRequest<C>
): Promise<IpcResult<IpcResponse<C>>> {
  if (!isIpcChannelName(channel)) {
    return Promise.resolve({
      ok: false,
      error: { code: 'UNKNOWN_CHANNEL', message: 'Unknown channel' }
    })
  }
  return ipcRenderer.invoke(channel, request) as Promise<IpcResult<IpcResponse<C>>>
}

/** The only surface the renderer can reach. No raw ipcRenderer, no Node APIs. */
const api = {
  app: {
    getInfo: () => invoke('app:getInfo', undefined),
    ping: (message: string) => invoke('app:ping', { message })
  },
  window: {
    open: () => invoke('window:new', undefined)
  }
} as const

export type MyTerminalApi = typeof api

contextBridge.exposeInMainWorld('api', api)
