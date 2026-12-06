import { app } from 'electron'
import { handle } from './ipc'
import { isTrustedSender } from './security'
import { createMainWindow } from './windows'

export function registerIpcHandlers(): void {
  handle(
    'app:getInfo',
    () => ({
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform as 'win32' | 'linux' | 'darwin',
      arch: process.arch,
      versions: {
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node
      }
    }),
    isTrustedSender
  )

  handle(
    'app:ping',
    ({ message }) => ({ reply: `pong: ${message}`, receivedAt: Date.now() }),
    isTrustedSender
  )

  handle('window:new', () => ({ windowId: createMainWindow().id }), isTrustedSender)
}
