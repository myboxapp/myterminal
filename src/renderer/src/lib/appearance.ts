/**
 * Appearance settings (app theme, terminal colour scheme, fonts, cursor).
 * Pure: no DOM, Vue or xterm imports, so it is unit tested and shared with
 * the node tsconfig. The settings store applies the result to the page.
 */

/** The colours xterm.js needs (a subset of its ITheme, all #rrggbb). */
export interface TerminalColors {
  background: string
  foreground: string
  cursor: string
  cursorAccent: string
  selectionBackground: string
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

export const COLOR_KEYS = [
  'background',
  'foreground',
  'cursor',
  'cursorAccent',
  'selectionBackground',
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite'
] as const satisfies readonly (keyof TerminalColors)[]

export const ANSI_KEYS = COLOR_KEYS.slice(5)

export interface TerminalScheme {
  id: string
  name: string
  colors: TerminalColors
}

/** Builds a scheme; cursorAccent defaults to the background. */
function scheme(
  id: string,
  name: string,
  base: { background: string; foreground: string; cursor: string; selection: string },
  ansi: string[]
): TerminalScheme {
  const [
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack,
    brightRed,
    brightGreen,
    brightYellow,
    brightBlue,
    brightMagenta,
    brightCyan,
    brightWhite
  ] = ansi as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string
  ]
  return {
    id,
    name,
    colors: {
      background: base.background,
      foreground: base.foreground,
      cursor: base.cursor,
      cursorAccent: base.background,
      selectionBackground: base.selection,
      black,
      red,
      green,
      yellow,
      blue,
      magenta,
      cyan,
      white,
      brightBlack,
      brightRed,
      brightGreen,
      brightYellow,
      brightBlue,
      brightMagenta,
      brightCyan,
      brightWhite
    }
  }
}

// prettier-ignore
export const TERMINAL_SCHEMES: TerminalScheme[] = [
  scheme('shelltron-dark', 'Shelltron Dark',
    { background: '#1b1d23', foreground: '#e4e6eb', cursor: '#5b9dff', selection: '#3a4a66' },
    ['#2c2f38', '#f2555a', '#4cc38a', '#f2b84b', '#5b9dff', '#c58af9', '#4fc8d9', '#d0d3da',
     '#5c6170', '#ff7a7e', '#6fdca7', '#ffd27a', '#82b5ff', '#dcb0ff', '#7ee0ec', '#ffffff']),
  scheme('shelltron-light', 'Shelltron Light',
    { background: '#fbfbfc', foreground: '#24262c', cursor: '#2f6fdb', selection: '#c9dcfb' },
    ['#24262c', '#c8303a', '#1f8a55', '#a86f00', '#2f6fdb', '#8c4fd1', '#13808f', '#c4c7cf',
     '#6b7080', '#e0464f', '#27a567', '#c48a10', '#4a86ef', '#a56be6', '#1a9cad', '#ffffff']),
  scheme('one-dark', 'One Dark',
    { background: '#282c34', foreground: '#abb2bf', cursor: '#528bff', selection: '#3e4451' },
    ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#abb2bf',
     '#5c6370', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#ffffff']),
  scheme('dracula', 'Dracula',
    { background: '#282a36', foreground: '#f8f8f2', cursor: '#f8f8f2', selection: '#44475a' },
    ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2',
     '#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff']),
  scheme('nord', 'Nord',
    { background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', selection: '#434c5e' },
    ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0',
     '#4c566a', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4']),
  scheme('tokyo-night', 'Tokyo Night',
    { background: '#1a1b26', foreground: '#c0caf5', cursor: '#c0caf5', selection: '#283457' },
    ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6',
     '#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5']),
  scheme('gruvbox-dark', 'Gruvbox Dark',
    { background: '#282828', foreground: '#ebdbb2', cursor: '#ebdbb2', selection: '#504945' },
    ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984',
     '#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2']),
  scheme('gruvbox-light', 'Gruvbox Light',
    { background: '#fbf1c7', foreground: '#3c3836', cursor: '#3c3836', selection: '#d5c4a1' },
    ['#fbf1c7', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#7c6f64',
     '#928374', '#9d0006', '#79740e', '#b57614', '#076678', '#8f3f71', '#427b58', '#3c3836']),
  scheme('solarized-dark', 'Solarized Dark',
    { background: '#002b36', foreground: '#839496', cursor: '#93a1a1', selection: '#073642' },
    ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5',
     '#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3']),
  scheme('solarized-light', 'Solarized Light',
    { background: '#fdf6e3', foreground: '#657b83', cursor: '#586e75', selection: '#eee8d5' },
    ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5',
     '#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3']),
  scheme('monokai', 'Monokai',
    { background: '#272822', foreground: '#f8f8f2', cursor: '#f8f8f0', selection: '#49483e' },
    ['#272822', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f8f8f2',
     '#75715e', '#f92672', '#a6e22e', '#f4bf75', '#66d9ef', '#ae81ff', '#a1efe4', '#f9f8f5'])
]

