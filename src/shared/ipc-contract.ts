import { z } from 'zod'
import type { IpcChannelName, IpcEventChannelName, IpcSendChannelName } from './ipc-channels'
import {
  folderInputSchema,
  folderSchema,
  idSchema,
  itemInputSchema,
  itemSchema,
  itemSummarySchema,
  labelInputSchema,
  labelSchema,
  searchRequestSchema,
  snapshotSchema,
  tagInputSchema,
  tagSchema
} from './library'
import {
  fileNameSchema,
  forwardInputSchema,
  forwardSpecSchema,
  remoteEntrySchema,
  remotePathSchema,
  savedForwardSchema,
  transferSchema,
  tunnelStatusSchema
} from './remote'
import { passwordSchema, securitySettingsSchema, securityStatusSchema } from './security'
import { updateStatusSchema } from './updates'
import {
  aiChatEventSchema,
  aiConnectionInputSchema,
  aiInspectSchema,
  aiStatusSchema,
  APPROVAL_MODES,
  toolRequestSchema
} from './ai'
import { logSettingsSchema, logStateSchema } from './logging'
import { EXPORT_FORMATS, IMPORT_MODES, importSummarySchema } from './exchange'
import {
  serverInputSchema,
  serverSchema,
  sshConfigHostSchema,
  sshRunSchema,
  sshTargetSchema
} from './ssh'

/**
 * Single source of truth for everything that crosses the process boundary.
 *
 * - `ipcContract`: request/response channels. Main validates both sides.
 * - `ipcSendContract`: fire-and-forget messages from the renderer. Main validates them.
 * - `ipcEventContract`: events main pushes to the renderer.
 *
 * The preload only forwards channels listed in `ipc-channels.ts`. Adding a
 * feature means adding a channel here first; nothing else can cross.
 */

const sessionId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
const dimension = z.number().int().min(1).max(1000)

export const shellProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  command: z.string(),
  args: z.array(z.string()),
  isDefault: z.boolean()
})
export type ShellProfile = z.infer<typeof shellProfileSchema>

