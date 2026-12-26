import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import '@xterm/xterm/css/xterm.css'

import { DEFAULT_FONT_STACK, FONT_SIZE, LINE_HEIGHT, type TerminalOptions } from '../lib/appearance'

/**
 * Smallest gap beside the text. It matches the strip the fit addon keeps free
 * for the scrollbar on the right, so both sides can be equal.
 */
const SIDE_GAP = 14
const VERTICAL_GAP = 6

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
  private options: TerminalOptions = {
    fontFamily: DEFAULT_FONT_STACK,
    fontSize: FONT_SIZE.default,
    lineHeight: LINE_HEIGHT.default,
    letterSpacing: 0,
    cursorStyle: 'bar',
    cursorBlink: true
  }
  private theme: ITheme = {}
  copyOnSelect = true

  constructor(private readonly callbacks: TerminalCallbacks) {}

  create(sessionId: string): TerminalHandle {
    const existing = this.handles.get(sessionId)
    if (existing) return existing

    const term = new Terminal({
      ...this.options,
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
    element.style.backgroundColor = this.theme.background ?? ''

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
      if (handle.term.element) handle.term.element.style.padding = `${VERTICAL_GAP}px 0`
      this.enableWebgl(handle)
      // The renderer can apply a new grid size later than fit() (e.g. while hidden).
      const screen = handle.term.element?.querySelector('.xterm-screen')
      if (screen) {
        const observer = new ResizeObserver(() => this.centre(handle))
        observer.observe(screen)
        handle.disposers.push(() => observer.disconnect())
      }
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
      // Measure from the minimum gap; the previous one may include leftover space.
      if (handle.term.element) handle.term.element.style.paddingLeft = `${SIDE_GAP}px`
      handle.fit.fit()
    } catch {
      // Measuring can fail during teardown.
    }
    this.centre(handle)
  }

  /** Splits the width that whole columns can't fill evenly between left and right. */
  private centre(handle: TerminalHandle): void {
    const root = handle.term.element
    const screen = root?.querySelector<HTMLElement>('.xterm-screen')
    if (!root || !screen || handle.element.clientWidth === 0) return
    const spare = handle.element.clientWidth - screen.offsetWidth
    root.style.paddingLeft = `${Math.max(SIDE_GAP, Math.floor(spare / 2))}px`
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
    for (const handle of this.handles.values()) {
      handle.term.options.theme = theme
      // The gap around the text belongs to the terminal, not to the app behind it.
      handle.element.style.backgroundColor = theme.background ?? ''
    }
  }

  /** Applies font and cursor settings to every terminal, refitting only when metrics change. */
  setOptions(next: TerminalOptions): void {
    const prev = this.options
    this.options = { ...next }
    const metrics =
      prev.fontFamily !== next.fontFamily ||
      prev.fontSize !== next.fontSize ||
      prev.lineHeight !== next.lineHeight ||
      prev.letterSpacing !== next.letterSpacing
    for (const handle of this.handles.values()) {
      const opts = handle.term.options
      if (opts.fontFamily !== next.fontFamily) opts.fontFamily = next.fontFamily
      if (opts.fontSize !== next.fontSize) opts.fontSize = next.fontSize
      if (opts.lineHeight !== next.lineHeight) opts.lineHeight = next.lineHeight
      if (opts.letterSpacing !== next.letterSpacing) opts.letterSpacing = next.letterSpacing
      if (opts.cursorStyle !== next.cursorStyle) opts.cursorStyle = next.cursorStyle
      if (opts.cursorBlink !== next.cursorBlink) opts.cursorBlink = next.cursorBlink
      if (metrics) this.fit(handle.sessionId)
    }
  }

  getOptions(): TerminalOptions {
    return { ...this.options }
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
