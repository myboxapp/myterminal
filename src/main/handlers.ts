import { app, clipboard, shell } from 'electron'
import { emit, handle, onSend } from './ipc'
import { ptyManager } from './pty'
import { detectShellProfiles } from './pty/shells'
import { isSafeExternalUrl, isTrustedSender } from './security'
import { sshManager } from './ssh/service'
import { autoStartLog, sessionLogs } from './logging/service'
import { createMainWindow } from './windows'

export function registerIpcHandlers(): void {
  handle(
    'app:getInfo',
    () => ({
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform as 'win32' | 'linux' | 'darwin',
      arch: process.arch,
      testMode: process.env['SHELLCRAFT_TEST'] === '1',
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

  handle('shell:listProfiles', () => detectShellProfiles(), isTrustedSender)

  handle(
    'pty:create',
    ({ sessionId, profileId, cols, rows, cwd }, event) => {
      const profiles = detectShellProfiles()
      const profile =
        profiles.find((p) => p.id === profileId) ?? profiles.find((p) => p.isDefault) ?? profiles[0]
      if (!profile) throw new Error('No shell found')

      const contents = event.sender
      const ownerId = contents.id
      const { pid } = ptyManager.create({
        sessionId,
        profile,
        cols,
        rows,
        cwd,
        sink: {
          ownerId,
          isDestroyed: () => contents.isDestroyed(),
          data: (id, data) => {
            sessionLogs.write(id, data)
            emit(contents, 'pty:data', { sessionId: id, data })
          },
          exit: (id, exitCode, signal) => {
            sessionLogs.stop(id, `process exited with code ${exitCode}`)
            emit(contents, 'pty:exit', {
              sessionId: id,
              exitCode,
              ...(signal ? { signal } : {})
            })
          }
        }
      })
      autoStartLog(sessionId, ownerId, profile.name)
      return { sessionId, pid, profileId: profile.id, title: profile.name }
    },
    isTrustedSender
  )

  handle(
    'pty:kill',
    ({ sessionId }, event) => {
      if (sessionLogs.owner(sessionId) === event.sender.id)
        sessionLogs.stop(sessionId, 'tab closed')
      return {
        killed:
          ptyManager.kill(sessionId, event.sender.id) || sshManager.kill(sessionId, event.sender.id)
      }
    },
    isTrustedSender
  )

  onSend(
    'pty:write',
    ({ sessionId, data }, event) => {
      // SSH terminals share the pty:* channels with local shells.
      if (sshManager.has(sessionId)) sshManager.write(sessionId, data, event.sender.id)
      else ptyManager.write(sessionId, data, event.sender.id)
    },
    isTrustedSender
  )

  onSend(
    'pty:resize',
    ({ sessionId, cols, rows }, event) => {
      if (sshManager.has(sessionId)) sshManager.resize(sessionId, cols, rows, event.sender.id)
      else ptyManager.resize(sessionId, cols, rows, event.sender.id)
    },
    isTrustedSender
  )

  handle('clipboard:readText', async () => ({ text: await clipboard.readText() }), isTrustedSender)

  handle(
    'clipboard:writeText',
    async ({ text }) => {
      await clipboard.writeText(text)
      return { written: true }
    },
    isTrustedSender
  )

  handle(
    'shell:openExternal',
    async ({ url }) => {
      if (!isSafeExternalUrl(url)) return { opened: false }
      await shell.openExternal(url)
      return { opened: true }
    },
    isTrustedSender
  )
}