export const ipcContract = {
  'app:getInfo': {
    request: z.undefined(),
    response: z.object({
      name: z.string(),
      version: z.string(),
      platform: z.enum(['win32', 'linux', 'darwin']),
      arch: z.string(),
      testMode: z.boolean(),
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
  },
  'shell:listProfiles': {
    request: z.undefined(),
    response: z.array(shellProfileSchema)
  },
  'pty:create': {
    request: z.object({
      sessionId,
      profileId: z.string().max(64).optional(),
      cols: dimension,
      rows: dimension,
      cwd: z.string().max(4_096).optional()
    }),
    response: z.object({
      sessionId,
      pid: z.number().int(),
      profileId: z.string(),
      title: z.string()
    })
  },
  'pty:kill': {
    request: z.object({ sessionId }),
    response: z.object({ killed: z.boolean() })
  },
  'clipboard:readText': {
    request: z.undefined(),
    response: z.object({ text: z.string() })
  },
  'clipboard:writeText': {
    request: z.object({ text: z.string().max(10_000_000) }),
    response: z.object({ written: z.boolean() })
  },
  'shell:openExternal': {
    request: z.object({ url: z.url({ protocol: /^https?$/ }).max(8_192) }),
    response: z.object({ opened: z.boolean() })
  },
  'library:snapshot': { request: z.undefined(), response: snapshotSchema },
  'library:search': { request: searchRequestSchema, response: z.array(itemSummarySchema) },
  'library:getItem': { request: z.object({ id: idSchema }), response: itemSchema.nullable() },
  'library:saveItem': { request: itemInputSchema, response: itemSchema },
  'library:deleteItem': {
    request: z.object({ id: idSchema }),
    response: z.object({ deleted: z.boolean() })
  },
  'library:moveItem': {
    request: z.object({ id: idSchema, folderId: idSchema.nullable() }),
    response: z.object({ moved: z.boolean() })
  },
  'library:setFavorite': {
    request: z.object({ id: idSchema, value: z.boolean() }),
    response: z.object({ updated: z.boolean() })
  },
  'library:markUsed': {
    request: z.object({ id: idSchema }),
    response: z.object({ updated: z.boolean() })
  },
  'library:saveFolder': { request: folderInputSchema, response: folderSchema },
  'library:deleteFolder': {
    request: z.object({ id: idSchema }),
    response: z.object({ deleted: z.boolean() })
  },
  'library:saveLabel': { request: labelInputSchema, response: labelSchema },
  'library:deleteLabel': {
    request: z.object({ id: idSchema }),
    response: z.object({ deleted: z.boolean() })
  },
  'library:saveTag': { request: tagInputSchema, response: tagSchema },
  'library:deleteTag': {
    request: z.object({ id: idSchema }),
    response: z.object({ deleted: z.boolean() })
  },
  /** Shows a save dialog and writes the export. `saved: false` when cancelled. */
  'library:export': {
    request: z.object({ folderId: idSchema.nullable(), format: z.enum(EXPORT_FORMATS) }),
    response: z.object({
      saved: z.boolean(),
      fileName: z.string().optional(),
      items: z.number().int()
    })
  },
  /** Shows an open dialog, reads and checks the file, and previews both import modes. */
  'library:importOpen': {
    request: z.undefined(),
    response: z
      .object({
        token: z.string(),
        fileName: z.string(),
        exportedAt: z.string(),
        folders: z.number().int(),
        items: z.number().int(),
        merge: importSummarySchema,
        folder: importSummarySchema
      })
      .nullable()
  },
  'library:importApply': {
    request: z.object({
      token: z.string().max(64),
      mode: z.enum(IMPORT_MODES),
      folderName: z.string().trim().max(64).optional()
    }),
    response: importSummarySchema
  },
  'library:readHistory': {
    request: z.undefined(),
    response: z.object({
      sources: z.array(z.object({ shell: z.string(), count: z.number().int() })),
      entries: z.array(
        z.object({ command: z.string(), shell: z.string(), count: z.number().int() })
      )
    })
  },
  'library:importCommands': {
    request: z.object({
      commands: z.array(z.string().max(4_000)).min(1).max(5_000),
      folderId: idSchema.nullable().optional(),
      newFolderName: z.string().trim().min(1).max(64).optional()
    }),
    response: z.object({
      added: z.number().int(),
      skipped: z.number().int(),
      folderId: idSchema.nullable()
    })
  },
  /**
   * Opens an SSH terminal. Returns at once; the connection (and any questions:
   * host key, password, 2FA) then plays out in the terminal over `pty:data`,
   * and input, resize and kill use the `pty:*` channels like a local shell.
   */
  'ssh:connect': {
    request: z.object({
      sessionId,
      target: sshTargetSchema,
      cols: dimension,
      rows: dimension,
      run: sshRunSchema.optional()
    }),
    response: z.object({ sessionId, title: z.string() })
  },
  'ssh:capabilities': {
    request: z.undefined(),
    response: z.object({
      /** Passwords can be saved (an OS keyring is available). */
      canSaveSecrets: z.boolean(),
      platform: z.string()
    })
  },
  'ssh:getServer': { request: z.object({ id: idSchema }), response: serverSchema.nullable() },
  'ssh:saveServer': { request: serverInputSchema, response: serverSchema },
  /** Shows a file dialog in ~/.ssh. Returns the chosen path only; the key is never read here. */
  'ssh:pickKeyFile': {
    request: z.undefined(),
    response: z.object({ path: z.string().nullable() })
  },
  'ssh:forgetHostKeys': {
    request: z.object({ serverId: idSchema }),
    response: z.object({ removed: z.number().int() })
  },
  'ssh:readConfig': {
    request: z.undefined(),
    response: z.object({
      path: z.string(),
      found: z.boolean(),
      hosts: z.array(sshConfigHostSchema)
    })
  },
  'ssh:importConfig': {
    request: z.object({
      aliases: z.array(z.string().max(255)).min(1).max(2_000),
      newFolderName: z.string().trim().min(1).max(64).optional()
    }),
    response: z.object({
      added: z.number().int(),
      skipped: z.number().int(),
      folderId: idSchema.nullable()
    })
  },
  // ---- SFTP (over an SSH tab's connection) ----
  'sftp:list': {
    /** No path: the home folder. */
    request: z.object({ sessionId, path: remotePathSchema.optional() }),
    response: z.object({ path: z.string(), entries: z.array(remoteEntrySchema) })
  },
  'sftp:mkdir': {
    request: z.object({ sessionId, dir: remotePathSchema, name: fileNameSchema }),
    response: z.object({ path: z.string() })
  },
  'sftp:rename': {
    request: z.object({ sessionId, path: remotePathSchema, newName: fileNameSchema }),
    response: z.object({ path: z.string() })
  },
  'sftp:delete': {
    request: z.object({ sessionId, paths: z.array(remotePathSchema).min(1).max(1_000) }),
    response: z.object({ deleted: z.number().int() })
  },
  'sftp:chmod': {
    request: z.object({
      sessionId,
      path: remotePathSchema,
      mode: z.number().int().min(0).max(0o7777)
    }),
    response: z.object({ updated: z.boolean() })
  },
  'sftp:upload': {
    /**
     * Without localPaths, main asks with an open dialog (files or a folder).
     * With them (files dropped on the panel), they are uploaded as given.
     */
    request: z.object({
      sessionId,
      remoteDir: remotePathSchema,
      pick: z.enum(['files', 'folder']).optional(),
      localPaths: z.array(z.string().min(1).max(4_096)).max(1_000).optional()
    }),
    response: z.object({ transferIds: z.array(z.string()) })
  },
  'sftp:download': {
    /** Main asks where to save with a folder dialog. */
    request: z.object({ sessionId, paths: z.array(remotePathSchema).min(1).max(1_000) }),
    response: z.object({ transferIds: z.array(z.string()), folder: z.string().nullable() })
  },
  'sftp:cancel': {
    request: z.object({ sessionId, transferId: z.string().max(64) }),
    response: z.object({ cancelled: z.boolean() })
  },
  'sftp:transfers': {
    request: z.undefined(),
    response: z.array(transferSchema)
  },
  // ---- port forwarding ----
  'tunnel:listSaved': {
    request: z.object({ serverId: idSchema }),
    response: z.array(savedForwardSchema)
  },
  'tunnel:save': { request: forwardInputSchema, response: savedForwardSchema },
  'tunnel:delete': {
    request: z.object({ id: idSchema }),
    response: z.object({ deleted: z.boolean() })
  },
  'tunnel:list': {
    request: z.object({ sessionId }),
    response: z.array(tunnelStatusSchema)
  },
  'tunnel:start': {
    /** A saved forward by id, or a one-off spec for this session only. */
    request: z.union([
      z.object({ sessionId, forwardId: idSchema }),
      z.object({ sessionId, spec: forwardSpecSchema, name: z.string().max(100).default('') })
    ]),
    response: tunnelStatusSchema
  },
  'tunnel:stop': {
    request: z.object({ sessionId, key: z.string().max(64) }),
    response: z.object({ stopped: z.boolean() })
  },
  'security:status': { request: z.undefined(), response: securityStatusSchema },
  'security:unlock': {
    request: z.object({ password: passwordSchema, remember: z.boolean() }),
    response: securityStatusSchema
  },
  'security:lock': { request: z.undefined(), response: securityStatusSchema },
  'security:enable': {
    request: z.object({ password: passwordSchema, remember: z.boolean() }),
    response: securityStatusSchema
  },
  'security:change': {
    request: z.object({ current: passwordSchema, next: passwordSchema }),
    response: securityStatusSchema
  },
  'security:disable': {
    request: z.object({ current: passwordSchema }),
    response: z.object({ status: securityStatusSchema, droppedSecrets: z.number().int() })
  },
  'security:setRemember': {
    request: z.object({ remember: z.boolean() }),
    response: securityStatusSchema
  },
  'security:updateSettings': { request: securitySettingsSchema, response: securityStatusSchema },
  'update:status': { request: z.undefined(), response: updateStatusSchema },
  /** Checks GitHub Releases now; a found update downloads in the background. */
  'update:check': { request: z.undefined(), response: updateStatusSchema },
  /** Quits and installs a downloaded update. */
  'update:install': { request: z.undefined(), response: z.object({ installing: z.boolean() }) },
  // ---- AI assistant ----
  'ai:status': { request: z.undefined(), response: aiStatusSchema },
  /** Looks for installed AI CLIs again. */
  'ai:detect': { request: z.undefined(), response: aiStatusSchema },
  'ai:saveConnection': { request: aiConnectionInputSchema, response: aiStatusSchema },
  /** Checks a connection: installed, version, signed in, and its models and thinking levels. */
  'ai:inspect': {
    request: z.object({ connectionId: idSchema, refresh: z.boolean().default(false) }),
    response: aiInspectSchema
  },
  'ai:deleteConnection': { request: z.object({ id: idSchema }), response: aiStatusSchema },
  'ai:updateSettings': {
    request: z.object({
      defaultConnectionId: idSchema.nullable().optional(),
      approval: z.enum(APPROVAL_MODES).optional(),
      externalMcp: z.boolean().optional()
    }),
    response: aiStatusSchema
  },
  /** Sends a message; the answer streams back as `ai:event`. */
  'ai:send': {
    request: z.object({
      chatId: sessionId,
      connectionId: idSchema,
      text: z.string().trim().min(1).max(100_000),
      /** The agent's conversation id from an earlier `session` event, to continue it. */
      resume: z.string().max(200).nullable(),
      /** Model and thinking level for this message only (saved prompts); empty for the connection's. */
      model: z.string().trim().max(200).optional(),
      effort: z.string().trim().max(40).optional()
    }),
    response: z.object({ started: z.boolean() })
  },
  'ai:stop': {
    request: z.object({ chatId: sessionId }),
    response: z.object({ stopped: z.boolean() })
  },
  /** Forgets a chat (New chat): stops it and closes any agent process kept for it. */
  'ai:endChat': {
    request: z.object({ chatId: sessionId }),
    response: z.object({ ended: z.boolean() })
  },
  /** The renderer's answer to an `ai:toolRequest`. */
  'ai:toolResult': {
    request: z.object({
      requestId: z.string().max(64),
      text: z.string().max(2_000_000),
      isError: z.boolean()
    }),
    response: z.object({ accepted: z.boolean() })
  },
  /** Session logging: settings plus the logs running in the asking window. */
  'log:state': { request: z.undefined(), response: logStateSchema },
  'log:updateSettings': { request: logSettingsSchema.partial(), response: logStateSchema },
  'log:chooseDirectory': {
    request: z.undefined(),
    response: z.object({ directory: z.string().nullable() })
  },
  'log:start': {
    request: z.object({ sessionId, title: z.string().max(200) }),
    response: z.object({ path: z.string() })
  },
  'log:stop': {
    request: z.object({ sessionId }),
    response: z.object({ path: z.string().nullable() })
  },
  /** Shows a running log in the file manager, or opens the logs folder. */
  'log:reveal': {
    request: z.object({ sessionId: sessionId.optional() }),
    response: z.object({ opened: z.boolean() })
  }
} as const satisfies Record<IpcChannelName, { request: z.ZodType; response: z.ZodType }>

export const ipcSendContract = {
  // 1 MB cap per write keeps a runaway paste from flooding the PTY in one message.
  'pty:write': z.object({ sessionId, data: z.string().max(1_000_000) }),
  'pty:resize': z.object({ sessionId, cols: dimension, rows: dimension })
} as const satisfies Record<IpcSendChannelName, z.ZodType>

export const ipcEventContract = {
  'pty:data': z.object({ sessionId, data: z.string() }),
  'pty:exit': z.object({
    sessionId,
    exitCode: z.number().int(),
    signal: z.number().int().optional()
  }),
  'library:changed': z.object({ at: z.number().int() }),
  /** An SSH tab is connected; SFTP and tunnels can use it. */
  'ssh:ready': z.object({ sessionId, serverId: idSchema.nullable() }),
  'sftp:transfer': transferSchema,
  'tunnel:status': tunnelStatusSchema,
  'security:changed': securityStatusSchema,
  'update:changed': updateStatusSchema,
  'ai:event': z.object({ chatId: sessionId, event: aiChatEventSchema }),
  /** A model wants to use a terminal tool; the renderer runs it (after approval) and answers. */
  'ai:toolRequest': toolRequestSchema,
  'ai:changed': aiStatusSchema,
  /** A terminal's log started (path) or stopped (null). */
  'log:changed': z.object({ sessionId, path: z.string().nullable() })
} as const satisfies Record<IpcEventChannelName, z.ZodType>

export type IpcContract = typeof ipcContract
export type IpcChannel = keyof IpcContract
export type IpcRequest<C extends IpcChannel> = z.input<IpcContract[C]['request']>
export type IpcResponse<C extends IpcChannel> = z.output<IpcContract[C]['response']>

export type IpcSendChannel = keyof typeof ipcSendContract
export type IpcSendPayload<C extends IpcSendChannel> = z.input<(typeof ipcSendContract)[C]>

export type IpcEventChannel = keyof typeof ipcEventContract
export type IpcEventPayload<C extends IpcEventChannel> = z.output<(typeof ipcEventContract)[C]>

export const ipcChannels = Object.keys(ipcContract) as IpcChannel[]
export const ipcSendChannels = Object.keys(ipcSendContract) as IpcSendChannel[]
export const ipcEventChannels = Object.keys(ipcEventContract) as IpcEventChannel[]

export function isIpcChannel(value: unknown): value is IpcChannel {
  return typeof value === 'string' && Object.hasOwn(ipcContract, value)
}

/** Error shape returned to the renderer; never carries stack traces. */
export const ipcErrorSchema = z.object({
  code: z.enum([
    'INVALID_REQUEST',
    'INVALID_RESPONSE',
    'UNKNOWN_CHANNEL',
    'HANDLER_FAILED',
    'REJECTED'
  ]),
  message: z.string()
})
export type IpcError = z.infer<typeof ipcErrorSchema>

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: IpcError }
