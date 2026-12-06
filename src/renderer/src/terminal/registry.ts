import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'

export const DEFAULT_FONT_SIZE = 14
export const MIN_FONT_SIZE = 8
export const MAX_FONT_SIZE = 32

const FONT_FAMILY =
  "'Cascadia Mono', 'Cascadia Code', Consolas, 'DejaVu Sans Mono', 'Ubuntu Mono', 'Liberation Mono', monospace"

export interface TerminalHandle {
  sessionId: string
  term: Terminal
  fit: FitAddon
  search: SearchAddon
  /** Persistent host element; moved between panes without recreating the terminal. */
  element: HTMLDivElement
  opened: boolean
  webgl: WebglAddon | null
  disposers: (() => void)[]
}

export interface TerminalCallbacks {
  onInput: (sessionId: string, data: string) => void
  onResize: (sessionId: string, cols: number, rows: number) => void
  onTitle: (sessionId: string, title: string) => void
  onFocus: (sessionId: string) => void
  /** Returns true when the key was handled by the app (copy/paste on Windows, restart). */
  onKey: (sessionId: string, event: KeyboardEvent) => boolean
  openLink: (url: string) => void
  copy: (text: string) => void
}

/**
 * Owns every xterm.js instance, outside Vue's reactivity. Terminals live as
 * long as their tab, even while hidden or moved between panes.
 */
export class TerminalRegistry {
  private readonly handles = new Map<string, TerminalHandle>()
  private fontSize = DEFAULT_FONT_SIZE
  private theme: ITheme = {}
  copyOnSelect = true

  constructor(private readonly callbacks: TerminalCallbacks) {}

  create(sessionId: string): TerminalHandle {
    const existing = this.handles.get(sessionId)
    if (existing) return existing

    const term = new Terminal({
      fontFamily: FONT_FAMILY,
      fontSize: this.fontSize,
      lineHeight: 1.15,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 10_000,
      allowProposedApi: true,
      macOptionIsMeta: true,
      rightClickSelectsWord: false,
      theme: this.theme
    })
    const fit = new FitAddon()
    const search = new SearchAddon()
    term.loadAddon(fit)
    term.loadAddon(search)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        // Ctrl/Cmd+click opens links, like most terminals, so a stray click doesn't.
        if (event.ctrlKey || event.metaKey) this.callbacks.openLink(uri)
      })
    )

    const element = document.createElement('div')
    element.className = 'terminal-host'

    const handle: TerminalHandle = {
      sessionId,
      term,
      fit,
      search,
      element,
      opened: false,
      webgl: null,
      disposers: []
    }

    const subs = [
      term.onData((data) => this.callbacks.onInput(sessionId, data)),
      term.onResize(({ cols, rows }) => this.callbacks.onResize(sessionId, cols, rows)),
      term.onTitleChange((title) => this.callbacks.onTitle(sessionId, title)),
      term.onSelectionChange(() => {
        if (this.copyOnSelect && term.hasSelection()) this.callbacks.copy(term.getSelection())
      })
    ]
    handle.disposers.push(() => subs.forEach((s) => s.dispose()))

    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      return !this.callbacks.onKey(sessionId, event)
    })

    // Right-click: copy the selection if there is one, else paste (Windows Terminal style).
    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault()
      if (term.hasSelection()) {
        this.callbacks.copy(term.getSelection())
        term.clearSelection()
      } else {
        void this.paste(sessionId)
      }
    }
    element.addEventListener('contextmenu', onContextMenu)
    const onFocusIn = (): void => this.callbacks.onFocus(sessionId)
    element.addEventListener('focusin', onFocusIn)
    handle.disposers.push(() => {
      element.removeEventListener('contextmenu', onContextMenu)
      element.removeEventListener('focusin', onFocusIn)
    })

    this.handles.set(sessionId, handle)
    return handle
  }

  get(sessionId: string): TerminalHandle | undefined {
    return this.handles.get(sessionId)
  }

  /** Moves the terminal's element into `container`, opening xterm on first attach. */
  attach(sessionId: string, container: HTMLElement): void {
    const handle = this.handles.get(sessionId)
    if (!handle) return
    if (handle.element.parentElement !== container) container.appendChild(handle.element)
    if (!handle.opened) {
      handle.term.open(handle.element)
      handle.opened = true
      this.enableWebgl(handle)
    }
    this.fit(sessionId)
  }

  private enableWebgl(handle: TerminalHandle): void {
    try {
      const webgl = new WebglAddon()
      webgl.onContextLoss(() => {
        webgl.dispose()
        handle.webgl = null
      })
      handle.term.loadAddon(webgl)
      handle.webgl = webgl
    } catch {
      // No WebGL (VMs, remote desktop): xterm falls back to its DOM renderer.
      handle.webgl = null
    }
  }

  fit(sessionId: string): void {
    const handle = this.handles.get(sessionId)
    if (!handle?.opened) return
    const { clientWidth, clientHeight } = handle.element
    if (clientWidth === 0 || clientHeight === 0) return // hidden
    try {
      handle.fit.fit()
    } catch {
      // Measuring can fail during teardown.
    }
  }

  write(sessionId: string, data: string): void {
    this.handles.get(sessionId)?.term.write(data)
  }

  focus(sessionId: string): void {
    this.handles.get(sessionId)?.term.focus()
  }

  copySelection(sessionId: string): boolean {
    const term = this.handles.get(sessionId)?.term
    if (!term?.hasSelection()) return false
    this.callbacks.copy(term.getSelection())
    term.clearSelection()
    return true
  }

  async paste(sessionId: string): Promise<void> {
    const result = await window.api.clipboard.readText()
    const term = this.handles.get(sessionId)?.term
    // term.paste applies bracketed paste and newline normalisation.
    if (result.ok && term && result.data.text) term.paste(result.data.text)
  }

  dispose(sessionId: string): void {
    const handle = this.handles.get(sessionId)
    if (!handle) return
    handle.disposers.forEach((fn) => fn())
    // Disposing the terminal also disposes its loaded addons (WebGL included).
    handle.term.dispose()
    handle.element.remove()
    this.handles.delete(sessionId)
  }

  setTheme(theme: ITheme): void {
    this.theme = theme
    for (const handle of this.handles.values()) handle.term.options.theme = theme
  }

  getFontSize(): number {
    return this.fontSize
  }

  setFontSize(size: number): void {
    this.fontSize = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size))
    for (const handle of this.handles.values()) {
      handle.term.options.fontSize = this.fontSize
      this.fit(handle.sessionId)
    }
  }

  /** Plain text of a terminal's buffer (used by tests and future "save output"). */
  bufferText(sessionId: string): string {
    const term = this.handles.get(sessionId)?.term
    if (!term) return ''
    const buffer = term.buffer.active
    const lines: string[] = []
    for (let i = 0; i < buffer.length; i++) {
      lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
    }
    return lines.join('\n').trimEnd()
  }
}
