import {
  app,
  session,
  shell,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'

/** Origin the renderer is served from: Vite dev server in development, file:// in production. */
export function rendererOrigin(): string {
  const devUrl = process.env['ELECTRON_RENDERER_URL']
  return devUrl && !app.isPackaged ? new URL(devUrl).origin : 'file://'
}

export function isTrustedUrl(url: string | undefined): boolean {
  if (!url) return false
  const origin = rendererOrigin()
  return origin === 'file://'
    ? url.startsWith('file://')
    : url.startsWith(`${origin}/`) || url === origin
}

export function isTrustedSender(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  return isTrustedUrl(event.senderFrame?.url)
}

export function isSafeExternalUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url)
    return protocol === 'https:' || protocol === 'http:' || protocol === 'mailto:'
  } catch {
    return false
  }
}

/** Locks down every web contents the app creates. */
export function hardenWebContents(contents: WebContents): void {
  // Never open new Electron windows from content; send safe links to the system browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // Block navigation away from the app.
  contents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault()
  })

  // No <webview> tags.
  contents.on('will-attach-webview', (event) => event.preventDefault())
}

/** Session-wide policies: deny all permission requests (camera, mic, notifications from web, etc.). */
export function hardenSession(): void {
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
}
