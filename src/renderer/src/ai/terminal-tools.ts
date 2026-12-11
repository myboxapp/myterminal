import { allPanes } from '@shared/layout'
import type { toolArgSchemas, TerminalToolName } from '@shared/ai'
import { bufferLines, clip, keySequence } from '../lib/ai-text'
import type { z } from 'zod'
import type { useWorkspaceStore } from '../stores/workspaces'

/**
 * The terminal tools, run in the window that owns the terminals: it has the
 * real screen contents (xterm buffers) and sends input exactly as typing would.
 */

type Workspaces = ReturnType<typeof useWorkspaceStore>
export type ToolArgs<T extends TerminalToolName> = z.infer<(typeof toolArgSchemas)[T]>

export interface ToolOutcome {
  text: string
  isError: boolean
}

const ok = (text: string): ToolOutcome => ({ text, isError: false })
const fail = (text: string): ToolOutcome => ({ text, isError: true })

/** Resolves after output has been quiet for `idleMs` (or `timeoutMs` passed). */
function waitForQuiet(
  sessionId: string,
  idleMs: number,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<'quiet' | 'timeout' | 'aborted'> {
  return new Promise((resolve) => {
    let idleTimer: ReturnType<typeof setTimeout>
    const done = (result: 'quiet' | 'timeout' | 'aborted'): void => {
      clearTimeout(idleTimer)
      clearTimeout(limit)
      unsubscribe()
      signal?.removeEventListener('abort', onAbort)
      resolve(result)
    }
    const onAbort = (): void => done('aborted')
    const arm = (): void => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => done('quiet'), idleMs)
    }
    const unsubscribe = window.api.pty.onData((event) => {
      if (event.sessionId === sessionId) arm()
    })
    const limit = setTimeout(() => done('timeout'), timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    arm()
  })
}

export function describeTerminal(store: Workspaces, sessionId: string): string {
  const tab = store.tabBySession(sessionId)
  if (!tab) return sessionId
  return tab.ssh ? `${tab.title} (SSH)` : tab.title
}

export class TerminalTools {
  constructor(private readonly store: Workspaces) {}

  private terminal(
    id: string
  ): { term: NonNullable<ReturnType<Workspaces['registry']['get']>>['term'] } | ToolOutcome {
    const tab = this.store.tabBySession(id)
    const handle = this.store.registry.get(id)
    if (!tab || !handle)
      return fail(`No terminal with id ${id}. Call list_terminals for the current ids.`)
    if (tab.status !== 'running') {
      return fail(`Terminal "${tab.title}" is not running (${tab.status}).`)
    }
    return { term: handle.term }
  }

  list(): ToolOutcome {
    const active = this.store.activeTab?.sessionId
    const terminals = this.store.workspaces.flatMap((ws) =>
      allPanes(ws.root).flatMap((pane) =>
        pane.tabs.map((tab) => ({
          id: tab.sessionId,
          title: tab.title,
          type: tab.ssh ? 'ssh' : 'local',
          ...(tab.ssh
            ? {}
            : { shell: this.store.profiles.find((p) => p.id === tab.profileId)?.name ?? null }),
          status: tab.status,
          workspace: ws.name,
          active: tab.sessionId === active,
          visible: ws.id === this.store.activeWorkspaceId && pane.activeTabId === tab.id
        }))
      )
    )
    return ok(
      JSON.stringify(
        { terminals, shells_for_open_terminal: this.store.profiles.map((p) => p.name) },
        null,
        2
      )
    )
  }

  read(args: ToolArgs<'read_terminal'>): ToolOutcome {
    const found = this.terminal(args.terminal_id)
    if ('isError' in found) return found
    const buffer = found.term.buffer.active
    const last = buffer.baseY + buffer.cursorY
    const count = args.lines ?? 80
    const text = bufferLines(buffer, last - count + 1, last)
    const note =
      buffer.type === 'alternate' ? '[A full-screen program is running in this terminal.]\n' : ''
    return ok(note + clip(text))
  }

  async run(args: ToolArgs<'run_command'>, signal?: AbortSignal): Promise<ToolOutcome> {
    const found = this.terminal(args.terminal_id)
    if ('isError' in found) return found
    const { term } = found
    if (term.buffer.active.type === 'alternate') {
      return fail(
        'A full-screen program is running in this terminal. Use read_terminal and send_input instead, or open_terminal for a new one.'
      )
    }
    const start = term.buffer.active.baseY + term.buffer.active.cursorY
    const marker = term.registerMarker(0)
    term.paste(args.command.replace(/\r?\n$/, ''))
    window.api.pty.write(args.terminal_id, '\r')
    const timeout = (args.timeout_seconds ?? 30) * 1000
    const result = await waitForQuiet(args.terminal_id, 1_200, timeout, signal)
    const buffer = term.buffer.active
    const from = marker && !marker.isDisposed ? marker.line : start
    marker?.dispose()
    const text = bufferLines(buffer, from, buffer.baseY + buffer.cursorY)
    const notes: string[] = []
    if (result === 'timeout') {
      notes.push(
        `[Output had not settled after ${timeout / 1000}s; the command may still be running. Use read_terminal to check, or send_input with Ctrl+C to stop it.]`
      )
    }
    if (result === 'aborted') notes.push('[Stopped waiting: the user stopped the request.]')
    if (buffer.type === 'alternate') notes.push('[A full-screen program is now running.]')
    return ok([clip(text), ...notes].join('\n'))
  }

  async send(args: ToolArgs<'send_input'>, signal?: AbortSignal): Promise<ToolOutcome> {
    const found = this.terminal(args.terminal_id)
    if ('isError' in found) return found
    if (!args.text && !args.keys?.length) return fail('Give text, keys, or both.')
    const data = (args.text ?? '') + keySequence(args.keys ?? [])
    window.api.pty.write(args.terminal_id, data)
    await waitForQuiet(args.terminal_id, 700, 5_000, signal)
    return this.read({ terminal_id: args.terminal_id, lines: 40 })
  }

  async open(args: ToolArgs<'open_terminal'>): Promise<ToolOutcome> {
    const wanted = args.profile?.toLowerCase()
    const profile = wanted
      ? this.store.profiles.find(
          (p) => p.name.toLowerCase() === wanted || p.id.toLowerCase() === wanted
        )
      : undefined
    if (wanted && !profile) {
      return fail(
        `No shell named "${args.profile}". Available: ${this.store.profiles.map((p) => p.name).join(', ')}`
      )
    }
    const sessionId = this.store.newTab(undefined, profile?.id ?? null)
    if (!sessionId) return fail('Could not open a terminal.')
    // Wait for the shell to start and draw its prompt.
    for (let i = 0; i < 50; i++) {
      const tab = this.store.tabBySession(sessionId)
      if (tab?.status === 'running') break
      if (tab?.status === 'exited') return fail('The shell exited right away.')
      await new Promise((r) => setTimeout(r, 100))
    }
    await waitForQuiet(sessionId, 500, 4_000)
    return ok(JSON.stringify({ id: sessionId, title: this.store.tabBySession(sessionId)?.title }))
  }
}
