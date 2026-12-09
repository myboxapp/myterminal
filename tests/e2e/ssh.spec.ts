/// <reference lib="dom" />
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ssh2, { type Connection, type ServerConfig } from 'ssh2'
import type { ShellCraftApi } from '../../src/preload/index'
import { generateEd25519 } from '../helpers/ssh-keys'

type AppWindow = Window & {
  api: ShellCraftApi
  __shellcraft: { activeBufferText: () => string; tabCount: () => number }
}

const { Server } = ssh2
const hostKey = generateEd25519()

let app: ElectronApplication
let page: Page
let userData: string
let server: InstanceType<typeof Server>
let port: number

/** A test SSH server: password "secret" for alice; echoes shell input; exec prints the command. */
function startServer(): Promise<number> {
  server = new Server({ hostKeys: [hostKey.private] } as ServerConfig, (client: Connection) => {
    client.on('error', () => {})
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === 'alice' && ctx.password === 'secret') {
        ctx.accept()
      } else ctx.reject(['password'])
    })
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept()
        session.on('pty', (ok) => ok?.())
        session.on('shell', (ok) => {
          const stream = ok()
          stream.write('welcome to the test server\r\n')
          let line = ''
          stream.on('data', (data: Buffer) => {
            for (const ch of data.toString()) {
              if (ch !== '\r') {
                line += ch
                stream.write(ch)
                continue
              }
              stream.write(`\r\nremote said: ${line}\r\n`)
              if (line === 'exit') {
                stream.exit(0)
                stream.end()
              }
              line = ''
            }
          })
        })
        session.on('exec', (ok, _reject, info) => {
          const stream = ok()
          stream.write(`ran: ${info.command}\r\n`)
          stream.exit(0)
          stream.end()
        })
      })
    })
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  )
}

test.beforeEach(async () => {
  port = await startServer()
  userData = mkdtempSync(join(tmpdir(), 'shellcraft-e2e-'))
  // The app reads ~/.ssh/config from here.
  mkdirSync(join(userData, '.ssh'))
  writeFileSync(
    join(userData, '.ssh', 'config'),
    `Host testbox\n  HostName 127.0.0.1\n  Port ${port}\n  User alice\n\nHost *\n  ServerAliveInterval 30\n`
  )
  app = await electron.launch({
    args: ['.', ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      SHELLCRAFT_TEST: '1',
      SHELLCRAFT_USER_DATA: userData,
      HOME: userData,
      USERPROFILE: userData,
      SSH_AUTH_SOCK: ''
    }
  })
  page = await app.firstWindow()
  await expect(page.locator('.xterm')).toHaveCount(1)
  await page.waitForFunction(() => '__shellcraft' in window)
})

test.afterEach(async () => {
  await app?.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const buffer = (): Promise<string> =>
  page.evaluate(() => (window as unknown as AppWindow).__shellcraft.activeBufferText())

async function typeLine(text: string): Promise<void> {
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

test('imports a server from ~/.ssh/config and logs in after trusting its key', async () => {
  await page.getByTestId('library-menu').click()
  await page.getByText('Import servers from ~/.ssh/config...').click()
  const dialog = page.getByTestId('ssh-config-import')
  await expect(dialog).toContainText('testbox')
  await expect(dialog).toContainText(`alice@127.0.0.1:${port}`)
  await page.getByTestId('ssh-config-import-apply').click()

  const item = page.locator('[data-testid="library-item"][data-item-title="testbox"]')
  await expect(item).toBeVisible()
  await item.dblclick()

  await expect(page.getByTestId('tab-ssh')).toHaveCount(1)
  await expect.poll(buffer, { timeout: 15_000 }).toContain('(yes/no)?')
  await typeLine('yes')
  await expect.poll(buffer).toContain("alice@127.0.0.1's password:")
  await typeLine('secret')
  await expect.poll(buffer).toContain('welcome to the test server')
  await typeLine('hello')
  await expect.poll(buffer).toContain('remote said: hello')

  // `exit` closes the tab, like a local shell.
  await typeLine('exit')
  await expect(page.getByTestId('tab-ssh')).toHaveCount(0)

  // Second connection: the key is trusted now, so only the password is asked.
  await item.dblclick()
  await expect.poll(buffer, { timeout: 15_000 }).toContain('password:')
  expect(await buffer()).not.toContain('yes/no')
})

test('quick-connects with user@host:port and offers to save it', async () => {
  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Shift+R')
  await page.getByTestId('quick-connect-input').fill(`alice@127.0.0.1:${port}`)
  await expect(page.getByTestId('quick-connect-new')).toContainText(`alice@127.0.0.1:${port}`)
  await page.keyboard.press('Enter')
  await expect.poll(buffer, { timeout: 15_000 }).toContain('(yes/no)?')
  await typeLine('yes')
  await expect.poll(buffer).toContain('password:')
  await typeLine('secret')
  await expect.poll(buffer).toContain('welcome to the test server')

  // Save the same address from the quick-connect box.
  await page.keyboard.press('Control+Shift+R')
  await page.getByTestId('quick-connect-input').fill(`alice@127.0.0.1:${port}`)
  await page.keyboard.press('Control+Enter')
  const editor = page.getByTestId('server-editor')
  await expect(page.getByTestId('server-host')).toHaveValue('127.0.0.1')
  await expect(page.getByTestId('server-port')).toHaveValue(String(port))
  await expect(page.getByTestId('server-user')).toHaveValue('alice')
  await page.getByTestId('server-title').fill('Test box')
  await page.getByTestId('server-save').click()
  await expect(editor).toHaveCount(0)
  await expect(
    page.locator('[data-testid="library-item"][data-item-title="Test box"]')
  ).toBeVisible()
})

test('runs a saved command on servers and shows its exit code', async () => {
  await page.evaluate(
    async ({ port }) => {
      const api = (window as unknown as AppWindow).api
      await api.ssh.saveServer({
        folderId: null,
        title: 'Box A',
        settings: { host: '127.0.0.1', port, username: 'alice' }
      })
      await api.library.saveItem({
        kind: 'command',
        folderId: null,
        title: 'Uptime',
        body: 'uptime'
      })
    },
    { port }
  )
  const command = page.locator('[data-testid="library-item"][data-item-title="Uptime"]')
  await expect(command).toBeVisible()
  await command.click({ button: 'right' })
  await page.getByText('Run on servers...').click()
  const dialog = page.getByTestId('run-on-servers')
  await dialog.getByText('Box A').click()
  await page.getByTestId('run-on-servers-apply').click()

  await expect(page.getByTestId('tab-ssh')).toHaveCount(1)
  await expect.poll(buffer, { timeout: 15_000 }).toContain('(yes/no)?')
  await typeLine('yes')
  await expect.poll(buffer).toContain('password:')
  await typeLine('secret')
  await expect.poll(buffer).toContain('ran: uptime')
  await expect.poll(buffer).toContain('[Finished with exit code 0]')
  // The tab stays open with its output; Enter opens a shell on the same server.
  await expect(page.getByTestId('tab-ssh')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect.poll(buffer).toContain('password:')
})
