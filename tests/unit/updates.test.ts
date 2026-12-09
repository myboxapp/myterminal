import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  friendlyError,
  UpdateController,
  updateDisabledReason,
  type UpdaterLike
} from '../../src/main/updates/controller'
import { updateLabel, updateStatusSchema, type UpdateStatus } from '@shared/updates'

class FakeUpdater extends EventEmitter {
  autoDownload = false
  autoInstallOnAppQuit = false
  checkForUpdates = vi.fn(async () => {
    this.emit('checking-for-update')
    return null
  })
  quitAndInstall = vi.fn()
}

function setup(disabledReason: string | null = null) {
  const fake = new FakeUpdater()
  const changes: UpdateStatus[] = []
  const controller = new UpdateController({
    currentVersion: '0.1.0',
    disabledReason,
    createUpdater: () => fake as unknown as UpdaterLike,
    onChange: (s) => changes.push(s),
    now: () => 1000
  })
  return { fake, changes, controller }
}

describe('updateDisabledReason', () => {
  const base = { isPackaged: true, testMode: false, platform: 'win32' as const, vars: {} }
  it('enables the installed Windows app', () => {
    expect(updateDisabledReason(base)).toBeNull()
  })
  it('disables dev, test, portable and other platforms', () => {
    expect(updateDisabledReason({ ...base, isPackaged: false })).toMatch(/development/)
    expect(updateDisabledReason({ ...base, testMode: true })).toMatch(/testing/)
    expect(updateDisabledReason({ ...base, vars: { PORTABLE_EXECUTABLE_DIR: 'C:\\x' } })).toMatch(
      /portable/
    )
    expect(updateDisabledReason({ ...base, platform: 'linux' })).toMatch(/Windows/)
    expect(updateDisabledReason({ ...base, vars: { SHELLCRAFT_DISABLE_UPDATES: '1' } })).toMatch(
      /turned off/
    )
  })
})

describe('UpdateController', () => {
  it('never creates an updater when disabled', async () => {
    const createUpdater = vi.fn()
    const c = new UpdateController({
      currentVersion: '0.1.0',
      disabledReason: 'off',
      createUpdater,
      onChange: () => {}
    })
    const status = await c.check()
    expect(status.state).toBe('disabled')
    expect(status.message).toBe('off')
    expect(createUpdater).not.toHaveBeenCalled()
    expect(c.install()).toBe(false)
  })

  it('downloads in the background and installs silently on request', async () => {
    const { fake, controller } = setup()
    await controller.check()
    expect(fake.autoDownload).toBe(true)
    expect(fake.autoInstallOnAppQuit).toBe(true)
    expect(controller.status().state).toBe('checking')

    fake.emit('update-available', { version: '0.2.0' })
    expect(controller.status()).toMatchObject({ state: 'downloading', version: '0.2.0' })
    fake.emit('download-progress', { percent: 42.4 })
    expect(controller.status().percent).toBe(42.4)
    expect(updateLabel(controller.status())).toBe('Downloading 0.2.0 (42%)')

    fake.emit('update-downloaded', { version: '0.2.0' })
    expect(controller.status()).toMatchObject({ state: 'downloaded', percent: 100 })
    expect(updateStatusSchema.safeParse(controller.status()).success).toBe(true)

    // A later check neither re-downloads nor hides the ready update.
    await controller.check()
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(controller.status().state).toBe('downloaded')

    expect(controller.install()).toBe(true)
    expect(fake.quitAndInstall).toHaveBeenCalledWith(true, true)
  })

  it('reports up to date and errors', async () => {
    const { fake, controller, changes } = setup()
    await controller.check()
    fake.emit('update-not-available', { version: '0.1.0' })
    expect(controller.status()).toMatchObject({ state: 'not-available', checkedAt: 1000 })

    fake.checkForUpdates.mockRejectedValueOnce(new Error('net::ERR_INTERNET_DISCONNECTED'))
    await controller.check()
    expect(controller.status().state).toBe('error')
    expect(controller.status().message).toMatch(/internet/)
    expect(changes.length).toBeGreaterThan(2)
    expect(controller.install()).toBe(false)
  })

  it('shares one check between concurrent callers', async () => {
    const { fake, controller } = setup()
    await Promise.all([controller.check(), controller.check()])
    expect(fake.checkForUpdates).toHaveBeenCalledTimes(1)
  })
})

describe('friendlyError', () => {
  it('hides raw errors behind short messages', () => {
    expect(friendlyError(new Error('getaddrinfo ENOTFOUND github.com'))).toMatch(/GitHub/)
    expect(friendlyError(new Error('Cannot find latest.yml in the latest release'))).toMatch(
      /No installable release/
    )
    expect(friendlyError(new Error('boom\n at stack'))).toBe('boom')
  })
})
