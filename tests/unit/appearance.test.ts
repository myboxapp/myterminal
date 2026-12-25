import { describe, expect, it } from 'vitest'
import {
  APPEARANCE_KEY,
  COLOR_KEYS,
  DEFAULT_FONT_STACK,
  LEGACY_FONT_KEY,
  LEGACY_THEME_KEY,
  TERMINAL_SCHEMES,
  UI_VAR_NAMES,
  defaultAppearance,
  findScheme,
  fontStack,
  isLight,
  loadAppearance,
  normalizeAppearance,
  normalizeHex,
  resolveScheme,
  resolveUiMode,
  saveAppearance,
  terminalOptions,
  uiVarsFromScheme,
  type KeyValueStorage
} from '../../src/renderer/src/lib/appearance'
import { matchShortcut } from '../../src/renderer/src/lib/shortcuts'

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & {
  data: Map<string, string>
} {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v)
  }
}

describe('terminal schemes', () => {
  it('have unique ids and complete, valid colours', () => {
    const ids = TERMINAL_SCHEMES.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('shelltron-dark')
    expect(ids).toContain('shelltron-light')
    for (const s of TERMINAL_SCHEMES) {
      for (const key of COLOR_KEYS)
        expect(s.colors[key], `${s.id}.${key}`).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  it('classifies light and dark backgrounds', () => {
    expect(isLight(findScheme('shelltron-light')!.colors.background)).toBe(true)
    expect(isLight(findScheme('solarized-light')!.colors.background)).toBe(true)
    expect(isLight(findScheme('dracula')!.colors.background)).toBe(false)
    expect(isLight(findScheme('nord')!.colors.background)).toBe(false)
  })
})

describe('normalizeAppearance', () => {
  it('returns defaults for junk', () => {
    expect(normalizeAppearance(null)).toEqual(defaultAppearance())
    expect(normalizeAppearance('x')).toEqual(defaultAppearance())
  })

  it('clamps numbers and rejects unknown values', () => {
    const a = normalizeAppearance({
      uiTheme: 'neon',
      uiFontSize: 99,
      terminalScheme: 'no-such-scheme',
      fontSize: 2,
      lineHeight: 1.234,
      letterSpacing: -4,
      cursorStyle: 'beam',
      cursorBlink: 'yes',
      extra: 1
    })
    expect(a.uiTheme).toBe('dark')
    expect(a.uiFontSize).toBe(18)
    expect(a.terminalScheme).toBe('auto')
    expect(a.fontSize).toBe(8)
    expect(a.lineHeight).toBe(1.23)
    expect(a.letterSpacing).toBe(0)
    expect(a.cursorStyle).toBe('bar')
    expect(a.cursorBlink).toBe(true)
    expect(a).not.toHaveProperty('extra')
  })

  it('keeps valid custom colours and replaces bad ones', () => {
    const a = normalizeAppearance({
      terminalScheme: 'custom',
      customScheme: { background: '#ABC', foreground: 'red', red: '#112233' }
    })
    expect(a.terminalScheme).toBe('custom')
    expect(a.customScheme.background).toBe('#aabbcc')
    expect(a.customScheme.foreground).toBe(defaultAppearance().customScheme.foreground)
    expect(a.customScheme.red).toBe('#112233')
  })

  it('strips characters that could break out of a CSS font list', () => {
    expect(normalizeAppearance({ fontFamily: '  Fira Code; } body { ' }).fontFamily).toBe(
      'Fira Code  body'
    )
  })
})

describe('normalizeHex', () => {
  it('expands short colours and rejects others', () => {
    expect(normalizeHex('#FfF')).toBe('#ffffff')
    expect(normalizeHex('#123456')).toBe('#123456')
    expect(normalizeHex('#12345')).toBeNull()
    expect(normalizeHex('rgb(0,0,0)')).toBeNull()
    expect(normalizeHex(5)).toBeNull()
  })
})

describe('load and save', () => {
  it('round-trips through storage', () => {
    const storage = memoryStorage()
    const a = { ...defaultAppearance(), terminalScheme: 'nord', fontSize: 18 }
    saveAppearance(storage, a)
    expect(JSON.parse(storage.data.get(APPEARANCE_KEY)!)).toEqual(a)
    expect(loadAppearance(storage)).toEqual(a)
  })

  it('carries over the old theme toggle and zoom level', () => {
    const storage = memoryStorage({ [LEGACY_THEME_KEY]: 'light', [LEGACY_FONT_KEY]: '17' })
    const a = loadAppearance(storage)
    expect(a.uiTheme).toBe('light')
    expect(a.fontSize).toBe(17)
  })

  it('prefers saved settings over the old keys and survives corrupt JSON', () => {
    const storage = memoryStorage({
      [APPEARANCE_KEY]: JSON.stringify({ uiTheme: 'system' }),
      [LEGACY_THEME_KEY]: 'light'
    })
    expect(loadAppearance(storage).uiTheme).toBe('system')
    storage.setItem(APPEARANCE_KEY, '{not json')
    expect(loadAppearance(storage).uiTheme).toBe('light')
  })
})

describe('resolving', () => {
  const base = defaultAppearance()

  it('follows the system for the system theme', () => {
    expect(resolveUiMode({ ...base, uiTheme: 'system' }, true)).toBe('dark')
    expect(resolveUiMode({ ...base, uiTheme: 'system' }, false)).toBe('light')
    expect(resolveUiMode({ ...base, uiTheme: 'light' }, true)).toBe('light')
  })

  it('derives light/dark from the scheme for the terminal theme', () => {
    const t = { ...base, uiTheme: 'terminal' as const }
    expect(resolveUiMode({ ...t, terminalScheme: 'solarized-light' }, true)).toBe('light')
    expect(resolveUiMode({ ...t, terminalScheme: 'dracula' }, false)).toBe('dark')
    expect(resolveUiMode({ ...t, terminalScheme: 'auto' }, false)).toBe('light')
  })

  it('picks the scheme: auto follows the mode, custom uses custom colours', () => {
    expect(resolveScheme(base, 'dark')).toEqual(findScheme('shelltron-dark')!.colors)
    expect(resolveScheme(base, 'light')).toEqual(findScheme('shelltron-light')!.colors)
    expect(resolveScheme({ ...base, terminalScheme: 'nord' }, 'light')).toEqual(
      findScheme('nord')!.colors
    )
    const custom = { ...base.customScheme, background: '#101010' }
    expect(
      resolveScheme({ ...base, terminalScheme: 'custom', customScheme: custom }, 'dark').background
    ).toBe('#101010')
  })

  it('maps a scheme onto every app colour variable', () => {
    const vars = uiVarsFromScheme(findScheme('dracula')!.colors)
    expect(Object.keys(vars).sort()).toEqual([...UI_VAR_NAMES].sort())
    expect(vars['--bg']).toBe('#282a36')
    expect(vars['--accent']).toBe('#bd93f9')
    expect(vars['--danger']).toBe('#ff5555')
  })

  it('builds the font stack with the default as fallback', () => {
    expect(fontStack('')).toBe(DEFAULT_FONT_STACK)
    expect(fontStack('Fira Code')).toBe(`'Fira Code', ${DEFAULT_FONT_STACK}`)
    expect(fontStack('Hack')).toBe(`Hack, ${DEFAULT_FONT_STACK}`)
    expect(fontStack('"My Font"')).toBe(`"My Font", ${DEFAULT_FONT_STACK}`)
  })

  it('turns settings into xterm options', () => {
    expect(
      terminalOptions({ ...base, fontFamily: 'Hack', cursorStyle: 'block', cursorBlink: false })
    ).toEqual({
      fontFamily: `Hack, ${DEFAULT_FONT_STACK}`,
      fontSize: 14,
      lineHeight: 1.15,
      letterSpacing: 0,
      cursorStyle: 'block',
      cursorBlink: false
    })
  })
})

describe('settings shortcut', () => {
  it('keeps a built-in scheme saved under the old app name', () => {
    expect(normalizeAppearance({ terminalScheme: 'shellcraft-light' }).terminalScheme).toBe(
      'shelltron-light'
    )
    expect(normalizeAppearance({ terminalScheme: 'nope' }).terminalScheme).toBe('auto')
  })

  it('opens with Ctrl+,', () => {
    expect(
      matchShortcut({
        key: ',',
        code: 'Comma',
        ctrlKey: true,
        shiftKey: false,
        altKey: false,
        metaKey: false
      })
    ).toEqual({ type: 'settings' })
  })
})
