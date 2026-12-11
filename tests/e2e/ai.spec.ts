/// <reference lib="dom" />
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import type { ShellCraftApi } from '../../src/preload/index'

type AppWindow = Window & {
  api: ShellCraftApi
  __shellcraft: { activeBufferText: () => string }
}

let app: ElectronApplication
let page: Page
let userData: string

/** A `claude` command on PATH that runs tests/fixtures/fake-claude.mjs. */
function fakeClaudeDir(root: string): string {
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  const script = resolve('tests/fixtures/fake-claude.mjs')
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'claude.cmd'), `@node "${script}" %*\r\n`)
  } else {
    writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec node "${script}" "$@"\n`)
    chmodSync(join(bin, 'claude'), 0o755)
  }
  return bin
}

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'shellcraft-ai-e2e-'))
  const bin = fakeClaudeDir(userData)
  const pathKey = process.platform === 'win32' ? 'Path' : 'PATH'
  const path = process.env[pathKey] ?? process.env['PATH'] ?? ''
  app = await electron.launch({
    args: ['.', ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      [pathKey]: `${bin}${delimiter}${path}`,
      SHELLCRAFT_TEST: '1',
      SHELLCRAFT_USER_DATA: userData,
      ...(process.platform === 'win32' ? { APPDATA: userData } : { HOME: userData })
    }
  })
  page = await app.firstWindow()
  await expect(page.locator('.xterm')).toHaveCount(1)
  await page.waitForFunction(() => '__shellcraft' in window)
})

test.afterEach(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const buffer = (): Promise<string> =>
  page.evaluate(() => (window as unknown as AppWindow).__shellcraft.activeBufferText())

test('Claude Code runs a command in the terminal after approval', async () => {
  await page.getByTestId('ai-panel-toggle').click()
  const panel = page.getByTestId('ai-panel')
  await expect(panel).toBeVisible()
  // The fake CLI is found on PATH and picked as the first installed connection.
  await expect(page.getByTestId('ai-connection')).toHaveValue('cli-claude-code')

  await page.getByTestId('ai-input').fill('please say hello')
  await page.getByTestId('ai-input').press('Enter')

  // Listing terminals needs no approval; running a command does.
  const ask = panel.locator('[data-testid="ai-tool"][data-status="approval"]')
  await expect(ask).toContainText('echo hello-from-ai')
  await expect(page.getByTestId('ai-panel-toggle')).toContainText('(1)')
  await page.getByTestId('ai-approve').click()

  await expect(panel).toContainText('Ran it: saw the output', { timeout: 20_000 })
  await expect.poll(buffer).toContain('hello-from-ai')
  await expect(page.getByTestId('ai-send')).toBeVisible()

  // The next message continues the same CLI session; denying is reported back to the model.
  await page.getByTestId('ai-input').fill('now say bye')
  await page.getByTestId('ai-send').click()
  await expect(ask).toContainText('echo bye-from-ai')
  await page.getByTestId('ai-deny').click()
  await expect(panel).toContainText('Not run: The user denied this action')
  expect(await buffer()).not.toContain('bye-from-ai')
})

test('read-only mode refuses commands without asking', async () => {
  await page.evaluate(() =>
    (window as unknown as AppWindow).api.ai.updateSettings({ approval: 'readOnly' })
  )
  await page.keyboard.press('Control+Shift+A')
  await page.getByTestId('ai-input').fill('say nope')
  await page.getByTestId('ai-input').press('Enter')
  const panel = page.getByTestId('ai-panel')
  await expect(panel).toContainText('Not run: Refused: ShellCraft AI is in read-only mode')
  await expect(panel.locator('[data-testid="ai-tool"][data-status="denied"]')).toHaveCount(1)
})

test('external MCP clients can read terminals with the token only', async () => {
  const status = await page.evaluate(() =>
    (window as unknown as AppWindow).api.ai.updateSettings({ externalMcp: true })
  )
  expect(status.ok).toBe(true)
  const external = status.ok ? status.data.external : null
  expect(external?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)

  const call = (token: string): Promise<Response> =>
    fetch(external?.url ?? '', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'list_terminals', arguments: {} }
      })
    })
  expect((await call('wrong')).status).toBe(401)
  const response = await call(external?.token ?? '')
  const json = (await response.json()) as { result: { content: { text: string }[] } }
  const listed = JSON.parse(json.result.content[0]?.text ?? '{}') as { terminals: unknown[] }
  expect(listed.terminals).toHaveLength(1)

  // The settings dialog shows ready-to-paste configs.
  await page.getByTestId('ai-panel-toggle').click()
  await page.getByTestId('ai-settings').click()
  await expect(page.getByTestId('ai-settings-dialog')).toContainText('claude mcp add')
})

test('lists models and thinking levels and uses the chosen ones', async () => {
  await page.getByTestId('ai-panel-toggle').click()
  const panel = page.getByTestId('ai-panel')
  await expect(page.getByTestId('ai-state')).toHaveText('v9.9.9 · fake@example.com')
  const model = page.getByTestId('ai-model')
  await expect(model.locator('option')).toHaveText([
    'Default model',
    'Opus (latest)',
    'Sonnet (latest)',
    'Haiku (latest)'
  ])
  await model.selectOption('opus')
  const effort = page.getByTestId('ai-effort')
  await expect(effort.locator('option')).toHaveText(['Default thinking', 'Low', 'Medium', 'High'])
  await effort.selectOption('high')
  await expect(effort).toHaveValue('high')

  await page.evaluate(() =>
    (window as unknown as AppWindow).api.ai.updateSettings({ approval: 'readOnly' })
  )
  await page.getByTestId('ai-input').fill('say hi')
  await page.getByTestId('ai-input').press('Enter')
  await expect(panel).toContainText('[model=opus effort=high]')
})
