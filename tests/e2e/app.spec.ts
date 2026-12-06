/// <reference lib="dom" />
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MyTerminalApi } from '../../src/preload/index'

type AppWindow = Window & {
  api: MyTerminalApi
  __myterminal: { activeBufferText: () => string; tabCount: () => number }
}

let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  // A fresh profile (and library database) for every test.
  userData = mkdtempSync(join(tmpdir(), 'myterminal-e2e-'))
  app = await electron.launch({
    args: ['.', ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
    env: { ...process.env, MYTERMINAL_TEST: '1', MYTERMINAL_USER_DATA: userData }
  })
  page = await app.firstWindow()
  await expect(page).toHaveTitle('MyTerminal')
  await expect(page.locator('.xterm')).toHaveCount(1)
  await page.waitForFunction(() => '__myterminal' in window)
})

test.afterEach(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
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
  expect(apiKeys).toEqual(['app', 'clipboard', 'library', 'links', 'pty', 'shells', 'window'])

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

test('saves a command to the library, finds it and runs it with placeholders', async () => {
  // A folder to save into.
  await page.getByTestId('library-new-folder').click()
  await page.getByTestId('prompt-input').fill('Ops')
  await page.getByTestId('prompt-input').press('Enter')
  await expect(page.getByTestId('library-folder')).toHaveCount(1)

  // New item from the keyboard (nothing selected, so the editor starts empty).
  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Shift+S')
  const editor = page.getByTestId('item-editor')
  await expect(editor).toBeVisible()
  await page.getByTestId('item-title').fill('Greet')
  await page.getByTestId('item-body').fill('echo lib-{{word:ok}}')
  await page.getByTestId('item-folder').selectOption({ label: 'Ops' })
  await editor.locator('[data-badge="dev"]').click()
  await page.getByTestId('item-tags').fill('demo')
  await page.getByTestId('item-tags').press('Enter')
  await page.getByTestId('item-save').click()
  await expect(editor).toBeHidden()

  const item = page.locator('[data-item-title="Greet"]')
  await expect(item).toBeVisible()
  await expect(item.locator('[data-badge="dev"]')).toBeVisible()
  await expect(item.locator('[data-badge="demo"]')).toBeVisible()

  // Sidebar search with filters.
  const search = page.getByTestId('library-search')
  await search.fill('tag:demo gre')
  await expect(page.getByTestId('library-item')).toHaveCount(1)
  await search.fill('label:prod')
  await expect(page.getByTestId('library-item')).toHaveCount(0)
  await search.fill('')
  await search.press('Escape')

  // Palette: search, run, fill the placeholder.
  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Shift+P')
  await page.getByTestId('palette-input').fill('greet')
  await expect(page.getByTestId('palette-item')).toHaveCount(1)
  await page.getByTestId('palette-input').press('Enter')
  const placeholder = page.locator('[data-placeholder="word"]')
  await expect(placeholder).toHaveValue('ok')
  await placeholder.fill('hello')
  await placeholder.press('Enter')
  await expect.poll(buffer, { timeout: 20_000 }).toMatch(/^lib-hello$/m)

  // The last value is remembered for next time.
  await page.keyboard.press('Control+Shift+P')
  await page.getByTestId('palette-input').press('Enter')
  await expect(page.locator('[data-placeholder="word"]')).toHaveValue('hello')
  await page.locator('[data-placeholder="word"]').press('Escape')
  await expect(page.getByTestId('placeholder-dialog')).toBeHidden()
})

test('asks before running an item labelled dangerous', async () => {
  await page.getByTestId('library-new-item').click()
  const editor = page.getByTestId('item-editor')
  await page.getByTestId('item-title').fill('Risky')
  await page.getByTestId('item-body').fill('echo risky-ran')
  await editor.locator('[data-badge="dangerous"]').click()
  await page.getByTestId('item-save').click()

  await page.locator('[data-item-title="Risky"]').dblclick()
  await page.getByTestId('confirm-ok').click()
  await expect.poll(buffer, { timeout: 20_000 }).toMatch(/^risky-ran$/m)
})
