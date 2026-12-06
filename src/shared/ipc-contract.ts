import { z } from 'zod'
import type { IpcChannelName } from './ipc-channels'

/**
 * Single source of truth for every request/response IPC channel.
 *
 * Main validates each request and response against these schemas, and the
 * preload only exposes channels listed here. Adding a feature means adding a
 * channel here first; nothing else can cross the process boundary.
 */
export const ipcContract = {
  'app:getInfo': {
    request: z.undefined(),
    response: z.object({
      name: z.string(),
      version: z.string(),
      platform: z.enum(['win32', 'linux', 'darwin']),
      arch: z.string(),
      versions: z.object({
        electron: z.string(),
        chrome: z.string(),
        node: z.string()
      })
    })
  },
  'app:ping': {
    request: z.object({ message: z.string().max(1_000) }),
    response: z.object({ reply: z.string(), receivedAt: z.number().int() })
  },
  'window:new': {
    request: z.undefined(),
    response: z.object({ windowId: z.number().int().positive() })
  }
} as const satisfies Record<IpcChannelName, { request: z.ZodType; response: z.ZodType }>

export type IpcContract = typeof ipcContract
export type IpcChannel = keyof IpcContract
export type IpcRequest<C extends IpcChannel> = z.input<IpcContract[C]['request']>
export type IpcResponse<C extends IpcChannel> = z.output<IpcContract[C]['response']>

export const ipcChannels = Object.keys(ipcContract) as IpcChannel[]

export function isIpcChannel(value: unknown): value is IpcChannel {
  return typeof value === 'string' && Object.hasOwn(ipcContract, value)
}

/** Error shape returned to the renderer; never carries stack traces. */
export const ipcErrorSchema = z.object({
  code: z.enum(['INVALID_REQUEST', 'INVALID_RESPONSE', 'UNKNOWN_CHANNEL', 'HANDLER_FAILED']),
  message: z.string()
})
export type IpcError = z.infer<typeof ipcErrorSchema>

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }
