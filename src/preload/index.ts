import { contextBridge, ipcRenderer, webUtils } from 'electron'
// Type-only imports: zod schemas stay in main, the preload bundles no runtime deps.
import type {
  IpcChannel,
  IpcEventChannel,
  IpcEventPayload,
  IpcRequest,
  IpcResponse,
  IpcResult,
  IpcSendChannel,
  IpcSendPayload
} from '@shared/ipc-contract'
import { isIpcChannelName, isIpcEventChannelName, isIpcSendChannelName } from '@shared/ipc-channels'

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

function send<C extends IpcSendChannel>(channel: C, payload: IpcSendPayload<C>): void {
  if (isIpcSendChannelName(channel)) ipcRenderer.send(channel, payload)
}

type Listener<C extends IpcEventChannel> = (payload: IpcEventPayload<C>) => void

/** One IPC listener per event channel, fanned out to subscribers. */
const listeners = new Map<IpcEventChannel, Set<Listener<IpcEventChannel>>>()

function subscribe<C extends IpcEventChannel>(channel: C, listener: Listener<C>): () => void {
  if (!isIpcEventChannelName(channel)) return () => {}
  let set = listeners.get(channel)
  if (!set) {
    const created = new Set<Listener<IpcEventChannel>>()
    listeners.set(channel, created)
    ipcRenderer.on(channel, (_event, payload: IpcEventPayload<C>) => {
      for (const fn of created) fn(payload)
    })
    set = created
  }
  set.add(listener as Listener<IpcEventChannel>)
  return () => {
    set.delete(listener as Listener<IpcEventChannel>)
  }
}

