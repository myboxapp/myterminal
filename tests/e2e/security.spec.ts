/// <reference lib="dom" />
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ShellCraftApi } from '../../src/preload/index'

type AppWindow = Window & {
  api: ShellCraftApi
  __shellcraft: { activeBufferText: () => string; tabCount: () => number }
}

const PASSWORD = 'e2e master password'
const SECRET_TITLE = 'Rotate the prod database keys'

let app: ElectronApplication | null = null
let page: Page
let userData: string

async function launch(): Promise<void> {
  app = await electron.launch({
    args: ['.', ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      SHELLCRAFT_TEST: '1',
      SHELLCRAFT_USER_DATA: userData,
      ...(process.platform === 'win32' ? { APPDATA: userData } : { HOME: userData })
    }
  })
  page = await app.firstWindow()
  await expect(page).toHaveTitle('ShellCraft')
  await page.waitForFunction(() => '__shellcraft' in window)
}

async function restart(): Promise<void> {
  await app?.close()
  await launch()
}

const dbBytes = () => readFileSync(join(userData, 'shellcraft.db'))

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'shellcraft-e2e-'))
  await launch()
})

test.afterEach(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('sets a master password, locks, unlocks, and keeps the file encrypted', async () => {
  const saved = await page.evaluate(
    (title) =>
      (window as unknown as AppWindow).api.library.saveItem({
        kind: 'command',
        folderId: null,
        title,
        body: 'rotate-keys --env prod',
        labelIds: [],
        tagNames: []
      }),
    SECRET_TITLE
  )
  expect(saved.ok).toBe(true)
  await expect(page.getByTestId('security-nudge')).toBeVisible()

  // Set the password.
  const toggle = page.getByTestId('security-toggle')
  await expect(toggle).toContainText('Not protected')
  await toggle.click()
  const dialog = page.getByTestId('security-dialog')
  await dialog.getByTestId('security-new').fill(PASSWORD)
  await dialog.getByTestId('security-confirm').fill('something else')
  await expect(dialog.getByTestId('security-enable')).toBeDisabled()
  await dialog.getByTestId('security-confirm').fill(PASSWORD)
  await dialog.getByTestId('security-enable').click()
  await expect(dialog.getByTestId('security-notice')).toContainText('encrypted')
  await expect(toggle).toContainText('Protected')
  await expect(page.getByTestId('security-nudge')).toHaveCount(0)

  // Lock: the library is gone from the window and from the API; the terminal lives on.
  await dialog.getByTestId('security-lock-now').click()
  await expect(page.getByTestId('lock-screen')).toBeVisible()
  await expect(page.getByTestId('library-item')).toHaveCount(0)
  const whileLocked = await page.evaluate(() =>
    (window as unknown as AppWindow).api.library.snapshot()
  )
  expect(whileLocked).toMatchObject({ ok: false, error: { message: 'The library is locked.' } })
  expect(await page.evaluate(() => (window as unknown as AppWindow).__shellcraft.tabCount())).toBe(
    1
  )

  // Wrong, then right password.
  await page.getByTestId('unlock-password').fill('not the password')
  await page.getByTestId('unlock-submit').click()
  await expect(page.getByTestId('unlock-error')).toContainText('Wrong master password')
  await page.getByTestId('unlock-password').fill(PASSWORD)
  await page.getByTestId('unlock-submit').click()
  await expect(page.getByTestId('lock-screen')).toHaveCount(0)
  await expect(page.getByTestId('library-item').filter({ hasText: SECRET_TITLE })).toBeVisible()

  // After a restart the app starts locked, and the file on disk is not readable.
  await restart()
  await expect(page.getByTestId('lock-screen')).toBeVisible()
  const bytes = dbBytes()
  expect(bytes.includes('SQLite format 3')).toBe(false)
  expect(bytes.includes(SECRET_TITLE)).toBe(false)
  await page.getByTestId('unlock-password').fill(PASSWORD)
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('library-item').filter({ hasText: SECRET_TITLE })).toBeVisible()

  // Ctrl+Shift+K locks.
  await page.locator('.xterm').first().click()
  await page.keyboard.press('Control+Shift+K')
  await expect(page.getByTestId('lock-screen')).toBeVisible()
})

test('changes and removes the master password', async () => {
  await page.evaluate(
    (password) => (window as unknown as AppWindow).api.security.enable(password, false),
    PASSWORD
  )
  await expect(page.getByTestId('security-toggle')).toContainText('Protected')

  // Change it in the dialog.
  await page.getByTestId('security-toggle').click()
  const dialog = page.getByTestId('security-dialog')
  await dialog.getByTestId('security-change-open').click()
  await dialog.getByTestId('security-current').fill('wrong current password')
  await dialog.getByTestId('security-new').fill('a brand new password')
  await dialog.getByTestId('security-confirm').fill('a brand new password')
  await dialog.getByTestId('security-change').click()
  await expect(dialog.getByTestId('security-error')).toContainText('current master password')
  await dialog.getByTestId('security-current').fill(PASSWORD)
  await dialog.getByTestId('security-change').click()
  await expect(dialog.getByTestId('security-notice')).toContainText('changed')

  // Auto-lock setting is saved.
  await dialog.getByTestId('security-autolock').selectOption('5')
  await expect
    .poll(async () => {
      const r = await page.evaluate(() => (window as unknown as AppWindow).api.security.status())
      return r.ok ? r.data.autoLockMinutes : -1
    })
    .toBe(5)
  await page.keyboard.press('Escape')

  // The new password opens it after a restart.
  await restart()
  await page.getByTestId('unlock-password').fill(PASSWORD)
  await page.getByTestId('unlock-submit').click()
  await expect(page.getByTestId('unlock-error')).toBeVisible()
  await page.getByTestId('unlock-password').fill('a brand new password')
  await page.getByTestId('unlock-submit').click()
  await expect(page.getByTestId('lock-screen')).toHaveCount(0)

  // Remove it: the file is plain SQLite again.
  await page.getByTestId('security-toggle').click()
  const settings = page.getByTestId('security-dialog') // the old locator belongs to the closed app
  await settings.getByTestId('security-remove-open').click()
  await settings.getByTestId('security-current').fill('a brand new password')
  await settings.getByTestId('security-remove').click()
  await expect(settings.getByTestId('security-notice')).toContainText('removed')
  await expect(page.getByTestId('security-toggle')).toContainText('Not protected')
  await restart()
  await expect(page.getByTestId('lock-screen')).toHaveCount(0)
  expect(dbBytes().subarray(0, 15).toString()).toBe('SQLite format 3')
})
