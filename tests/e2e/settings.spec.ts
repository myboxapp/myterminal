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

interface TermOptions {
  fontFamily: string
  fontSize: number
  lineHeight: number
  letterSpacing: number
  cursorStyle: string
  cursorBlink: boolean
  background: string
  foreground: string
}
type AppWindow = Window & {
  __shelltron: { activeTerminalOptions: () => TermOptions | null }
}

let app: ElectronApplication
let page: Page
let userData: string

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'shelltron-e2e-'))
  app = await electron.launch({
    args: ['.', ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])],
    env: {
      ...process.env,
      SHELLTRON_TEST: '1',
      SHELLTRON_USER_DATA: userData,
      ...(process.platform === 'win32' ? { APPDATA: userData } : { HOME: userData })
    }
  })
  page = await app.firstWindow()
  await expect(page.locator('.xterm')).toHaveCount(1)
  await page.waitForFunction(() => '__shelltron' in window)
})

test.afterEach(async () => {
  await app?.close()
  rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const termOptions = (): Promise<TermOptions | null> =>
  page.evaluate(() => (window as unknown as AppWindow).__shelltron.activeTerminalOptions())

test('opens settings with Ctrl+, and the status bar, and closes with Escape', async () => {
  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Comma')
  await expect(page.getByTestId('settings-dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0)

  await page.getByTestId('settings-open').click()
  await expect(page.getByTestId('settings-dialog')).toBeVisible()
  await page.getByTestId('settings-close').click()
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0)

  // The font size in the status bar opens the terminal section.
  await page.getByTestId('status-font-size').click()
  await expect(page.getByTestId('terminal-preview')).toBeVisible()
})

test('applies app theme and terminal colour scheme live, and shares them with other windows', async () => {
  const html = page.locator('html')
  await page.getByTestId('settings-open').click()

  await page.getByTestId('ui-theme-light').click()
  await expect(html).toHaveAttribute('data-theme', 'light')
  // "Match app" scheme follows the app into light mode.
  await expect.poll(async () => (await termOptions())?.background).toBe('#fbfbfc')

  await page.getByTestId('settings-section-terminal').click()
  await page.getByTestId('scheme-dracula').click()
  await expect.poll(async () => (await termOptions())?.background).toBe('#282a36')
  await expect(html).toHaveAttribute('data-theme', 'light')

  // Paint the whole app with the terminal scheme.
  await page.getByTestId('settings-section-appearance').click()
  await page.getByTestId('ui-theme-terminal').click()
  await expect(html).toHaveAttribute('data-theme', 'dark')
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
      )
    )
    .toBe('#282a36')

  // A new window starts with the saved settings.
  const [second] = await Promise.all([
    app.waitForEvent('window'),
    page.keyboard.press('Control+Shift+N')
  ])
  await expect(second.locator('.xterm')).toHaveCount(1)
  await second.waitForFunction(() => '__shelltron' in window)
  await expect(second.locator('html')).toHaveAttribute('data-theme', 'dark')
  const secondBackground = (): Promise<string | undefined> =>
    second.evaluate(
      () => (window as unknown as AppWindow).__shelltron.activeTerminalOptions()?.background
    )
  await expect.poll(secondBackground).toBe('#282a36')

  // Other open windows follow changes live.
  await page.getByTestId('settings-section-terminal').click()
  await page.getByTestId('scheme-nord').click()
  await expect.poll(secondBackground).toBe('#2e3440')
  await second.close()
  await page.getByTestId('settings-section-appearance').click()

  // Back to plain dark drops the scheme colours from the app.
  await page.getByTestId('ui-theme-dark').click()
  await expect
    .poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--bg')))
    .toBe('')
})

test('edits a custom colour scheme', async () => {
  await page.getByTestId('settings-open').click()
  await page.getByTestId('settings-section-terminal').click()
  await page.getByTestId('scheme-custom').click()
  await page.getByTestId('custom-start-from').selectOption('nord')
  await expect.poll(async () => (await termOptions())?.background).toBe('#2e3440')
  await page.getByTestId('custom-background').fill('#101820')
  await expect.poll(async () => (await termOptions())?.background).toBe('#101820')
  await expect.poll(async () => (await termOptions())?.foreground).toBe('#d8dee9')
})

test('changes font, size, line height and cursor of open terminals', async () => {
  await page.getByTestId('settings-open').click()
  await page.getByTestId('settings-section-terminal').click()

  await page.getByTestId('font-family').fill('Courier New')
  await page.getByTestId('font-family').press('Enter')
  await page.getByTestId('font-size').fill('18')
  await page.getByTestId('line-height').fill('1.5')
  await page.getByTestId('letter-spacing').fill('2')
  await page.getByTestId('cursor-block').click()
  await page.getByTestId('cursor-blink').uncheck()

  await expect.poll(termOptions).toMatchObject({
    fontSize: 18,
    lineHeight: 1.5,
    letterSpacing: 2,
    cursorStyle: 'block',
    cursorBlink: false
  })
  expect((await termOptions())?.fontFamily).toMatch(/^'Courier New', /)
  await expect(page.getByTestId('status-font-size')).toHaveText('18px')

  // New tabs get the same options.
  await page.getByTestId('settings-close').click()
  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Shift+T')
  await expect(page.locator('.xterm')).toHaveCount(2)
  await expect.poll(termOptions).toMatchObject({ fontSize: 18, cursorStyle: 'block' })

  // Zoom shortcuts change the same setting; Ctrl+0 resets it.
  await page.keyboard.press('Control+Equal')
  await expect(page.getByTestId('status-font-size')).toHaveText('19px')
  await page.keyboard.press('Control+0')
  await expect(page.getByTestId('status-font-size')).toHaveText('14px')

  // Reset puts everything back.
  await page.getByTestId('settings-open').click()
  await page.getByTestId('settings-reset').click()
  await expect.poll(termOptions).toMatchObject({
    fontSize: 14,
    lineHeight: 1.15,
    letterSpacing: 0,
    cursorStyle: 'bar',
    cursorBlink: true
  })
})

test('scales the interface text and links to the other settings', async () => {
  await page.getByTestId('settings-open').click()
  await page.getByTestId('ui-font-size').fill('16')
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--ui-scale').trim()
      )
    )
    .toBe(String(16 / 13))
  const sidebar = await page.locator('.shell__sidebar').boundingBox()
  expect(Math.round(sidebar?.width ?? 0)).toBe(Math.round(264 * (16 / 13)))

  await page.getByTestId('settings-section-more').click()
  await page.getByTestId('settings-open-ai').click()
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0)
  await expect(page.locator('[role="dialog"]')).toHaveCount(1)
})

