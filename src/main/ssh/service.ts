import { existsSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow, dialog, safeStorage } from 'electron'
import {
  DEFAULT_SSH_PORT,
  MAX_JUMP_HOPS,
  serverAddress,
  type ServerSettings,
  type SshConfigHost,
  type SshTarget
} from '@shared/ssh'
import { UserFacingError } from '../errors'
import { emit, handle } from '../ipc'
import { changed, libraryDb, libraryRepository } from '../library/service'
import type { SealedSecret } from '../library/repository'
import { isTrustedSender } from '../security'
import { parseSshConfig, type ConfigHost } from './config'
import { KnownHosts, matchesOpenSshKnownHosts, readOpenSshKnownHosts } from './known-hosts'
import { SshManager } from './manager'
import { checkKey } from './keys'
import { ssh2 } from './ssh2'
import type { Hop } from './session'

const { Client } = ssh2

const WINDOWS_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent'
const DEFAULT_KEYS = ['id_ed25519', 'id_ecdsa', 'id_rsa']

const SECRET_SCHEME = 'safeStorage'

/**
 * Saved passwords are encrypted with the OS keyring through Electron's
 * safeStorage. On Linux without a keyring, Electron falls back to a fixed
 * key ("basic_text"), which is no protection, so saving is refused there.
 */
async function canSaveSecrets(): Promise<boolean> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return false
  return !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
}

async function seal(text: string): Promise<SealedSecret | null> {
  if (!(await canSaveSecrets())) return null
  return { scheme: SECRET_SCHEME, data: await safeStorage.encryptStringAsync(text) }
}

async function unseal(sealed: SealedSecret | null): Promise<string | null> {
  if (!sealed || sealed.scheme !== SECRET_SCHEME) return null
  try {
    return (await safeStorage.decryptStringAsync(sealed.data)).result
  } catch {
    return null // e.g. the keyring changed; the user is asked instead.
  }
}

function expandPath(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir(), path.slice(2))
  return path
}

function agents(): string[] {
  const socket = process.env['SSH_AUTH_SOCK']
  if (socket) return [socket]
  if (process.platform !== 'win32') return []
  const list: string[] = []
  if (existsSync(WINDOWS_AGENT_PIPE)) list.push(WINDOWS_AGENT_PIPE)
  list.push('pageant')
  return list
}

let knownHosts: KnownHosts | null = null
function hostKeys(): KnownHosts {
  knownHosts ??= new KnownHosts(libraryDb())
  return knownHosts
}

export const sshManager = new SshManager({
  createClient: () => new Client(),
  readFile: (path) => readFile(path),
  expandPath,
  defaultKeyPaths: async () => {
    const found: string[] = []
    for (const name of DEFAULT_KEYS) {
      const path = join(homedir(), '.ssh', name)
      try {
        await access(path)
        found.push(path)
      } catch {
        // Not there.
      }
    }
    return found
  },
  agents,
  checkKey,
  hostKeys: {
    check: (host, port, key) => hostKeys().check(host, port, key),
    trust: (host, port, key) => hostKeys().trust(host, port, key),
    forget: (host, port) => void hostKeys().forget(host, port),
    knownToOpenSsh: async (host, port, key) =>
      matchesOpenSshKnownHosts(await readOpenSshKnownHosts(), host, port, key)
  }
})

/** Turns a target into the list of servers to connect through (jump hosts first). */
async function resolveHops(target: SshTarget): Promise<{ hops: Hop[]; title: string }> {
  if ('quick' in target) {
    const { host, port = DEFAULT_SSH_PORT, username } = target.quick
    const label = username ? serverAddress({ host, port, username }) : host
    return {
      title: label,
      hops: [
        {
          label,
          host,
          port,
          username: username ?? null,
          authMethod: 'auto',
          keyPath: null,
          secret: null,
          defaultDir: '',
          startupCommand: ''
        }
      ]
    }
  }

  const repo = libraryRepository()
  const hops: Hop[] = []
  let id: string | null = target.serverId
  while (id) {
    if (hops.length > MAX_JUMP_HOPS) throw new UserFacingError('Jump host chain is too long')
    const server = repo.getServer(id)
    if (!server) {
      throw new UserFacingError(hops.length ? 'A jump host no longer exists' : 'Server not found')
    }
    const s: ServerSettings = server.settings
    hops.unshift({
      label: server.title,
      host: s.host,
      port: s.port,
      username: s.username,
      authMethod: s.authMethod,
      keyPath: s.keyPath,
      secret: await unseal(repo.serverSecret(server.id)),
      defaultDir: s.defaultDir,
      startupCommand: s.startupCommand
    })
    id = s.jumpServerId
  }
  repo.markUsed(target.serverId)
  return { hops, title: hops.at(-1)?.label ?? 'SSH' }
}