/** Scheme ids saved while the app was called ShellCraft. */
const RENAMED_SCHEMES: Record<string, string> = {
  'shellcraft-dark': 'shelltron-dark',
  'shellcraft-light': 'shelltron-light'
}

export function findScheme(id: string): TerminalScheme | undefined {
  return TERMINAL_SCHEMES.find((s) => s.id === id)
}

const DARK_SCHEME = TERMINAL_SCHEMES[0]!
const LIGHT_SCHEME = TERMINAL_SCHEMES[1]!

// ---- settings -----------------------------------------------------------------

/** 'terminal' paints the app with the terminal scheme's colours. */
export type UiTheme = 'system' | 'dark' | 'light' | 'terminal'
export type CursorStyle = 'bar' | 'block' | 'underline'

export interface AppearanceSettings {
  uiTheme: UiTheme
  /** Base UI text size in px; the sidebar, panels, tab bars and dialogs scale with it. */
  uiFontSize: number
  /** 'auto' follows the app's light/dark mode, 'custom' uses customScheme, else a scheme id. */
  terminalScheme: string
  customScheme: TerminalColors
  /** Empty means the built-in monospace stack. */
  fontFamily: string
  fontSize: number
  lineHeight: number
  letterSpacing: number
  cursorStyle: CursorStyle
  cursorBlink: boolean
}

export const UI_FONT_SIZE = { min: 11, max: 18, default: 13 }
export const FONT_SIZE = { min: 8, max: 32, default: 14 }
export const LINE_HEIGHT = { min: 1, max: 2, default: 1.15 }
export const LETTER_SPACING = { min: 0, max: 5, default: 0 }

export const DEFAULT_FONT_STACK =
  "'Cascadia Mono', 'Cascadia Code', Consolas, 'DejaVu Sans Mono', 'Ubuntu Mono', 'Liberation Mono', monospace"

/** Common monospace fonts, offered as suggestions (only installed ones are shown). */
export const FONT_SUGGESTIONS = [
  'Cascadia Mono',
  'Cascadia Code',
  'Consolas',
  'JetBrains Mono',
  'Fira Code',
  'Fira Mono',
  'Source Code Pro',
  'Hack',
  'IBM Plex Mono',
  'Iosevka',
  'Roboto Mono',
  'Ubuntu Mono',
  'DejaVu Sans Mono',
  'Liberation Mono',
  'Noto Sans Mono',
  'Courier New',
  'Lucida Console',
  'MesloLGS NF',
  'CaskaydiaCove Nerd Font',
  'JetBrainsMono Nerd Font'
]

