/// <reference lib="dom" />
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ShellCraftApi } from '../../src/preload/index'

type AppWindow = Window & {
  api: ShellCraftApi
  __shellcraft: { activeBufferText: () => string; tabCount: () => number }
}

let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  // A fresh profile (and library database) for every test.
  userData = mkdtempSync(join(tmpdir(), 'shellcraft-e2e-'))
  app = await electron.launch({
    args: ['.', ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      SHELLCRAFT_TEST: '1',
      SHELLCRAFT_USER_DATA: userData,
      // Shell history is read from here (see the history import test).
      ...(process.platform === 'win32' ? { APPDATA: userData } : { HOME: userData })
    }
  })
  page = await app.firstWindow()
  await expect(page).toHaveTitle('ShellCraft')
  await expect(page.locator('.xterm')).toHaveCount(1)
  await page.waitForFunction(() => '__shellcraft' in window)
})

test.afterEach(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const buffer = (): Promise<string> =>
  page.evaluate(() => (window as unknown as AppWindow).__shellcraft.activeBufferText())

test('keeps the renderer locked down', async () => {
  const nodeGlobals = await page.evaluate(() => {
    const g = globalThis as { require?: unknown; process?: unknown; module?: unknown }
    return [typeof g.require, typeof g.process, typeof g.module]
  })
  expect(nodeGlobals).toEqual(['undefined', 'undefined', 'undefined'])

  const apiKeys = await page.evaluate(() =>
    Object.keys((window as unknown as AppWindow).api).sort()
  )
  expect(apiKeys).toEqual([
    'ai',
    'app',
    'clipboard',
    'library',
    'links',
    'logs',
    'pty',
    'security',
    'sftp',
    'shells',
    'ssh',
    'tunnels',
    'updates',
    'window'
  ])

  const pong = await page.evaluate(() => (window as unknown as AppWindow).api.app.ping('e2e'))
  expect(pong).toMatchObject({ ok: true, data: { reply: 'pong: e2e' } })
})

test('keeps auto-update off in test builds and says why', async () => {
  const status = await page.evaluate(() => (window as unknown as AppWindow).api.updates.status())
  expect(status).toMatchObject({ ok: true, data: { state: 'disabled' } })
  await page.getByTestId('status-version').click()
  await expect(page.getByTestId('update-status')).toHaveText('Updates are off while testing.')
  await expect(page.getByTestId('update-install')).toHaveCount(0)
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

test('finds text in the terminal with a match count', async () => {
  await page.locator('.xterm').click()
  const echo = process.platform === 'win32' ? 'Write-Output' : 'echo'
  await page.keyboard.type(`${echo} needle-a; ${echo} needle-b`)
  await page.keyboard.press('Enter')
  await expect.poll(buffer, { timeout: 20_000 }).toMatch(/^needle-b$/m)

  await page.keyboard.press('Control+Shift+F')
  const input = page.getByTestId('find-input')
  await expect(input).toBeFocused()
  await input.fill('needle-')
  // The typed command line plus the two output lines.
  await expect(page.getByTestId('find-count')).toHaveText(/^\d of 4$/)
  await input.fill('needle-b')
  await expect(page.getByTestId('find-count')).toHaveText(/of 2$/)
  await input.fill('nothing-here')
  await expect(page.getByTestId('find-count')).toHaveText('No results')
  await input.press('Escape')
  await expect(page.getByTestId('find-bar')).toHaveCount(0)
})

test('logs a terminal to a file and stops on demand', async () => {
  const logDir = join(userData, 'my-logs')
  await page.evaluate(
    (directory) => (window as unknown as AppWindow).api.logs.updateSettings({ directory }),
    logDir
  )
  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Shift+G')
  await expect(page.getByTestId('tab-logging')).toHaveCount(1)
  await expect(page.getByTestId('log-toggle')).toHaveText(/Logging/)

  const echo = process.platform === 'win32' ? 'Write-Output' : 'echo'
  await page.keyboard.type(`${echo} logged-ok`)
  await page.keyboard.press('Enter')
  await expect.poll(buffer, { timeout: 20_000 }).toMatch(/^logged-ok$/m)

  await page.keyboard.press('Control+Shift+G')
  await expect(page.getByTestId('tab-logging')).toHaveCount(0)
  const files = readdirSync(logDir)
  expect(files).toHaveLength(1)
  expect(files[0]).toMatch(/_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.log$/)
  const text = readFileSync(join(logDir, files[0]!), 'utf8')
  expect(text).toMatch(/^logged-ok$/m)
  expect(text).toContain('--- stopped')
  // Plain text: no escape sequences left.
  expect(text).not.toContain('\x1b')
})

test('auto-starts logs for new terminals when enabled in settings', async () => {
  const logDir = join(userData, 'auto-logs')
  await page.evaluate(
    (directory) => (window as unknown as AppWindow).api.logs.updateSettings({ directory }),
    logDir
  )
  await page.keyboard.press('Control+,')
  await page.getByTestId('settings-section-logs').click()
  await expect(page.getByTestId('log-directory')).toHaveText(logDir)
  await page.getByTestId('log-auto-start').check()
  await page.keyboard.press('Escape')

  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Shift+T')
  await expect(page.getByTestId('tab-logging')).toHaveCount(1)
  expect(readdirSync(logDir)).toHaveLength(1)
  // Closing the tab finishes its log.
  await page.keyboard.press('Control+Shift+W')
  await expect(page.getByTestId('tab-logging')).toHaveCount(0)
  await expect
    .poll(() => readFileSync(join(logDir, readdirSync(logDir)[0]!), 'utf8'))
    .toContain('--- tab closed')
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

test('edits variables in the editor and fills lists, secrets and built-ins', async () => {
  await page.getByTestId('library-new-item').click()
  const editor = page.getByTestId('item-editor')
  await page.getByTestId('item-title').fill('Vars')
  const body = page.getByTestId('item-body')
  await body.fill('echo v-{{env}}-')
  // "+ Variable" adds {{name}} at the caret with the name selected, ready to type over.
  await body.press('End')
  await page.getByTestId('item-add-variable').click()
  await page.keyboard.type('pw')
  await body.press('End')
  await body.pressSequentially('-')
  await page.getByTestId('item-add-builtin').selectOption('date')
  await expect(body).toHaveValue('echo v-{{env}}-{{pw}}-{{@date}}')

  // The table edits the tokens in the body.
  const vars = page.getByTestId('item-variables')
  await vars.locator('[data-variable="env"] [data-field="type"]').selectOption('choice')
  const choices = vars.locator('[data-variable="env"] [data-field="choices"]')
  await choices.fill('dev | prod')
  await choices.press('Enter')
  await vars.locator('[data-variable="pw"] [data-field="type"]').selectOption('secret')
  await expect(body).toHaveValue('echo v-{{env|dev|prod}}-{{*pw}}-{{@date}}')
  await expect(vars).toContainText('Filled in automatically: @date')
  await page.getByTestId('item-save').click()
  await expect(editor).toBeHidden()

  const item = page.locator('[data-item-title="Vars"]')
  await expect(item.getByTestId('item-has-variables')).toBeVisible()

  // Run: pick from the list, type a secret, the preview masks it and fills the date.
  await item.dblclick()
  const dialog = page.getByTestId('placeholder-dialog')
  await expect(page.locator('select[data-placeholder="env"]')).toHaveValue('dev')
  await page.locator('select[data-placeholder="env"]').selectOption('prod')
  await expect(page.locator('input[data-placeholder="pw"]')).toHaveAttribute('type', 'password')
  await page.locator('input[data-placeholder="pw"]').fill('s3cret')
  const today = await page.evaluate(() => {
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  })
  await expect(page.getByTestId('placeholder-preview')).toHaveText(`echo v-prod-••••••-${today}`)
  await page.getByTestId('placeholder-ok').click()
  await expect(dialog).toBeHidden()
  await expect.poll(buffer, { timeout: 20_000 }).toContain(`v-prod-s3cret-${today}`)

  // Next time the list choice is remembered, the secret is not; Reset goes back to defaults.
  await item.dblclick()
  await expect(page.locator('select[data-placeholder="env"]')).toHaveValue('prod')
  await expect(page.locator('input[data-placeholder="pw"]')).toHaveValue('')
  await page.getByTestId('placeholder-reset').click()
  await expect(page.locator('select[data-placeholder="env"]')).toHaveValue('dev')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  const remembered = await page.evaluate(() =>
    localStorage.getItem('shellcraft.library.placeholderValues')
  )
  expect(remembered).toContain('prod')
  expect(remembered).not.toContain('s3cret')
})

test('shows filled values, with secrets masked, when confirming a dangerous item', async () => {
  await page.getByTestId('library-new-item').click()
  const editor = page.getByTestId('item-editor')
  await page.getByTestId('item-title').fill('Risky vars')
  await page.getByTestId('item-body').fill('echo rv-{{target:tmp}}-{{*key}}')
  await editor.locator('[data-badge="dangerous"]').click()
  await page.getByTestId('item-save').click()

  await page.locator('[data-item-title="Risky vars"]').dblclick()
  await page.locator('[data-placeholder="target"]').fill('db')
  await page.locator('[data-placeholder="key"]').fill('k3y')
  await page.locator('[data-placeholder="key"]').press('Enter')
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('echo rv-db-••••••')
  await expect(confirm).not.toContainText('k3y')
  await page.getByTestId('confirm-ok').click()
  await expect.poll(buffer, { timeout: 20_000 }).toMatch(/^rv-db-k3y$/m)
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

/** Makes the next native save/open dialog return `path` without showing anything. */
async function stubDialogs(path: string): Promise<void> {
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as never
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [filePath] })) as never
  }, path)
}

test('exports the library to a file and merges it back in', async () => {
  await page.evaluate(async () => {
    const lib = (window as unknown as AppWindow).api.library
    const folder = await lib.saveFolder({ name: 'Deploy', parentId: null })
    if (!folder.ok) throw new Error('folder')
    await lib.saveItem({
      kind: 'command',
      folderId: folder.data.id,
      title: 'Ship it',
      body: 'echo shipped',
      labelIds: ['lbl_prod'],
      tagNames: ['release']
    })
  })
  await expect(page.locator('[data-folder-name="Deploy"]')).toBeVisible()

  const file = join(userData, 'backup.shellcraft')
  await stubDialogs(file)
  await page.getByTestId('library-menu').click()
  await page.getByRole('menuitem', { name: 'Export library...' }).click()
  await expect(page.getByTestId('library-notice')).toContainText('Exported 1 item')
  const exported = JSON.parse(readFileSync(file, 'utf8')) as { format: string; items: unknown[] }
  expect(exported.format).toBe('shellcraft')
  expect(exported.items).toHaveLength(1)

  // Delete the folder, then bring it back from the file.
  await page.locator('[data-folder-name="Deploy"] .folder__row').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete folder' }).click()
  await page.getByTestId('confirm-ok').click()
  await expect(page.getByTestId('library-folder')).toHaveCount(0)

  await page.getByTestId('library-menu').click()
  await page.getByRole('menuitem', { name: 'Import from file...' }).click()
  await expect(page.getByTestId('import-merge-summary')).toContainText('1 new')
  await page.getByTestId('import-apply').click()
  await expect(page.getByTestId('library-notice')).toContainText('1 item added')
  const item = page.locator('[data-item-title="Ship it"]')
  await page.locator('[data-folder-name="Deploy"] .folder__row').click()
  await expect(item.locator('[data-badge="prod"]')).toBeVisible()
  await expect(item.locator('[data-badge="release"]')).toBeVisible()

  // Exporting a folder as Markdown.
  const markdown = join(userData, 'deploy.md')
  await stubDialogs(markdown)
  await page.locator('[data-folder-name="Deploy"] .folder__row').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Export folder as Markdown...' }).click()
  await expect.poll(() => existsSync(markdown)).toBe(true)
  expect(readFileSync(markdown, 'utf8')).toContain('## Ship it')
})

test('saves commands picked from shell history', async () => {
  const command = 'echo from-history-42'
  if (process.platform === 'win32') {
    const dir = join(userData, 'Microsoft', 'Windows', 'PowerShell', 'PSReadLine')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'ConsoleHost_history.txt'), `Get-Date\n${command}\ncls\n`)
  } else {
    writeFileSync(join(userData, '.bash_history'), `uptime\n${command}\nclear\n`)
  }

  await page.getByTestId('library-menu').click()
  await page.getByRole('menuitem', { name: 'Import from shell history...' }).click()
  const dialog = page.getByTestId('history-dialog')
  await expect(dialog).toBeVisible()
  await page.getByTestId('history-filter').fill('from-history')
  await dialog.locator(`[data-command="${command}"]`).check()
  await page.getByTestId('history-save').click()
  await expect(page.getByTestId('library-notice')).toContainText('Saved 1 command')
  await expect(page.locator(`[data-item-title="${command}"]`)).toBeVisible()
})
