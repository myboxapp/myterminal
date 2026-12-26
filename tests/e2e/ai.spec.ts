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

test('saves a workflow and runs it from the palette, waiting at a paused step', async () => {
  await page.evaluate(() =>
    (window as unknown as AppWindow).api.ai.updateSettings({ approval: 'auto' })
  )
  await page.getByTestId('library-new-item').click()
  const editor = page.getByTestId('item-editor')
  await editor.locator('[data-kind="prompt"]').click()
  await page.getByTestId('item-title').fill('Two step check')
  await page.getByTestId('prompt-model').fill('sonnet')
  const steps = page.getByTestId('prompt-step')
  await steps.nth(0).locator('textarea').fill('please say {{word:one}}')
  await page.getByTestId('prompt-add-step').click()
  await steps.nth(1).locator('textarea').fill('now say two')
  await steps.nth(1).locator('[data-field="pause"]').check()
  await expect(editor.locator('[data-variable="word"]')).toBeVisible()
  await page.getByTestId('item-save').click()
  await expect(editor).toBeHidden()
  await expect(page.locator('[data-item-title="Two step check"]')).toBeVisible()

  // Palette: the prompt asks for its variable once, then runs in the AI panel.
  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Shift+P')
  await page.getByTestId('palette-input').fill('type:prompt two step')
  await expect(page.getByTestId('palette-item')).toHaveCount(1)
  await page.getByTestId('palette-input').press('Enter')
  const placeholder = page.locator('[data-placeholder="word"]')
  await expect(placeholder).toHaveValue('one')
  await placeholder.fill('first')
  await placeholder.press('Enter')

  const panel = page.getByTestId('ai-panel')
  const flow = page.getByTestId('ai-workflow')
  await expect(panel).toContainText('[model=sonnet effort=default] Ran it: saw the output', {
    timeout: 20_000
  })
  await expect(flow).toContainText('Waiting for you · 1/2')
  await expect(flow).toContainText('Next: now say two')
  await expect.poll(buffer).toContain('first-from-ai')
  expect(await buffer()).not.toContain('two-from-ai')

  await page.getByTestId('ai-workflow-continue').click()
  await expect(panel).toContainText('Ran it again: saw the output', { timeout: 20_000 })
  await expect(flow).toContainText('Finished · 2/2')
  await expect.poll(buffer).toContain('two-from-ai')
})

test('saves a message as a prompt and re-runs it from the AI panel', async () => {
  await page.evaluate(() =>
    (window as unknown as AppWindow).api.ai.updateSettings({ approval: 'readOnly' })
  )
  await page.getByTestId('ai-panel-toggle').click()
  await page.getByTestId('ai-input').fill('please say saved')
  await page.getByTestId('ai-save-prompt').click()
  const editor = page.getByTestId('item-editor')
  await expect(editor.locator('[data-kind="prompt"]')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('item-title')).toHaveValue('please say saved')
  await expect(page.getByTestId('item-body')).toHaveValue('please say saved')
  await page.getByTestId('item-save').click()
  await expect(editor).toBeHidden()

  await page.getByTestId('ai-input').fill('')
  await page.getByTestId('ai-prompts').click()
  const list = page.getByTestId('ai-prompt-list')
  await expect(list.getByTestId('ai-prompt-item')).toHaveText(['please say saved'])
  await list.getByTestId('ai-prompt-item').click()
  await expect(list).toBeHidden()
  const panel = page.getByTestId('ai-panel')
  await expect(panel.locator('.msg--user')).toHaveText(['please say saved'])
  await expect(panel).toContainText('Not run: Refused: ShellCraft AI is in read-only mode')
})

test('a prompt whose AI connection is gone sends nothing until another is chosen', async () => {
  await page.evaluate(() =>
    (window as unknown as AppWindow).api.ai.updateSettings({ approval: 'readOnly' })
  )
  const saved = await page.evaluate(() =>
    (window as unknown as AppWindow).api.library.saveItem({
      kind: 'prompt',
      folderId: null,
      title: 'Local only',
      body: 'please say local',
      prompt: {
        connectionId: 'removed-local-model',
        model: 'llama-local',
        effort: '',
        newChat: false,
        steps: [{ text: 'please say local', pause: false }]
      }
    })
  )
  if (!saved.ok) throw new Error(saved.error.message)
  const itemId = saved.data.id
  // Pick up the item saved behind the store's back.
  await page.reload()
  await page.waitForFunction(() => '__shellcraft' in window)

  const runSaved = async (): Promise<void> => {
    await page.getByTestId('ai-prompts').click()
    await page.getByTestId('ai-prompt-list').getByTestId('ai-prompt-item').click()
  }
  const panel = page.getByTestId('ai-panel')
  const card = page.getByTestId('ai-missing-connection')
  if (!(await panel.isVisible())) await page.getByTestId('ai-panel-toggle').click()
  await runSaved()
  await expect(card).toContainText('no longer exists')
  await expect(page.getByTestId('ai-missing-run')).toBeDisabled()
  // The selected connection is not used on its own.
  await expect(panel.locator('.msg--user')).toHaveCount(0)

  await page.getByTestId('ai-missing-cancel').click()
  await expect(card).toBeHidden()
  await expect(panel.locator('.msg--user')).toHaveCount(0)

  // Choosing one runs it there and, by default, saves the choice.
  await runSaved()
  await page.getByTestId('ai-missing-select').selectOption('cli-claude-code')
  await expect(page.getByTestId('ai-missing-save')).toBeChecked()
  await page.getByTestId('ai-missing-run').click()
  await expect(card).toBeHidden()
  await expect(panel.locator('.msg--user')).toHaveText(['please say local'])
  // The old connection's model is not sent to the new one.
  await expect(panel).toContainText('[model=default')
  const item = await page.evaluate(
    (id) => (window as unknown as AppWindow).api.library.getItem(id),
    itemId
  )
  if (!item.ok || !item.data) throw new Error('item not found')
  expect(item.data.prompt?.connectionId).toBe('cli-claude-code')
  expect(item.data.prompt?.model).toBe('')
})