export function defaultAppearance(): AppearanceSettings {
  return {
    uiTheme: 'dark',
    uiFontSize: UI_FONT_SIZE.default,
    terminalScheme: 'auto',
    customScheme: { ...DARK_SCHEME.colors },
    fontFamily: '',
    fontSize: FONT_SIZE.default,
    lineHeight: LINE_HEIGHT.default,
    letterSpacing: LETTER_SPACING.default,
    cursorStyle: 'bar',
    cursorBlink: true
  }
}

const HEX = /^#[0-9a-f]{6}$/i
const UI_THEMES: UiTheme[] = ['system', 'dark', 'light', 'terminal']
const CURSORS: CursorStyle[] = ['bar', 'block', 'underline']

function clamp(value: unknown, range: { min: number; max: number; default: number }): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return range.default
  return Math.min(range.max, Math.max(range.min, n))
}

/** Accepts #rgb and #rrggbb (any case); returns lower-case #rrggbb or null. */
export function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const v = value.trim()
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(v)
  if (short)
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase()
  return HEX.test(v) ? v.toLowerCase() : null
}

function normalizeColors(raw: unknown, fallback: TerminalColors): TerminalColors {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out = { ...fallback }
  for (const key of COLOR_KEYS) out[key] = normalizeHex(src[key]) ?? fallback[key]
  return out
}

/** Makes any stored value safe to use: unknown keys dropped, numbers clamped, colours checked. */
export function normalizeAppearance(raw: unknown): AppearanceSettings {
  const d = defaultAppearance()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as Record<string, unknown>
  const saved = typeof r['terminalScheme'] === 'string' ? r['terminalScheme'] : ''
  const id = RENAMED_SCHEMES[saved] ?? saved
  const scheme =
    id === 'auto' || id === 'custom' || findScheme(id) !== undefined ? id : d.terminalScheme
  const family =
    typeof r['fontFamily'] === 'string'
      ? r['fontFamily']
          .replace(/[;{}<>\\]/g, '')
          .trim()
          .slice(0, 120)
      : ''
  return {
    uiTheme: UI_THEMES.includes(r['uiTheme'] as UiTheme) ? (r['uiTheme'] as UiTheme) : d.uiTheme,
    uiFontSize: Math.round(clamp(r['uiFontSize'], UI_FONT_SIZE)),
    terminalScheme: scheme,
    customScheme: normalizeColors(r['customScheme'], d.customScheme),
    fontFamily: family,
    fontSize: Math.round(clamp(r['fontSize'], FONT_SIZE)),
    lineHeight: Math.round(clamp(r['lineHeight'], LINE_HEIGHT) * 100) / 100,
    letterSpacing: Math.round(clamp(r['letterSpacing'], LETTER_SPACING)),
    cursorStyle: CURSORS.includes(r['cursorStyle'] as CursorStyle)
      ? (r['cursorStyle'] as CursorStyle)
      : d.cursorStyle,
    cursorBlink: typeof r['cursorBlink'] === 'boolean' ? r['cursorBlink'] : d.cursorBlink
  }
}

export const APPEARANCE_KEY = 'shelltron.appearance'
/** Saved by earlier versions (status bar toggle and Ctrl+=/-). */
export const LEGACY_THEME_KEY = 'shelltron.theme'
export const LEGACY_FONT_KEY = 'shelltron.fontSize'

/** Minimal Storage surface, so tests can pass a Map-backed fake. */
export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export function loadAppearance(storage: KeyValueStorage): AppearanceSettings {
  const saved = storage.getItem(APPEARANCE_KEY)
  if (saved) {
    try {
      return normalizeAppearance(JSON.parse(saved))
    } catch {
      // Corrupt value: fall through to the defaults.
    }
  }
  // First run of this version: carry over the old theme toggle and zoom.
  const legacy: Record<string, unknown> = {}
  const theme = storage.getItem(LEGACY_THEME_KEY)
  if (theme === 'light' || theme === 'dark') legacy['uiTheme'] = theme
  const font = Number(storage.getItem(LEGACY_FONT_KEY))
  if (font) legacy['fontSize'] = font
  return normalizeAppearance(legacy)
}

