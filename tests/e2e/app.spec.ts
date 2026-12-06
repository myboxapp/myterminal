/// <reference lib="dom" />
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import type { MyTerminalApi } from '../../src/preload/index'

type AppWindow = Window & {
  api: MyTerminalApi
  __myterminal: { activeBufferText: () => string; tabCount: () => number }
}

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  app = await electron.launch({
    args: ['.', ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
    env: { ...process.env, MYTERMINAL_TEST: '1' }
  })
  page = await app.firstWindow()
  await expect(page).toHaveTitle('MyTerminal')
  await expect(page.locator('.xterm')).toHaveCount(1)
  await page.waitForFunction(() => '__myterminal' in window)
})

test.afterEach(async () => {
  await app?.close()
})

const buffer = (): Promise<string> =>
  page.evaluate(() => (window as unknown as AppWindow).__myterminal.activeBufferText())

test('keeps the renderer locked down', async () => {
  const nodeGlobals = await page.evaluate(() => {
    const g = globalThis as { require?: unknown; process?: unknown; module?: unknown }
    return [typeof g.require, typeof g.process, typeof g.module]
  })
  expect(nodeGlobals).toEqual(['undefined', 'undefined', 'undefined'])

  const apiKeys = await page.evaluate(() =>
    Object.keys((window as unknown as AppWindow).api).sort()
  )
  expect(apiKeys).toEqual(['app', 'clipboard', 'links', 'pty', 'shells', 'window'])

  const pong = await page.evaluate(() => (window as unknown as AppWindow).api.app.ping('e2e'))
  expect(pong).toMatchObject({ ok: true, data: { reply: 'pong: e2e' } })
})

test('runs a command in the default shell', async () => {
  await page.locator('.xterm').click()
  const command = process.platform === 'win32' ? 'Write-Output (6*7)' : 'echo $((6*7))'
  await page.keyboard.type(command)
  await page.keyboard.press('Enter')
  await expect.poll(buffer, { timeout: 20_000 }).toMatch(/^42$/m)
})

test('splits panes, opens tabs and closes them with shortcuts', async () => {
  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Shift+D')
  await expect(page.getByTestId('pane')).toHaveCount(2)
  await page.keyboard.press('Control+Shift+E')
  await expect(page.getByTestId('pane')).toHaveCount(3)
  await page.keyboard.press('Control+Shift+T')
  await expect(page.getByTestId('tab')).toHaveCount(4)
  await expect(page.locator('.xterm')).toHaveCount(4)

  // Closing the second tab of a pane keeps the pane; closing its last tab removes it.
  await page.keyboard.press('Control+Shift+W')
  await expect(page.getByTestId('tab')).toHaveCount(3)
  await page.keyboard.press('Control+Shift+W')
  await expect(page.getByTestId('pane')).toHaveCount(2)
})

test('creates and switches workspaces', async () => {
  await page.getByTestId('new-workspace').click()
  await expect(page.getByTestId('workspace')).toHaveCount(2)
  await expect(page.getByTestId('status-left')).toContainText('Workspace')
  await page.locator('.xterm').last().click()
  await page.keyboard.press('Control+1')
  await expect(page.getByTestId('status-left')).toContainText('Local')
})

test('keeps a failed shell open and restarts it on Enter', async () => {
  await page.locator('.xterm').click()
  await page.keyboard.type('exit 3')
  await page.keyboard.press('Enter')
  await expect.poll(buffer, { timeout: 20_000 }).toContain('Process exited with code 3')
  await expect(page.locator('.tab__dot[data-status="error"]')).toHaveCount(1)

  await page.keyboard.press('Enter')
  await expect(page.locator('.tab__dot[data-status="running"]')).toHaveCount(1)
})
