import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import {
  ipcContract,
  type IpcChannel,
  type IpcRequest,
  type IpcResponse,
  type IpcResult
} from '@shared/ipc-contract'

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
