/**
 * Plain lists of IPC channel names, with no runtime dependencies, so the
 * sandboxed preload can import them. Must match `src/shared/ipc-contract.ts`
 * (checked by tests/unit/ipc-contract.test.ts).
 */

/** Request/response channels (renderer invokes, main answers). */
export const IPC_CHANNELS = [
  'app:getInfo',
  'app:ping',
  'window:new',
  'shell:listProfiles',
  'pty:create',
  'pty:kill',
  'clipboard:readText',
  'clipboard:writeText',
  'shell:openExternal',
  'library:snapshot',
  'library:search',
  'library:getItem',
  'library:saveItem',
  'library:deleteItem',
  'library:moveItem',
  'library:setFavorite',
  'library:markUsed',
  'library:saveFolder',
  'library:deleteFolder',
  'library:saveLabel',
  'library:deleteLabel',
  'library:saveTag',
  'library:deleteTag',
  'library:export',
  'library:importOpen',
  'library:importApply',
  'library:readHistory',
  'library:importCommands',
  'ssh:connect',
  'ssh:capabilities',
  'ssh:getServer',
  'ssh:saveServer',
  'ssh:pickKeyFile',
  'ssh:forgetHostKeys',
  'ssh:readConfig',
  'ssh:importConfig',
  'sftp:list',
  'sftp:mkdir',
  'sftp:rename',
  'sftp:delete',
  'sftp:chmod',
  'sftp:upload',
  'sftp:download',
  'sftp:cancel',
  'sftp:transfers',
  'tunnel:listSaved',
  'tunnel:save',
  'tunnel:delete',
  'tunnel:list',
  'tunnel:start',
  'tunnel:stop',
  'security:status',
  'security:unlock',
  'security:lock',
  'security:enable',
  'security:change',
  'security:disable',
  'security:setRemember',
  'security:updateSettings',
  'update:status',
  'update:check',
  'update:install',
  'ai:status',
  'ai:detect',
  'ai:saveConnection',
  'ai:inspect',
  'ai:deleteConnection',
  'ai:updateSettings',
  'ai:send',
  'ai:stop',
  'ai:endChat',
  'ai:toolResult',
  'log:state',
  'log:updateSettings',
  'log:chooseDirectory',
  'log:start',
  'log:stop',
  'log:reveal'
] as const

/** Fire-and-forget channels (renderer sends, main validates, no reply). */
export const IPC_SEND_CHANNELS = ['pty:write', 'pty:resize'] as const

/** Events pushed from main to the renderer. */
export const IPC_EVENT_CHANNELS = [
  'pty:data',
  'pty:exit',
  'library:changed',
  'ssh:ready',
  'sftp:transfer',
  'tunnel:status',
  'security:changed',
  'update:changed',
  'ai:event',
  'ai:toolRequest',
  'ai:changed',
  'log:changed'
] as const

export type IpcChannelName = (typeof IPC_CHANNELS)[number]
export type IpcSendChannelName = (typeof IPC_SEND_CHANNELS)[number]
export type IpcEventChannelName = (typeof IPC_EVENT_CHANNELS)[number]

export function isIpcChannelName(value: unknown): value is IpcChannelName {
  return typeof value === 'string' && (IPC_CHANNELS as readonly string[]).includes(value)
}

export function isIpcSendChannelName(value: unknown): value is IpcSendChannelName {
  return typeof value === 'string' && (IPC_SEND_CHANNELS as readonly string[]).includes(value)
}

export function isIpcEventChannelName(value: unknown): value is IpcEventChannelName {
  return typeof value === 'string' && (IPC_EVENT_CHANNELS as readonly string[]).includes(value)
}
