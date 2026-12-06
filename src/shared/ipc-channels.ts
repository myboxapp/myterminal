/**
 * Plain list of IPC channel names, with no runtime dependencies, so the
 * sandboxed preload can import it. Must match the keys of `ipcContract`
 * (checked by tests/unit/ipc-contract.test.ts).
 */
export const IPC_CHANNELS = ['app:getInfo', 'app:ping', 'window:new'] as const

export type IpcChannelName = (typeof IPC_CHANNELS)[number]

export function isIpcChannelName(value: unknown): value is IpcChannelName {
  return typeof value === 'string' && (IPC_CHANNELS as readonly string[]).includes(value)
}
