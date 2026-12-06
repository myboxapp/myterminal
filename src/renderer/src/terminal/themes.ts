import type { ITheme } from '@xterm/xterm'

export type ThemeName = 'dark' | 'light'

export const terminalThemes: Record<ThemeName, ITheme> = {
  dark: {
    background: '#1b1d23',
    foreground: '#e4e6eb',
    cursor: '#5b9dff',
    cursorAccent: '#1b1d23',
    selectionBackground: '#3a4a66',
    black: '#2c2f38',
    red: '#f2555a',
    green: '#4cc38a',
    yellow: '#f2b84b',
    blue: '#5b9dff',
    magenta: '#c58af9',
    cyan: '#4fc8d9',
    white: '#d0d3da',
    brightBlack: '#5c6170',
    brightRed: '#ff7a7e',
    brightGreen: '#6fdca7',
    brightYellow: '#ffd27a',
    brightBlue: '#82b5ff',
    brightMagenta: '#dcb0ff',
    brightCyan: '#7ee0ec',
    brightWhite: '#ffffff'
  },
  light: {
    background: '#fbfbfc',
    foreground: '#24262c',
    cursor: '#2f6fdb',
    cursorAccent: '#fbfbfc',
    selectionBackground: '#c9dcfb',
    black: '#24262c',
    red: '#c8303a',
    green: '#1f8a55',
    yellow: '#a86f00',
    blue: '#2f6fdb',
    magenta: '#8c4fd1',
    cyan: '#13808f',
    white: '#c4c7cf',
    brightBlack: '#6b7080',
    brightRed: '#e0464f',
    brightGreen: '#27a567',
    brightYellow: '#c48a10',
    brightBlue: '#4a86ef',
    brightMagenta: '#a56be6',
    brightCyan: '#1a9cad',
    brightWhite: '#ffffff'
  }
}
