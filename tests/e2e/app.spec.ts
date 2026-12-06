/// <reference lib="dom" />
import { _electron as electron, expect, test } from '@playwright/test'
import type { MyTerminalApi } from '../../src/preload/index'

type AppWindow = Window & { api: MyTerminalApi }

test('launches, renders the shell and talks to main over IPC', async () => {
  const app = await electron.launch({
    args: ['.', ...(process.platform === 'linux' && process.env.CI ? ['--no-sandbox'] : [])]
  })
  const page = await app.firstWindow()

  await expect(page).toHaveTitle('MyTerminal')
  await expect(page.getByTestId('workspace')).toHaveCount(1)
  await expect(page.getByTestId('status-left')).toContainText('MyTerminal 0.1.0')

  // The renderer has no Node access.
  const nodeGlobals = await page.evaluate(() => {
    const g = globalThis as { require?: unknown; process?: unknown; module?: unknown }
    return [typeof g.require, typeof g.process, typeof g.module]
  })
  expect(nodeGlobals).toEqual(['undefined', 'undefined', 'undefined'])

  // The preload exposes only the typed API.
  const pong = await page.evaluate(() => (window as unknown as AppWindow).api.app.ping('e2e'))
  expect(pong).toMatchObject({ ok: true, data: { reply: 'pong: e2e' } })

  // Only the typed API is exposed; there is no raw ipcRenderer.
  const apiKeys = await page.evaluate(() =>
    Object.keys((window as unknown as AppWindow).api).sort()
  )
  expect(apiKeys).toEqual(['app', 'window'])

  await app.close()
})
