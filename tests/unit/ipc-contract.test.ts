import { describe, expect, it, vi } from 'vitest'
import {
  ipcChannels,
  ipcContract,
  ipcEventChannels,
  ipcSendChannels,
  ipcSendContract
} from '@shared/ipc-contract'
import {
  IPC_CHANNELS,
  IPC_EVENT_CHANNELS,
  IPC_SEND_CHANNELS,
  isIpcChannelName
} from '@shared/ipc-channels'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
const { runHandler } = await import('../../src/main/ipc')

const fakeEvent = {} as Parameters<typeof runHandler>[3]

describe('ipc contract', () => {
  it('keeps the preload channel list in sync with the contract', () => {
    expect([...IPC_CHANNELS].sort()).toEqual([...ipcChannels].sort())
    expect([...IPC_SEND_CHANNELS].sort()).toEqual([...ipcSendChannels].sort())
    expect([...IPC_EVENT_CHANNELS].sort()).toEqual([...ipcEventChannels].sort())
  })

  it('rejects session ids that could be abused', () => {
    const write = ipcSendContract['pty:write']
    expect(write.safeParse({ sessionId: 'pty_abc-123', data: 'ls' }).success).toBe(true)
    expect(write.safeParse({ sessionId: '../etc', data: 'ls' }).success).toBe(false)
    expect(write.safeParse({ sessionId: 'x'.repeat(65), data: 'ls' }).success).toBe(false)
  })

  it('only opens http and https links', () => {
    const open = ipcContract['shell:openExternal'].request
    expect(open.safeParse({ url: 'https://example.com' }).success).toBe(true)
    expect(open.safeParse({ url: 'file:///C:/Windows/System32/calc.exe' }).success).toBe(false)
    expect(open.safeParse({ url: 'javascript:alert(1)' }).success).toBe(false)
  })

  it('recognises only declared channels', () => {
    expect(isIpcChannelName('app:ping')).toBe(true)
    expect(isIpcChannelName('fs:readFile')).toBe(false)
    expect(isIpcChannelName(42)).toBe(false)
  })

  it('rejects oversized ping messages', () => {
    const big = 'x'.repeat(1_001)
    expect(ipcContract['app:ping'].request.safeParse({ message: big }).success).toBe(false)
  })
})

describe('runHandler', () => {
  it('passes a valid request through and validates the response', async () => {
    const result = await runHandler(
      'app:ping',
      ({ message }) => ({ reply: `pong: ${message}`, receivedAt: 1 }),
      { message: 'hi' },
      fakeEvent
    )
    expect(result).toEqual({ ok: true, data: { reply: 'pong: hi', receivedAt: 1 } })
  })

  it('refuses an invalid request without calling the handler', async () => {
    const handler = vi.fn()
    const result = await runHandler('app:ping', handler, { message: 123 }, fakeEvent)
    expect(handler).not.toHaveBeenCalled()
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } })
  })

  it('refuses a response that breaks the contract', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await runHandler(
      'app:ping',
      () => ({ reply: 1 }) as never,
      { message: 'hi' },
      fakeEvent
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_RESPONSE' } })
  })

  it('hides handler errors behind a generic message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await runHandler(
      'app:ping',
      () => {
        throw new Error('secret detail')
      },
      { message: 'hi' },
      fakeEvent
    )
    expect(result).toEqual({
      ok: false,
      error: { code: 'HANDLER_FAILED', message: 'app:ping failed' }
    })
  })
})
