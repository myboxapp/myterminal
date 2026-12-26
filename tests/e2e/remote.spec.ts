/// <reference lib="dom" />
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect, createServer, type AddressInfo, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ShelltronApi } from '../../src/preload/index'
import { startTestSshServer, type TestSshServer } from '../helpers/test-ssh-server'

type AppWindow = Window & {
  api: ShelltronApi
  __shelltron: { activeBufferText: () => string; tabCount: () => number }
}

let app: ElectronApplication
let page: Page
let userData: string
let sshRoot: string
let ssh: TestSshServer

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'shelltron-e2e-'))
  sshRoot = mkdtempSync(join(tmpdir(), 'shelltron-sftp-'))
  // The server's home folder ("/home") with one file in it.
  mkdirSync(join(sshRoot, 'home'))
  writeFileSync(join(sshRoot, 'home', 'hello.txt'), 'hello from the server\n')
  ssh = await startTestSshServer(sshRoot)
  app = await electron.launch({
    args: ['.', ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      SHELLTRON_TEST: '1',
      SHELLTRON_USER_DATA: userData,
      HOME: userData,
      USERPROFILE: userData,
      SSH_AUTH_SOCK: ''
    }
  })
  page = await app.firstWindow()
  await expect(page.locator('.xterm')).toHaveCount(1)
  await page.waitForFunction(() => '__shelltron' in window)
})

test.afterEach(async () => {
  await app?.close()
  await ssh?.close()
  for (const dir of [userData, sshRoot]) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
})

const buffer = (): Promise<string> =>
  page.evaluate(() => (window as unknown as AppWindow).__shelltron.activeBufferText())

async function typeLine(text: string): Promise<void> {
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

/** Saves the test server in the library and signs in to it in a new SSH tab. */
async function connectSavedServer(): Promise<void> {
  await page.evaluate(
    async ({ port }) => {
      const api = (window as unknown as AppWindow).api
      await api.ssh.saveServer({
        folderId: null,
        title: 'Test box',
        settings: { host: '127.0.0.1', port, username: 'alice' }
      })
    },
    { port: ssh.port }
  )
  const item = page.locator('[data-testid="library-item"][data-item-title="Test box"]')
  await expect(item).toBeVisible()
  await item.dblclick()
  await expect.poll(buffer, { timeout: 15_000 }).toContain('(yes/no)?')
  await typeLine('yes')
  await expect.poll(buffer).toContain('password:')
  await typeLine('secret')
  await expect.poll(buffer).toContain('welcome to the test server')
}

/** Makes the next native open dialog return these paths. */
async function stubOpenDialog(paths: string[]): Promise<void> {
  await app.evaluate(({ dialog }, filePaths) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths })) as never
  }, paths)
}

const entry = (name: string) => page.locator(`[data-testid="sftp-entry"][data-name="${name}"]`)

test('browses, uploads, downloads and deletes files over SFTP', async () => {
  await connectSavedServer()
  await page.keyboard.press('Control+Shift+U')
  await expect(page.getByTestId('remote-panel')).toBeVisible()
  await expect(page.getByTestId('sftp-path')).toHaveValue('/home')
  await expect(entry('hello.txt')).toBeVisible()

  // New folder.
  await page.getByTestId('sftp-mkdir').click()
  await page.getByTestId('prompt-input').fill('docs')
  await page.keyboard.press('Enter')
  await expect(entry('docs')).toBeVisible()
  expect(existsSync(join(sshRoot, 'home', 'docs'))).toBe(true)

  // Upload a local file.
  const local = mkdtempSync(join(tmpdir(), 'shelltron-local-'))
  try {
    const upload = join(local, 'notes.md')
    writeFileSync(upload, '# notes\n'.repeat(1000))
    await stubOpenDialog([upload])
    await page.getByTestId('sftp-upload').click()
    await expect(
      page.locator('[data-testid="sftp-transfer"][data-transfer-name="notes.md"]')
    ).toHaveAttribute('data-state', 'done')
    await expect(entry('notes.md')).toBeVisible()
    expect(readFileSync(join(sshRoot, 'home', 'notes.md'), 'utf8')).toBe('# notes\n'.repeat(1000))

    // Download hello.txt into a local folder.
    const downloads = join(local, 'downloads')
    mkdirSync(downloads)
    await stubOpenDialog([downloads])
    await entry('hello.txt').click()
    await expect(entry('hello.txt')).toHaveClass(/row--selected/)
    await page.getByTestId('sftp-download').click()
    // Either the download starts or the panel shows why not.
    await expect(
      page.getByText(`Downloading to ${downloads}`).or(page.getByTestId('sftp-error'))
    ).toBeVisible()
    const shownError = page.getByTestId('sftp-error')
    if (await shownError.count())
      throw new Error(`Download failed: ${await shownError.textContent()}`)
    await expect(page.getByTestId('remote-panel')).toContainText(`Downloading to ${downloads}`)
    await expect(
      page.locator('[data-testid="sftp-transfer"][data-transfer-name="hello.txt"]')
    ).toHaveAttribute('data-state', 'done')
    expect(readFileSync(join(downloads, 'hello.txt'), 'utf8')).toBe('hello from the server\n')

    // Open the folder, go back up, then delete it.
    await entry('docs').dblclick()
    await expect(page.getByTestId('sftp-path')).toHaveValue('/home/docs')
    await page.getByTestId('sftp-up').click()
    await expect(page.getByTestId('sftp-path')).toHaveValue('/home')
    await entry('docs').click()
    await page.keyboard.press('Delete')
    await page.getByTestId('confirm-ok').click()
    await expect(entry('docs')).toHaveCount(0)
    expect(existsSync(join(sshRoot, 'home', 'docs'))).toBe(false)
  } finally {
    rmSync(local, { recursive: true, force: true })
  }
})

