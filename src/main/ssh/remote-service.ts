import { stat } from 'node:fs/promises'
import { BrowserWindow, app, dialog, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { remoteJoin, remoteParent, type ForwardSpec, type Transfer } from '@shared/remote'
import { UserFacingError } from '../errors'
import { emit, handle } from '../ipc'
import { libraryRepository } from '../library/service'
import { vault } from '../vault/service'
import { isTrustedSender } from '../security'
import { sshManager } from './service'
import { describeSftpError, SftpSession } from './sftp'
import { TunnelManager } from './tunnels'

/*
 * SFTP and port forwarding ride on the connection of an open SSH tab, so they
 * need no second sign-in and end when the tab's connection ends.
 */

const sftpSessions = new Map<string, SftpSession>()
/** Finished transfers stay listed (until the app restarts) so the panel can show them. */
const transfers = new Map<string, Transfer & { ownerId: number }>()
const MAX_KEPT_TRANSFERS = 200

function ownerContents(ownerId: number): WebContents | undefined {
  return BrowserWindow.getAllWindows()
    .map((w) => w.webContents)
    .find((c) => c.id === ownerId && !c.isDestroyed())
}

const tunnels = new TunnelManager({
  update: (status) => {
    const session = sshManager.get(status.sessionId)
    const contents = session ? ownerContents(session.sink.ownerId) : undefined
    if (contents) emit(contents, 'tunnel:status', status)
  }
})

/** The live connection behind an SSH tab of the calling window. */
function connection(event: IpcMainInvokeEvent, sessionId: string) {
  const found = sshManager.connection(sessionId, event.sender.id)
  if (!found) throw new UserFacingError('This tab is not connected to a server.')
  return found
}

function sftpFor(event: IpcMainInvokeEvent, sessionId: string): SftpSession {
  const { client } = connection(event, sessionId)
  let sftp = sftpSessions.get(sessionId)
  if (!sftp) {
    sftp = new SftpSession(sessionId, client)
    sftpSessions.set(sessionId, sftp)
  }
  return sftp
}

/** Runs an SFTP call and turns its errors into messages the panel can show. */
async function sftpCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof UserFacingError) throw error
    throw new UserFacingError(describeSftpError(error))
  }
}

function transferSink(contents: WebContents) {
  return {
    update: (t: Transfer) => {
      transfers.set(t.id, { ...t, ownerId: contents.id })
      if (transfers.size > MAX_KEPT_TRANSFERS) {
        for (const [id, old] of transfers) {
          if (old.state !== 'running') {
            transfers.delete(id)
            break
          }
        }
      }
      if (!contents.isDestroyed()) emit(contents, 'sftp:transfer', t)
    }
  }
}

let lastDownloadFolder: string | null = null

/** The Downloads folder, if the system can name one (it can't for every profile). */
function downloadsFolder(): string | undefined {
  try {
    return app.getPath('downloads')
  } catch {
    return undefined
  }
}

