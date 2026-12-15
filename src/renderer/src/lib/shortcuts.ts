/**
 * App-level keyboard shortcuts. Kept pure so it can be unit tested.
 *
 * Shortcuts use Ctrl+Shift (or Alt for pane focus) so plain Ctrl+letter keys
 * keep reaching the shell (Ctrl+C, Ctrl+D, Ctrl+R, Ctrl+W, ...).
 */

export type ShortcutAction =
  | { type: 'newTab' }
  | { type: 'closeTab' }
  | { type: 'nextTab' }
  | { type: 'prevTab' }
  | { type: 'splitRight' }
  | { type: 'splitDown' }
  | { type: 'newWindow' }
  | { type: 'newWorkspace' }
  | { type: 'selectWorkspace'; index: number }
  | { type: 'toggleSidebar' }
  | { type: 'find' }
  | { type: 'copy' }
  | { type: 'paste' }
  | { type: 'focusPane'; direction: 'left' | 'right' | 'up' | 'down' }
  | { type: 'zoom'; delta: 1 | -1 | 0 }
  | { type: 'palette' }
  | { type: 'saveSelection' }
  | { type: 'focusLibrary' }
  | { type: 'toggleRemotePanel' }
  | { type: 'quickConnect' }
  | { type: 'lock' }
  | { type: 'toggleAi' }
  | { type: 'settings' }
  | { type: 'toggleLog' }

export interface KeyLike {
  key: string
  code: string
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  metaKey: boolean
}

export const SHORTCUT_HELP: { keys: string; label: string }[] = [
  { keys: 'Ctrl+Shift+T', label: 'New tab' },
  { keys: 'Ctrl+Shift+W', label: 'Close tab' },
  { keys: 'Ctrl+Tab / Ctrl+Shift+Tab', label: 'Next / previous tab' },
  { keys: 'Ctrl+Shift+D', label: 'Split right' },
  { keys: 'Ctrl+Shift+E', label: 'Split down' },
  { keys: 'Alt+Arrow', label: 'Move focus between panes' },
  { keys: 'Ctrl+Shift+O', label: 'New workspace' },
  { keys: 'Ctrl+1 ... Ctrl+9', label: 'Switch workspace' },
  { keys: 'Ctrl+Shift+N', label: 'New window' },
  { keys: 'Ctrl+Shift+B', label: 'Toggle sidebar' },
  { keys: 'Ctrl+Shift+F', label: 'Find in terminal (Enter / Shift+Enter, F3 / Shift+F3)' },
  { keys: 'Ctrl+Shift+G', label: 'Start / stop logging this terminal to a file' },
  { keys: 'Ctrl+Shift+C / Ctrl+Shift+V', label: 'Copy / paste' },
  { keys: 'Ctrl+= / Ctrl+- / Ctrl+0', label: 'Zoom in / out / reset' },
  { keys: 'Ctrl+Shift+P', label: 'Command palette (search the library)' },
  { keys: 'Ctrl+Shift+L', label: 'Search the library in the sidebar' },
  { keys: 'Ctrl+Shift+S', label: 'Save selection (or a new item) to the library' },
  { keys: 'Ctrl+Shift+R', label: 'Connect to a server (SSH quick connect)' },
  { keys: 'Ctrl+Shift+U', label: 'Files (SFTP) and tunnels of the SSH tab' },
  { keys: 'Ctrl+Shift+K', label: 'Lock the library (with a master password)' },
  { keys: 'Ctrl+Shift+A', label: 'AI assistant' },
  { keys: 'Ctrl+,', label: 'Settings (themes, fonts, cursor)' }
]

export function matchShortcut(e: KeyLike): ShortcutAction | null {
  const ctrl = e.ctrlKey || e.metaKey
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key

  if (ctrl && !e.altKey && e.code === 'Tab') {
    return e.shiftKey ? { type: 'prevTab' } : { type: 'nextTab' }
  }

  if (ctrl && e.shiftKey && !e.altKey) {
    switch (e.code) {
      case 'KeyT':
        return { type: 'newTab' }
      case 'KeyW':
        return { type: 'closeTab' }
      case 'KeyD':
        return { type: 'splitRight' }
      case 'KeyE':
        return { type: 'splitDown' }
      case 'KeyN':
        return { type: 'newWindow' }
      case 'KeyO':
        return { type: 'newWorkspace' }
      case 'KeyB':
        return { type: 'toggleSidebar' }
      case 'KeyF':
        return { type: 'find' }
      case 'KeyC':
        return { type: 'copy' }
      case 'KeyV':
        return { type: 'paste' }
      case 'KeyP':
        return { type: 'palette' }
      case 'KeyS':
        return { type: 'saveSelection' }
      case 'KeyL':
        return { type: 'focusLibrary' }
      case 'KeyU':
        return { type: 'toggleRemotePanel' }
      case 'KeyR':
        return { type: 'quickConnect' }
      case 'KeyK':
        return { type: 'lock' }
      case 'KeyA':
        return { type: 'toggleAi' }
      case 'KeyG':
        return { type: 'toggleLog' }
    }
  }

  if (ctrl && !e.shiftKey && !e.altKey) {
    const digit = /^Digit([1-9])$/.exec(e.code)
    if (digit) return { type: 'selectWorkspace', index: Number(digit[1]) - 1 }
    if (key === '=' || key === '+' || e.code === 'NumpadAdd') return { type: 'zoom', delta: 1 }
    if (key === '-' || e.code === 'NumpadSubtract') return { type: 'zoom', delta: -1 }
    if (key === '0' || e.code === 'Numpad0') return { type: 'zoom', delta: 0 }
    if (e.code === 'Comma') return { type: 'settings' }
  }
  // Ctrl+Shift+= on US layouts produces '+'.
  if (ctrl && e.shiftKey && !e.altKey && (key === '+' || e.code === 'Equal')) {
    return { type: 'zoom', delta: 1 }
  }

  if (e.altKey && !ctrl && !e.shiftKey) {
    switch (e.key) {
      case 'ArrowLeft':
        return { type: 'focusPane', direction: 'left' }
      case 'ArrowRight':
        return { type: 'focusPane', direction: 'right' }
      case 'ArrowUp':
        return { type: 'focusPane', direction: 'up' }
      case 'ArrowDown':
        return { type: 'focusPane', direction: 'down' }
    }
  }

  return null
}