/** A TCP server that echoes back what it gets. */
function startEchoServer(): Promise<Server> {
  const server = createServer((socket) => socket.pipe(socket))
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)))
}

/** A port that is free right now. */
async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()))
  const port = (probe.address() as AddressInfo).port
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

function roundTrip(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(text))
    let got = ''
    socket.on('data', (data) => {
      got += data.toString()
      if (got.length >= text.length) {
        socket.end()
        resolve(got)
      }
    })
    socket.on('error', reject)
  })
}

test('saves a local port forward with the server and carries traffic through it', async () => {
  const echo = await startEchoServer()
  try {
    const echoPort = (echo.address() as AddressInfo).port
    const listenPort = await freePort()
    await connectSavedServer()
    await page.keyboard.press('Control+Shift+U')
    await page.getByTestId('remote-tab-tunnels').click()
    await page.getByTestId('tunnel-add').click()
    await page.getByTestId('tunnel-bind-port').fill(String(listenPort))
    await page.getByTestId('tunnel-target-host').fill('127.0.0.1')
    await page.getByTestId('tunnel-target-port').fill(String(echoPort))
    await page.getByTestId('tunnel-name').fill('Echo')
    await page.getByTestId('tunnel-save').click()

    const row = page.locator('[data-testid="tunnel"][data-tunnel-name="Echo"]')
    await expect(row).toHaveAttribute('data-state', 'active')
    expect(await roundTrip(listenPort, 'ping through the tunnel')).toBe('ping through the tunnel')

    // The address opens in the default browser (stubbed), never in an app window.
    await app.evaluate(({ shell }) => {
      const opened: string[] = []
      ;(globalThis as { __opened?: string[] }).__opened = opened
      shell.openExternal = async (url) => void opened.push(url)
    })
    await row.getByTestId('tunnel-link').click()
    await expect
      .poll(() => app.evaluate(() => (globalThis as { __opened?: string[] }).__opened))
      .toEqual([`http://127.0.0.1:${listenPort}/`])
    expect(app.windows()).toHaveLength(1)

    // Saved with the server.
    const saved = await page.evaluate(async () => {
      const api = (window as unknown as AppWindow).api
      const items = await api.library.snapshot()
      if (!items.ok) return []
      const server = items.data.items.find((i) => i.kind === 'server')
      const forwards = server ? await api.tunnels.listSaved(server.id) : null
      return forwards?.ok ? forwards.data.map((f) => f.name) : []
    })
    expect(saved).toEqual(['Echo'])

    await row.getByTestId('tunnel-stop').click()
    await expect(row).toHaveAttribute('data-state', 'stopped')
    await expect(row.getByTestId('tunnel-link')).toHaveCount(0)
    await expect(roundTrip(listenPort, 'x')).rejects.toThrow()
  } finally {
    await new Promise<void>((resolve) => echo.close(() => resolve()))
  }
})