export function registerRemoteHandlers(): void {
  // Session lifecycle: tell the tab it can use SFTP and tunnels; start auto-start forwards.
  sshManager.onSessionReady((session) => {
    const contents = ownerContents(session.sink.ownerId)
    if (contents) {
      emit(contents, 'ssh:ready', { sessionId: session.id, serverId: session.serverId })
    }
    if (!session.serverId || !session.connection || vault().isLocked) return
    for (const forward of libraryRepository().listForwards(session.serverId)) {
      if (!forward.autoStart) continue
      void tunnels.start({
        sessionId: session.id,
        ownerId: session.sink.ownerId,
        client: session.connection,
        spec: forward.spec,
        forwardId: forward.id,
        name: forward.name
      })
    }
  })
  sshManager.onSessionClosed((session) => {
    sftpSessions.get(session.id)?.end()
    sftpSessions.delete(session.id)
    void tunnels.closeSession(session.id)
  })
  app.on('will-quit', () => void tunnels.closeAll())

  // ---- SFTP ----

  handle(
    'sftp:list',
    ({ sessionId, path }, event) =>
      sftpCall(async () => {
        const sftp = sftpFor(event, sessionId)
        return sftp.list(path ?? (await sftp.home()))
      }),
    isTrustedSender
  )
  handle(
    'sftp:mkdir',
    ({ sessionId, dir, name }, event) =>
      sftpCall(async () => {
        const path = remoteJoin(dir, name)
        await sftpFor(event, sessionId).mkdir(path)
        return { path }
      }),
    isTrustedSender
  )
  handle(
    'sftp:rename',
    ({ sessionId, path, newName }, event) =>
      sftpCall(async () => {
        const to = remoteJoin(remoteParent(path), newName)
        await sftpFor(event, sessionId).rename(path, to)
        return { path: to }
      }),
    isTrustedSender
  )
  handle(
    'sftp:delete',
    ({ sessionId, paths }, event) =>
      sftpCall(async () => {
        await sftpFor(event, sessionId).remove(paths)
        return { deleted: paths.length }
      }),
    isTrustedSender
  )
  handle(
    'sftp:chmod',
    ({ sessionId, path, mode }, event) =>
      sftpCall(async () => {
        await sftpFor(event, sessionId).chmod(path, mode)
        return { updated: true }
      }),
    isTrustedSender
  )
  handle(
    'sftp:upload',
    async ({ sessionId, remoteDir, pick, localPaths }, event) => {
      const sftp = sftpFor(event, sessionId)
      let paths = localPaths
      if (!paths) {
        const folder = pick === 'folder'
        const options = {
          title: folder ? 'Upload a folder' : 'Upload files',
          properties: folder
            ? (['openDirectory'] as const)
            : (['openFile', 'multiSelections'] as const)
        }
        const win = BrowserWindow.fromWebContents(event.sender)
        const choice = win
          ? await dialog.showOpenDialog(win, { ...options, properties: [...options.properties] })
          : await dialog.showOpenDialog({ ...options, properties: [...options.properties] })
        if (choice.canceled) return { transferIds: [] }
        paths = choice.filePaths
      } else {
        // Dropped paths: only existing files and folders.
        const checked: string[] = []
        for (const p of paths) {
          const st = await stat(p).catch(() => null)
          if (st && (st.isFile() || st.isDirectory())) checked.push(p)
        }
        paths = checked
      }
      return {
        transferIds: sftp.upload(paths, remoteDir, event.sender.id, transferSink(event.sender))
      }
    },
    isTrustedSender
  )
  handle(
    'sftp:download',
    async ({ sessionId, paths }, event) => {
      const sftp = sftpFor(event, sessionId)
      const options = {
        title: 'Download to folder',
        defaultPath: lastDownloadFolder ?? downloadsFolder(),
        properties: ['openDirectory' as const, 'createDirectory' as const]
      }
      const win = BrowserWindow.fromWebContents(event.sender)
      const choice = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      const folder = choice.canceled ? null : (choice.filePaths[0] ?? null)
      if (!folder) return { transferIds: [], folder: null }
      lastDownloadFolder = folder
      return {
        transferIds: sftp.download(paths, folder, event.sender.id, transferSink(event.sender)),
        folder
      }
    },
    isTrustedSender
  )
  handle(
    'sftp:cancel',
    ({ sessionId, transferId }, event) => ({
      cancelled: sftpSessions.get(sessionId)?.cancel(transferId, event.sender.id) ?? false
    }),
    isTrustedSender
  )
  handle(
    'sftp:transfers',
    (_request, event) =>
      [...transfers.values()]
        .filter((t) => t.ownerId === event.sender.id)
        .map((t): Transfer => {
          const copy: Partial<typeof t> = { ...t }
          delete copy.ownerId
          return copy as Transfer
        }),
    isTrustedSender
  )

  // ---- port forwarding ----

  handle(
    'tunnel:listSaved',
    ({ serverId }) => libraryRepository().listForwards(serverId),
    isTrustedSender
  )
  handle('tunnel:save', (input) => libraryRepository().saveForward(input), isTrustedSender)
  handle(
    'tunnel:delete',
    ({ id }) => ({ deleted: libraryRepository().deleteForward(id) }),
    isTrustedSender
  )
  handle(
    'tunnel:list',
    ({ sessionId }, event) => {
      const session = sshManager.get(sessionId)
      if (!session || session.sink.ownerId !== event.sender.id) return []
      return tunnels.list(sessionId)
    },
    isTrustedSender
  )
  handle(
    'tunnel:start',
    async (request, event) => {
      const { session, client } = connection(event, request.sessionId)
      if ('forwardId' in request) {
        const forward = libraryRepository().getForward(request.forwardId)
        if (!forward || forward.serverId !== session.serverId) {
          throw new UserFacingError('This forward belongs to another server.')
        }
        return tunnels.start({
          sessionId: session.id,
          ownerId: event.sender.id,
          client,
          spec: forward.spec,
          forwardId: forward.id,
          name: forward.name
        })
      }
      return tunnels.start({
        sessionId: session.id,
        ownerId: event.sender.id,
        client,
        // Already validated by the contract; the defaults are filled in.
        spec: request.spec as ForwardSpec,
        forwardId: null,
        name: request.name ?? ''
      })
    },
    isTrustedSender
  )
  handle(
    'tunnel:stop',
    async ({ sessionId, key }, event) => ({
      stopped: await tunnels.stop(sessionId, key, event.sender.id)
    }),
    isTrustedSender
  )
}