function configPath(): string {
  return join(homedir(), '.ssh', 'config')
}

async function readConfig(): Promise<{ path: string; found: boolean; hosts: ConfigHost[] }> {
  const path = configPath()
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return { path, found: false, hosts: [] }
  }
  return { path, found: true, hosts: parseSshConfig(text, userInfo().username) }
}

const addressKey = (h: { host: string; port: number; username: string }) =>
  serverAddress(h).toLowerCase()

export function registerSshHandlers(): void {
  handle(
    'ssh:connect',
    async ({ sessionId, target, cols, rows, run }, event) => {
      const { hops, title } = await resolveHops(target)
      const contents = event.sender
      sshManager.create({
        sessionId,
        hops,
        ...('serverId' in target ? { serverId: target.serverId } : {}),
        cols,
        rows,
        ...(run ? { run } : {}),
        sink: {
          ownerId: contents.id,
          isDestroyed: () => contents.isDestroyed(),
          data: (id, data) => emit(contents, 'pty:data', { sessionId: id, data }),
          exit: (id, exitCode) => emit(contents, 'pty:exit', { sessionId: id, exitCode })
        }
      })
      return { sessionId, title }
    },
    isTrustedSender
  )

  handle(
    'ssh:capabilities',
    async () => ({ canSaveSecrets: await canSaveSecrets(), platform: process.platform }),
    isTrustedSender
  )

  handle('ssh:getServer', ({ id }) => libraryRepository().getServer(id), isTrustedSender)

  handle(
    'ssh:saveServer',
    async (input) => {
      const sealed = input.secret?.action === 'set' ? await seal(input.secret.value) : null
      const server = libraryRepository().saveServer(input, sealed)
      changed()
      return server
    },
    isTrustedSender
  )

  handle(
    'ssh:pickKeyFile',
    async (_request, event) => {
      const options = {
        title: 'Choose a private key file',
        defaultPath: join(homedir(), '.ssh'),
        properties: ['openFile' as const, 'showHiddenFiles' as const]
      }
      const win = BrowserWindow.fromWebContents(event.sender)
      const choice = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      return { path: choice.canceled ? null : (choice.filePaths[0] ?? null) }
    },
    isTrustedSender
  )

  handle(
    'ssh:forgetHostKeys',
    ({ serverId }) => {
      const server = libraryRepository().getServer(serverId)
      if (!server) throw new UserFacingError('Server not found')
      return { removed: hostKeys().forget(server.settings.host, server.settings.port) }
    },
    isTrustedSender
  )

  handle(
    'ssh:readConfig',
    async () => {
      const { path, found, hosts } = await readConfig()
      const saved = libraryRepository().serverAddresses()
      const aliases = new Set(hosts.map((h) => h.alias.toLowerCase()))
      return {
        path,
        found,
        hosts: hosts.map((h): SshConfigHost => ({
          alias: h.alias,
          host: h.host,
          port: h.port,
          username: h.username,
          keyPath: h.keyPath,
          jumpAlias: h.jump && aliases.has(h.jump.toLowerCase()) ? h.jump : null,
          exists: saved.has(addressKey(h))
        }))
      }
    },
    isTrustedSender
  )

  handle(
    'ssh:importConfig',
    async ({ aliases, newFolderName }) => {
      const { hosts } = await readConfig()
      const repo = libraryRepository()
      const wanted = new Set(aliases.map((a) => a.toLowerCase()))
      const selected = hosts.filter((h) => wanted.has(h.alias.toLowerCase()))
      const result = repo.importServers(
        selected.map((h) => ({
          alias: h.alias,
          settings: {
            host: h.host,
            port: h.port,
            username: h.username,
            authMethod: h.keyPath ? 'key' : 'auto',
            keyPath: h.keyPath,
            jumpServerId: null,
            defaultDir: '',
            startupCommand: ''
          },
          jumpAlias: h.jump
        })),
        hosts.map((h) => ({ alias: h.alias, host: h.host, port: h.port, username: h.username })),
        newFolderName ? { newFolderName } : { folderId: null }
      )
      changed()
      return result
    },
    isTrustedSender
  )
}