/** The only surface the renderer can reach. No raw ipcRenderer, no Node APIs. */
const api = {
  app: {
    getInfo: () => invoke('app:getInfo', undefined),
    ping: (message: string) => invoke('app:ping', { message })
  },
  window: {
    open: () => invoke('window:new', undefined)
  },
  shells: {
    list: () => invoke('shell:listProfiles', undefined)
  },
  pty: {
    create: (request: IpcRequest<'pty:create'>) => invoke('pty:create', request),
    kill: (sessionId: string) => invoke('pty:kill', { sessionId }),
    write: (sessionId: string, data: string) => send('pty:write', { sessionId, data }),
    resize: (sessionId: string, cols: number, rows: number) =>
      send('pty:resize', { sessionId, cols, rows }),
    onData: (listener: Listener<'pty:data'>) => subscribe('pty:data', listener),
    onExit: (listener: Listener<'pty:exit'>) => subscribe('pty:exit', listener)
  },
  clipboard: {
    readText: () => invoke('clipboard:readText', undefined),
    writeText: (text: string) => invoke('clipboard:writeText', { text })
  },
  links: {
    open: (url: string) => invoke('shell:openExternal', { url })
  },
  library: {
    snapshot: () => invoke('library:snapshot', undefined),
    search: (request: IpcRequest<'library:search'>) => invoke('library:search', request),
    getItem: (id: string) => invoke('library:getItem', { id }),
    saveItem: (input: IpcRequest<'library:saveItem'>) => invoke('library:saveItem', input),
    deleteItem: (id: string) => invoke('library:deleteItem', { id }),
    moveItem: (id: string, folderId: string | null) => invoke('library:moveItem', { id, folderId }),
    setFavorite: (id: string, value: boolean) => invoke('library:setFavorite', { id, value }),
    markUsed: (id: string) => invoke('library:markUsed', { id }),
    saveFolder: (input: IpcRequest<'library:saveFolder'>) => invoke('library:saveFolder', input),
    deleteFolder: (id: string) => invoke('library:deleteFolder', { id }),
    saveLabel: (input: IpcRequest<'library:saveLabel'>) => invoke('library:saveLabel', input),
    deleteLabel: (id: string) => invoke('library:deleteLabel', { id }),
    saveTag: (input: IpcRequest<'library:saveTag'>) => invoke('library:saveTag', input),
    deleteTag: (id: string) => invoke('library:deleteTag', { id }),
    exportToFile: (folderId: string | null, format: 'shellcraft' | 'markdown') =>
      invoke('library:export', { folderId, format }),
    importOpen: () => invoke('library:importOpen', undefined),
    importApply: (request: IpcRequest<'library:importApply'>) =>
      invoke('library:importApply', request),
    readHistory: () => invoke('library:readHistory', undefined),
    importCommands: (request: IpcRequest<'library:importCommands'>) =>
      invoke('library:importCommands', request),
    onChanged: (listener: Listener<'library:changed'>) => subscribe('library:changed', listener)
  },
  ssh: {
    connect: (request: IpcRequest<'ssh:connect'>) => invoke('ssh:connect', request),
    capabilities: () => invoke('ssh:capabilities', undefined),
    getServer: (id: string) => invoke('ssh:getServer', { id }),
    saveServer: (input: IpcRequest<'ssh:saveServer'>) => invoke('ssh:saveServer', input),
    pickKeyFile: () => invoke('ssh:pickKeyFile', undefined),
    forgetHostKeys: (serverId: string) => invoke('ssh:forgetHostKeys', { serverId }),
    readConfig: () => invoke('ssh:readConfig', undefined),
    importConfig: (request: IpcRequest<'ssh:importConfig'>) => invoke('ssh:importConfig', request),
    onReady: (listener: Listener<'ssh:ready'>) => subscribe('ssh:ready', listener)
  },
  sftp: {
    list: (sessionId: string, path?: string) =>
      invoke('sftp:list', path === undefined ? { sessionId } : { sessionId, path }),
    mkdir: (sessionId: string, dir: string, name: string) =>
      invoke('sftp:mkdir', { sessionId, dir, name }),
    rename: (sessionId: string, path: string, newName: string) =>
      invoke('sftp:rename', { sessionId, path, newName }),
    delete: (sessionId: string, paths: string[]) => invoke('sftp:delete', { sessionId, paths }),
    chmod: (sessionId: string, path: string, mode: number) =>
      invoke('sftp:chmod', { sessionId, path, mode }),
    upload: (request: IpcRequest<'sftp:upload'>) => invoke('sftp:upload', request),
    download: (sessionId: string, paths: string[]) => invoke('sftp:download', { sessionId, paths }),
    cancel: (sessionId: string, transferId: string) =>
      invoke('sftp:cancel', { sessionId, transferId }),
    transfers: () => invoke('sftp:transfers', undefined),
    /** Local path of a file dropped on the page (Electron no longer exposes File.path). */
    pathForFile: (file: File) => webUtils.getPathForFile(file),
    onTransfer: (listener: Listener<'sftp:transfer'>) => subscribe('sftp:transfer', listener)
  },
  tunnels: {
    listSaved: (serverId: string) => invoke('tunnel:listSaved', { serverId }),
    save: (input: IpcRequest<'tunnel:save'>) => invoke('tunnel:save', input),
    delete: (id: string) => invoke('tunnel:delete', { id }),
    list: (sessionId: string) => invoke('tunnel:list', { sessionId }),
    start: (request: IpcRequest<'tunnel:start'>) => invoke('tunnel:start', request),
    stop: (sessionId: string, key: string) => invoke('tunnel:stop', { sessionId, key }),
    onStatus: (listener: Listener<'tunnel:status'>) => subscribe('tunnel:status', listener)
  },
  security: {
    status: () => invoke('security:status', undefined),
    unlock: (password: string, remember: boolean) =>
      invoke('security:unlock', { password, remember }),
    lock: () => invoke('security:lock', undefined),
    enable: (password: string, remember: boolean) =>
      invoke('security:enable', { password, remember }),
    change: (current: string, next: string) => invoke('security:change', { current, next }),
    disable: (current: string) => invoke('security:disable', { current }),
    setRemember: (remember: boolean) => invoke('security:setRemember', { remember }),
    updateSettings: (settings: IpcRequest<'security:updateSettings'>) =>
      invoke('security:updateSettings', settings),
    onChanged: (listener: Listener<'security:changed'>) => subscribe('security:changed', listener)
  },
  updates: {
    status: () => invoke('update:status', undefined),
    check: () => invoke('update:check', undefined),
    install: () => invoke('update:install', undefined),
    onChanged: (listener: Listener<'update:changed'>) => subscribe('update:changed', listener)
  },
  ai: {
    status: () => invoke('ai:status', undefined),
    detect: () => invoke('ai:detect', undefined),
    saveConnection: (input: IpcRequest<'ai:saveConnection'>) => invoke('ai:saveConnection', input),
    deleteConnection: (id: string) => invoke('ai:deleteConnection', { id }),
    inspect: (connectionId: string, refresh = false) =>
      invoke('ai:inspect', { connectionId, refresh }),
    updateSettings: (patch: IpcRequest<'ai:updateSettings'>) => invoke('ai:updateSettings', patch),
    send: (request: IpcRequest<'ai:send'>) => invoke('ai:send', request),
    stop: (chatId: string) => invoke('ai:stop', { chatId }),
    endChat: (chatId: string) => invoke('ai:endChat', { chatId }),
    toolResult: (request: IpcRequest<'ai:toolResult'>) => invoke('ai:toolResult', request),
    onEvent: (listener: Listener<'ai:event'>) => subscribe('ai:event', listener),
    onToolRequest: (listener: Listener<'ai:toolRequest'>) => subscribe('ai:toolRequest', listener),
    onChanged: (listener: Listener<'ai:changed'>) => subscribe('ai:changed', listener)
  },
  logs: {
    state: () => invoke('log:state', undefined),
    updateSettings: (patch: IpcRequest<'log:updateSettings'>) =>
      invoke('log:updateSettings', patch),
    chooseDirectory: () => invoke('log:chooseDirectory', undefined),
    start: (sessionId: string, title: string) => invoke('log:start', { sessionId, title }),
    stop: (sessionId: string) => invoke('log:stop', { sessionId }),
    reveal: (sessionId?: string) =>
      invoke('log:reveal', sessionId === undefined ? {} : { sessionId }),
    onChanged: (listener: Listener<'log:changed'>) => subscribe('log:changed', listener)
  }
} as const

export type ShellCraftApi = typeof api

contextBridge.exposeInMainWorld('api', api)
