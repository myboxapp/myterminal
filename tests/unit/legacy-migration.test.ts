import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { migrateLegacyUserData } from '../../src/main/migrate/legacy-data'
import { migrateLegacySettings } from '../../src/renderer/src/lib/legacy-settings'

let appData: string
let legacy: string
let current: string

beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), 'shelltron-migrate-'))
  legacy = join(appData, 'MyTerminal')
  current = join(appData, 'Shelltron')
})
afterEach(() => rmSync(appData, { recursive: true, force: true }))

function seedLegacy(): void {
  mkdirSync(join(legacy, 'Local Storage'), { recursive: true })
  writeFileSync(join(legacy, 'myterminal.db'), 'db')
  writeFileSync(join(legacy, 'myterminal.db-wal'), 'wal')
  writeFileSync(join(legacy, 'vault.json'), '{}')
  writeFileSync(join(legacy, 'Local State'), 'key')
  writeFileSync(join(legacy, 'Local Storage', 'x.ldb'), 'ls')
}

describe('migrateLegacyUserData', () => {
  it('does nothing without a MyTerminal library', () => {
    expect(migrateLegacyUserData(appData, current)).toBe('none')
    expect(existsSync(current)).toBe(false)
  })

  it('moves the whole MyTerminal folder and renames the database', () => {
    seedLegacy()
    expect(migrateLegacyUserData(appData, current)).toBe('moved')
    expect(existsSync(legacy)).toBe(false)
    expect(readFileSync(join(current, 'shelltron.db'), 'utf8')).toBe('db')
    expect(readFileSync(join(current, 'shelltron.db-wal'), 'utf8')).toBe('wal')
    expect(existsSync(join(current, 'myterminal.db'))).toBe(false)
    for (const f of ['vault.json', 'Local State', 'Local Storage/x.ldb']) {
      expect(existsSync(join(current, f))).toBe(true)
    }
  })

  it('copies into a folder Electron already created, without overwriting', () => {
    seedLegacy()
    mkdirSync(current)
    writeFileSync(join(current, 'Local State'), 'new')
    expect(migrateLegacyUserData(appData, current)).toBe('copied')
    expect(existsSync(join(legacy, 'myterminal.db'))).toBe(true)
    expect(readFileSync(join(current, 'shelltron.db'), 'utf8')).toBe('db')
    expect(readFileSync(join(current, 'Local State'), 'utf8')).toBe('new')
  })

  it('moves a ShellCraft folder, and prefers it over an older MyTerminal one', () => {
    seedLegacy()
    const shellcraft = join(appData, 'ShellCraft')
    mkdirSync(shellcraft)
    writeFileSync(join(shellcraft, 'shellcraft.db'), 'newer')
    writeFileSync(join(shellcraft, 'shellcraft.db-wal'), 'newer-wal')
    writeFileSync(join(shellcraft, 'vault.json'), '{"v":2}')
    expect(migrateLegacyUserData(appData, current)).toBe('moved')
    expect(existsSync(shellcraft)).toBe(false)
    expect(readFileSync(join(current, 'shelltron.db'), 'utf8')).toBe('newer')
    expect(readFileSync(join(current, 'shelltron.db-wal'), 'utf8')).toBe('newer-wal')
    expect(readFileSync(join(current, 'vault.json'), 'utf8')).toBe('{"v":2}')
    expect(existsSync(join(current, 'shellcraft.db'))).toBe(false)
    expect(existsSync(join(legacy, 'myterminal.db'))).toBe(true)
  })

  it('leaves an existing Shelltron library alone', () => {
    seedLegacy()
    mkdirSync(current)
    writeFileSync(join(current, 'shelltron.db'), 'mine')
    expect(migrateLegacyUserData(appData, current)).toBe('none')
    expect(readFileSync(join(current, 'shelltron.db'), 'utf8')).toBe('mine')
  })
})

describe('migrateLegacySettings', () => {
  function memoryStorage(entries: Record<string, string>): Storage {
    const map = new Map(Object.entries(entries))
    return {
      get length() {
        return map.size
      },
      key: (i) => [...map.keys()][i] ?? null,
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
      clear: () => map.clear()
    }
  }

  it('renames myterminal.* keys and keeps newer values', () => {
    const storage = memoryStorage({
      'myterminal.theme': 'light',
      'myterminal.fontSize': '16',
      'shelltron.fontSize': '13',
      other: 'x'
    })
    migrateLegacySettings(storage)
    expect(storage.getItem('shelltron.theme')).toBe('light')
    expect(storage.getItem('shelltron.fontSize')).toBe('13')
    expect(storage.getItem('myterminal.theme')).toBeNull()
    expect(storage.getItem('other')).toBe('x')
  })

  it('renames shellcraft.* keys, which win over myterminal.* ones', () => {
    const storage = memoryStorage({
      'myterminal.theme': 'light',
      'shellcraft.theme': 'dark',
      'shellcraft.aiPanel': '{}'
    })
    migrateLegacySettings(storage)
    expect(storage.getItem('shelltron.theme')).toBe('dark')
    expect(storage.getItem('shelltron.aiPanel')).toBe('{}')
    expect(storage.length).toBe(2)
  })
})