export function saveAppearance(storage: KeyValueStorage, settings: AppearanceSettings): void {
  storage.setItem(APPEARANCE_KEY, JSON.stringify(settings))
}

// ---- resolving ----------------------------------------------------------------

/** Relative luminance (0 black .. 1 white) of a #rrggbb colour. */
export function luminance(hex: string): number {
  const v = normalizeHex(hex) ?? '#000000'
  const channel = (i: number): number => {
    const c = parseInt(v.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

export function isLight(hex: string): boolean {
  return luminance(hex) > 0.4
}

/** The terminal colours to use, given the app's resolved light/dark mode. */
export function resolveScheme(
  settings: AppearanceSettings,
  mode: 'dark' | 'light'
): TerminalColors {
  if (settings.terminalScheme === 'custom') return settings.customScheme
  const chosen = findScheme(settings.terminalScheme)
  if (chosen) return chosen.colors
  return mode === 'light' ? LIGHT_SCHEME.colors : DARK_SCHEME.colors
}

/** Light or dark for the app UI. */
export function resolveUiMode(settings: AppearanceSettings, systemDark: boolean): 'dark' | 'light' {
  switch (settings.uiTheme) {
    case 'dark':
    case 'light':
      return settings.uiTheme
    case 'system':
      return systemDark ? 'dark' : 'light'
    case 'terminal': {
      // 'auto' scheme follows the system here, else the scheme decides.
      const colors = resolveScheme(settings, systemDark ? 'dark' : 'light')
      return isLight(colors.background) ? 'light' : 'dark'
    }
  }
}

/**
 * CSS custom properties that paint the app with a terminal scheme
 * ('terminal' app theme). Uses color-mix so borders and muted text keep contrast.
 */
export function uiVarsFromScheme(c: TerminalColors): Record<string, string> {
  const light = isLight(c.background)
  const shade = '#000000'
  return {
    '--bg': c.background,
    '--bg-app': `color-mix(in srgb, ${c.background} ${light ? 90 : 82}%, ${shade})`,
    '--bg-sidebar': `color-mix(in srgb, ${c.background} ${light ? 95 : 90}%, ${shade})`,
    '--border': `color-mix(in srgb, ${c.foreground} 16%, ${c.background})`,
    '--hover': `color-mix(in srgb, ${c.foreground} 8%, transparent)`,
    '--text': c.foreground,
    '--text-muted': `color-mix(in srgb, ${c.foreground} 62%, ${c.background})`,
    '--accent': c.blue,
    '--accent-soft': `color-mix(in srgb, ${c.blue} 16%, transparent)`,
    '--ok': c.green,
    '--warn': c.yellow,
    '--danger': c.red
  }
}

export const UI_VAR_NAMES = Object.keys(uiVarsFromScheme(DARK_SCHEME.colors))

/** The fontFamily xterm gets: the chosen font first, the built-in stack as fallback. */
export function fontStack(family: string): string {
  const name = family.trim()
  if (!name) return DEFAULT_FONT_STACK
  const quoted = /^['"].*['"]$/.test(name) || !/\s/.test(name) ? name : `'${name}'`
  return `${quoted}, ${DEFAULT_FONT_STACK}`
}

/** Options for every xterm instance. */
export interface TerminalOptions {
  fontFamily: string
  fontSize: number
  lineHeight: number
  letterSpacing: number
  cursorStyle: CursorStyle
  cursorBlink: boolean
}

export function terminalOptions(settings: AppearanceSettings): TerminalOptions {
  return {
    fontFamily: fontStack(settings.fontFamily),
    fontSize: settings.fontSize,
    lineHeight: settings.lineHeight,
    letterSpacing: settings.letterSpacing,
    cursorStyle: settings.cursorStyle,
    cursorBlink: settings.cursorBlink
  }
}
