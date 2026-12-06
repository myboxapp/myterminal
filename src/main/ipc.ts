import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import type { z } from 'zod'
import {
  ipcContract,
  ipcSendContract,
  type IpcChannel,
  type IpcEventChannel,
  type IpcEventPayload,
  type IpcRequest,
  type IpcResponse,
  type IpcResult,
  type IpcSendChannel
} from '@shared/ipc-contract'
import { UserFacingError } from './errors'

type Handler<C extends IpcChannel> = (
  request: IpcRequest<C>,
  event: IpcMainInvokeEvent
) => IpcResponse<C> | Promise<IpcResponse<C>>

/**
 * Runs one IPC request through the contract: validate input, call the handler,
 * validate output. Exported separately so it can be unit tested without Electron.
 */
export async function runHandler<C extends IpcChannel>(
  channel: C,
  handler: Handler<C>,
  rawRequest: unknown,
  event: IpcMainInvokeEvent
): Promise<IpcResult<IpcResponse<C>>> {
  const { request: requestSchema, response: responseSchema } = ipcContract[channel]

  const parsedRequest = requestSchema.safeParse(rawRequest)
  if (!parsedRequest.success) {
    return {
      ok: false,
      error: { code: 'INVALID_REQUEST', message: `Invalid request for ${channel}` }
    }
  }

  let result: unknown
  try {
    result = await handler(parsedRequest.data as IpcRequest<C>, event)
  } catch (error) {
    if (error instanceof UserFacingError) {
      return { ok: false, error: { code: 'REJECTED', message: error.message } }
    }
    console.error(`[ipc] handler for ${channel} failed`, error)
    return { ok: false, error: { code: 'HANDLER_FAILED', message: `${channel} failed` } }
  }

  const parsedResponse = responseSchema.safeParse(result)
  if (!parsedResponse.success) {
    console.error(`[ipc] invalid response from ${channel}`, parsedResponse.error)
    return {
      ok: false,
      error: { code: 'INVALID_RESPONSE', message: `Invalid response from ${channel}` }
    }
  }

  return { ok: true, data: parsedResponse.data as IpcResponse<C> }
}

/** Registers a handler for a channel declared in the contract. */
export function handle<C extends IpcChannel>(
  channel: C,
  handler: Handler<C>,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean
): void {
  ipcMain.handle(channel, async (event, rawRequest: unknown) => {
    if (!isTrustedSender(event)) {
      return {
        ok: false,
        error: { code: 'UNKNOWN_CHANNEL', message: 'Untrusted sender' }
      } satisfies IpcResult<never>
    }
    return runHandler(channel, handler, rawRequest, event)
  })
}

/**
 * Registers a listener for a fire-and-forget channel. Payloads that fail
 * validation, or come from an untrusted sender, are dropped.
 */
export function onSend<C extends IpcSendChannel>(
  channel: C,
  listener: (payload: z.output<(typeof ipcSendContract)[C]>, event: IpcMainEvent) => void,
  isTrustedSender: (event: IpcMainEvent) => boolean
): void {
  ipcMain.on(channel, (event, raw: unknown) => {
    if (!isTrustedSender(event)) return
    const parsed = ipcSendContract[channel].safeParse(raw)
    if (!parsed.success) return
    listener(parsed.data as z.output<(typeof ipcSendContract)[C]>, event)
  })
}

/** Sends a typed event to one renderer. */
export function emit<C extends IpcEventChannel>(
  contents: WebContents,
  channel: C,
  payload: IpcEventPayload<C>
): void {
  if (!contents.isDestroyed()) contents.send(channel, payload)
}
