import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform, type Readable, type Writable } from 'node:stream'
import type { Client, FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2'
import { remoteJoin, type RemoteEntry, type Transfer } from '@shared/remote'

/*
 * SFTP over a terminal session's own connection: no second sign-in. Everything
 * here is plain Node + ssh2 (no Electron), so it is unit tested against an
 * in-process SSH server.
 */

const S_IFMT = 0o170000
const S_IFDIR = 0o040000
const S_IFREG = 0o100000
const S_IFLNK = 0o120000

/** Readable messages for SFTP status codes. */
export function describeSftpError(error: unknown): string {
  const e = error as { code?: number | string; message?: string } | undefined
  switch (e?.code) {
    case 2:
    case 'ENOENT':
      return 'No such file or folder.'
    case 3:
    case 'EACCES':
    case 'EPERM':
      return 'Permission denied.'
    case 4:
      return e.message && e.message !== 'Failure' ? e.message : 'The server refused the operation.'
    case 'ENOSPC':
      return 'Not enough disk space.'
  }
  return e?.message ?? String(error)
}

function promisify<T>(fn: (cb: (err: Error | null | undefined, value: T) => void) => void) {
  return new Promise<T>((resolve, reject) => {
    fn((err, value) => (err ? reject(err) : resolve(value)))
  })
}

function openSftp(client: Client): Promise<SFTPWrapper> {
  return promisify<SFTPWrapper>((cb) => client.sftp(cb))
}

function entryType(mode: number): RemoteEntry['type'] {
  const kind = mode & S_IFMT
  if (kind === S_IFDIR) return 'dir'
  if (kind === S_IFREG) return 'file'
  if (kind === S_IFLNK) return 'link'
  return 'other'
}

export interface TransferSink {
  /** Called with the transfer's state, at most every `PROGRESS_MS` while running. */
  update(transfer: Transfer): void
}

const PROGRESS_MS = 150

interface RunningTransfer {
  transfer: Transfer
  ownerId: number
  cancelled: boolean
  /** Stops the copy in flight and ends the transfer's own SFTP channel. */
  abort(): void
  /** Destroys the streams of the file being copied right now. */
  stopCurrent?: () => void
}

/** File operations and transfers for one SSH session. */
export class SftpSession {
  private channel: Promise<SFTPWrapper> | null = null

  constructor(
    readonly sessionId: string,
    private readonly client: Client
  ) {}

  private sftp(): Promise<SFTPWrapper> {
    if (!this.channel) {
      this.channel = openSftp(this.client).then((sftp) => {
        sftp.on('close', () => (this.channel = null))
        return sftp
      })
      this.channel.catch(() => (this.channel = null))
    }
    return this.channel
  }

  async home(): Promise<string> {
    const sftp = await this.sftp()
    return promisify<string>((cb) => sftp.realpath('.', cb))
  }

  async list(path: string): Promise<{ path: string; entries: RemoteEntry[] }> {
    const sftp = await this.sftp()
    const real = await promisify<string>((cb) => sftp.realpath(path, cb))
    const list = await promisify<FileEntryWithStats[]>((cb) => sftp.readdir(real, cb))
    const entries = await Promise.all(
      list
        .filter((f) => f.filename !== '.' && f.filename !== '..')
        .map(async (f): Promise<RemoteEntry> => {
          const type = entryType(f.attrs.mode)
          const path = remoteJoin(real, f.filename)
          let linkToDir = false
          if (type === 'link') {
            try {
              const target = await promisify<Stats>((cb) => sftp.stat(path, cb))
              linkToDir = entryType(target.mode) === 'dir'
            } catch {
              // Broken link.
            }
          }
          return {
            name: f.filename,
            path,
            type,
            linkToDir,
            size: f.attrs.size,
            mtime: f.attrs.mtime * 1000,
            mode: f.attrs.mode & 0o7777
          }
        })
    )
    entries.sort((a, b) => {
      const ad = a.type === 'dir' || a.linkToDir
      const bd = b.type === 'dir' || b.linkToDir
      if (ad !== bd) return ad ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    })
    return { path: real, entries }
  }

  async mkdir(path: string): Promise<void> {
    const sftp = await this.sftp()
    await promisify<void>((cb) => sftp.mkdir(path, cb as never))
  }

  async rename(from: string, to: string): Promise<void> {
    const sftp = await this.sftp()
    await promisify<void>((cb) => sftp.rename(from, to, cb as never))
  }

  async chmod(path: string, mode: number): Promise<void> {
    const sftp = await this.sftp()
    await promisify<void>((cb) => sftp.chmod(path, mode, cb as never))
  }

  /** Deletes files, links and whole folders. */
  async remove(paths: string[]): Promise<void> {
    const sftp = await this.sftp()
    const removeOne = async (path: string): Promise<void> => {
      const st = await promisify<Stats>((cb) => sftp.lstat(path, cb))
      if (entryType(st.mode) !== 'dir') {
        await promisify<void>((cb) => sftp.unlink(path, cb as never))
        return
      }
      const children = await promisify<FileEntryWithStats[]>((cb) => sftp.readdir(path, cb))
      for (const child of children) {
        if (child.filename === '.' || child.filename === '..') continue
        await removeOne(remoteJoin(path, child.filename))
      }
      await promisify<void>((cb) => sftp.rmdir(path, cb as never))
    }
    for (const path of paths) {
      if (path === '/' || path.trim() === '') throw new Error('Refusing to delete the root folder')
      await removeOne(path)
    }
  }

  // ---- transfers ---------------------------------------------------------------------

  private readonly running = new Map<string, RunningTransfer>()

  cancel(transferId: string, ownerId: number): boolean {
    const t = this.running.get(transferId)
    if (!t || t.ownerId !== ownerId) return false
    t.cancelled = true
    t.abort()
    return true
  }

  cancelAll(): void {
    for (const t of this.running.values()) {
      t.cancelled = true
      t.abort()
    }
  }

  /**
   * Uploads local files or folders into `remoteDir`. Each local path becomes
   * one transfer. Existing remote files are overwritten.
   */
  upload(localPaths: string[], remoteDir: string, ownerId: number, sink: TransferSink): string[] {
    return localPaths.map((local) =>
      this.startTransfer('upload', basename(local), remoteDir, ownerId, sink, async (ctx) => {
        const plan = await planLocal(local, remoteJoin(remoteDir, basename(local)))
        ctx.setTotals(plan.files.length, plan.bytes)
        for (const dir of plan.dirs) await ctx.remoteMkdirIfMissing(dir)
        for (const file of plan.files) {
          await ctx.copy(
            createReadStream(file.local),
            () => ctx.sftp.createWriteStream(file.remote),
            // The transfer's channel may be gone (cancel); use the session's.
            () =>
              this.sftp().then((s) => promisify<void>((cb) => s.unlink(file.remote, cb as never)))
          )
        }
      })
    )
  }

  /**
   * Downloads remote files or folders into `localDir`. A name that already
   * exists there gets a " (1)" suffix instead of being overwritten.
   */
  download(remotePaths: string[], localDir: string, ownerId: number, sink: TransferSink): string[] {
    return remotePaths.map((remote) => {
      const name = remote.replace(/\/+$/, '').split('/').pop() || 'download'
      return this.startTransfer('download', name, localDir, ownerId, sink, async (ctx) => {
        const target = await freeLocalName(localDir, name)
        const plan = await planRemote(ctx.sftp, remote, target)
        ctx.setTotals(plan.files.length, plan.bytes)
        for (const dir of plan.dirs) await mkdir(dir, { recursive: true })
        for (const file of plan.files) {
          await ctx.copy(
            ctx.sftp.createReadStream(file.remote),
            () => createWriteStream(file.local),
            () => rm(file.local, { force: true })
          )
        }
      })
    })
  }

  private startTransfer(
    direction: Transfer['direction'],
    name: string,
    destination: string,
    ownerId: number,
    sink: TransferSink,
    work: (ctx: TransferContext) => Promise<void>
  ): string {
    const transfer: Transfer = {
      id: randomUUID(),
      sessionId: this.sessionId,
      direction,
      name,
      destination,
      files: 0,
      totalBytes: 0,
      doneBytes: 0,
      state: 'running'
    }
    let channel: SFTPWrapper | null = null
    const running: RunningTransfer = {
      transfer,
      ownerId,
      cancelled: false,
      abort: () => {
        running.stopCurrent?.()
        channel?.end()
      }
    }
    this.running.set(transfer.id, running)

    let lastSent = 0
    const report = (force = false) => {
      const now = Date.now()
      if (!force && now - lastSent < PROGRESS_MS) return
      lastSent = now
      sink.update({ ...transfer })
    }
    report(true)

    void (async () => {
      try {
        // A channel of its own: ending it cancels this transfer and nothing else.
        channel = await openSftp(this.client)
        if (running.cancelled) throw new Error('cancelled')
        const sftp = channel
        await work({
          sftp,
          setTotals: (files, bytes) => {
            transfer.files = files
            transfer.totalBytes = bytes
            report(true)
          },
          remoteMkdirIfMissing: async (dir) => {
            try {
              await promisify<void>((cb) => sftp.mkdir(dir, cb as never))
            } catch (error) {
              const st = await promisify<Stats>((cb) => sftp.stat(dir, cb)).catch(() => null)
              if (!st || entryType(st.mode) !== 'dir') throw error
            }
          },
          copy: async (source, makeTarget, cleanup) => {
            if (running.cancelled) throw new Error('cancelled')
            const counter = new Transform({
              transform(chunk: Buffer, _enc, done) {
                transfer.doneBytes += chunk.length
                report()
                done(null, chunk)
              }
            })
            const target = makeTarget()
            running.stopCurrent = () => {
              const stop = new Error('cancelled')
              ;(source as Readable).destroy(stop)
              ;(target as Writable).destroy(stop)
            }
            try {
              await pipeline(source, counter, target)
            } catch (error) {
              // Don't leave a half-written file behind.
              await cleanup().catch(() => {})
              throw error
            } finally {
              running.stopCurrent = undefined
            }
          }
        })
        transfer.state = 'done'
      } catch (error) {
        if (running.cancelled) transfer.state = 'cancelled'
        else {
          transfer.state = 'failed'
          transfer.error = describeSftpError(error)
        }
      } finally {
        this.running.delete(transfer.id)
        channel?.end()
        report(true)
      }
    })()
    return transfer.id
  }

  end(): void {
    this.cancelAll()
    void this.channel?.then((s) => s.end()).catch(() => {})
    this.channel = null
  }
}

interface TransferContext {
  sftp: SFTPWrapper
  setTotals(files: number, bytes: number): void
  remoteMkdirIfMissing(dir: string): Promise<void>
  copy(
    source: NodeJS.ReadableStream,
    makeTarget: () => NodeJS.WritableStream,
    cleanup: () => Promise<unknown>
  ): Promise<void>
}

interface Plan {
  dirs: string[]
  files: { local: string; remote: string; size: number }[]
  bytes: number
}

/** Walks a local file or folder; folders are listed before their contents. */
async function planLocal(local: string, remote: string): Promise<Plan> {
  const plan: Plan = { dirs: [], files: [], bytes: 0 }
  const walk = async (l: string, r: string) => {
    const st = await stat(l)
    if (st.isDirectory()) {
      plan.dirs.push(r)
      for (const entry of await readdir(l)) await walk(join(l, entry), remoteJoin(r, entry))
    } else if (st.isFile()) {
      plan.files.push({ local: l, remote: r, size: st.size })
      plan.bytes += st.size
    }
  }
  await walk(local, remote)
  return plan
}

async function planRemote(sftp: SFTPWrapper, remote: string, local: string): Promise<Plan> {
  const plan: Plan = { dirs: [], files: [], bytes: 0 }
  const walk = async (r: string, l: string) => {
    const st = await promisify<Stats>((cb) => sftp.stat(r, cb))
    if (entryType(st.mode) === 'dir') {
      plan.dirs.push(l)
      const children = await promisify<FileEntryWithStats[]>((cb) => sftp.readdir(r, cb))
      for (const child of children) {
        if (child.filename === '.' || child.filename === '..') continue
        // Names come from the server: never let one climb out of the target folder.
        if (/[\\/]/.test(child.filename) || child.filename === '') continue
        await walk(remoteJoin(r, child.filename), join(l, child.filename))
      }
    } else if (entryType(st.mode) === 'file') {
      plan.files.push({ local: l, remote: r, size: st.size })
      plan.bytes += st.size
    }
  }
  await walk(remote, local)
  return plan
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false
  )
}

/** `name`, or `name (1).ext`, `name (2).ext`... whichever is free in `dir`. */
export async function freeLocalName(dir: string, name: string): Promise<string> {
  const safe = name.replace(/[<>:"/\\|?*]/g, '_').replace(/^\.+$/, '_') || 'download'
  let candidate = join(dir, safe)
  const dot = safe.lastIndexOf('.')
  const stem = dot > 0 ? safe.slice(0, dot) : safe
  const ext = dot > 0 ? safe.slice(dot) : ''
  for (let i = 1; (await exists(candidate)) && i < 1000; i++) {
    candidate = join(dir, `${stem} (${i})${ext}`)
  }
  return candidate
}