test('keeps equal gaps beside the terminal text, painted in the terminal colour', async () => {
  const layout = (): Promise<{ left: number; right: number; background: string }> =>
    page.evaluate(() => {
      const host = document.querySelector<HTMLElement>('.terminal-host')!
      const outer = host.parentElement!.getBoundingClientRect()
      const text = host.querySelector('.xterm-screen')!.getBoundingClientRect()
      return {
        left: text.left - outer.left,
        right: outer.right - text.right,
        background: getComputedStyle(host).backgroundColor
      }
    })
  const expectEqualGaps = (): Promise<void> =>
    expect(async () => {
      const { left, right } = await layout()
      expect(left).toBeGreaterThanOrEqual(14)
      expect(left).toBeLessThan(30)
      expect(Math.abs(left - right)).toBeLessThanOrEqual(1.5)
    }).toPass({ timeout: 10_000 })

  await expectEqualGaps()
  for (const width of [1003, 1010, 1100]) {
    await app.evaluate(({ BrowserWindow }, w) => {
      BrowserWindow.getAllWindows()[0]!.setSize(w, 700)
    }, width)
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(width)
    await expectEqualGaps()
  }

  // Font size changes the column width.
  await page.locator('.xterm').click()
  await page.keyboard.press('Control+Equal')
  await expectEqualGaps()

  // A dark terminal in a light app has no light strip around it.
  await page.getByTestId('settings-open').click()
  await page.getByTestId('ui-theme-light').click()
  await page.getByTestId('settings-section-terminal').click()
  await page.getByTestId('scheme-dracula').click()
  await expect.poll(async () => (await layout()).background).toBe('rgb(40, 42, 54)')
  await page.getByTestId('settings-close').click()
  await expect(page.getByTestId('settings-dialog')).toHaveCount(0)

  // Check real pixels: xterm's own layers must not show in the gaps either.
  const box = (await page.locator('.terminal-container').boundingBox())!
  const gapColours = async (): Promise<string[]> => {
    const png = (await page.screenshot({ clip: box, scale: 'css' })).toString('base64')
    return page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d')!
      ctx.drawImage(image, 0, 0)
      const { width: w, height: h } = image
      const points = [
        [3, h / 2],
        [w - 4, h / 2],
        [w / 2, 2],
        [w - 4, 2],
        [w / 2, h - 3]
      ]
      return points.map(([x, y]) =>
        [...ctx.getImageData(Math.floor(x!), Math.floor(y!), 1, 1).data.slice(0, 3)].join()
      )
    }, png)
  }
  await expect.poll(gapColours).toEqual(Array(5).fill('40,42,54'))
})
