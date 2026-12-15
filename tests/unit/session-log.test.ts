import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PlainTextLogFilter,
  defaultLogSettings,
  logFileName,
  logFileStem,
  logSettingsSchema
} from '@shared/logging'
import { LOG_FLUSH_BYTES, LOG_FLUSH_MS, SessionLogger } from '../../src/main/logging/session-log'

describe('PlainTextLogFilter', () => {
  it('strips colours, OSC titles and charset switches', () => {
    const f = new PlainTextLogFilter()
    const out = f.feed('\x1b]0;user@host: ~\x07\x1b[1;32muser\x1b[0m:\x1b(B~$ ls\r\n')
    expect(out).toBe('user:~$ ls\n')
  })

  it('handles escape sequences split across chunks', () => {
    const f = new PlainTextLogFilter()
    expect(f.feed('red: \x1b[3')).toBe('')
    expect(f.feed('1mERROR\x1b')).toBe('')
    expect(f.feed('[0m done\n')).toBe('red: ERROR done\n')
  })

  it('ends OSC with ST as well as BEL', () => {
    const f = new PlainTextLogFilter()
    expect(f.feed('\x1b]8;;https://x.io\x1b\\link\x1b]8;;\x1b\\\n')).toBe('link\n')
  })

  it('keeps the last state of a progress bar redrawn with CR', () => {
    const f = new PlainTextLogFilter()
    expect(f.feed('10%\r50%\r100%\r\n')).toBe('100%\n')
  })

  it('applies backspace and drops other control characters', () => {
    const f = new PlainTextLogFilter()
    expect(f.feed('lss\b \b\x07\tok\n')).toBe('ls\tok\n')
  })

  it('flushes an unfinished line and prefixes lines', () => {
    const f = new PlainTextLogFilter(() => '[t] ')
    expect(f.feed('a\nprompt$ ')).toBe('[t] a\n')
    expect(f.flush()).toBe('[t] prompt$ \n')
    expect(f.flush()).toBe('')
  })
})

describe('log file names', () => {
  it('cleans tab titles into safe file names', () => {
    expect(logFileStem('user@host: ~/src')).toBe('user@host ~ src')
    expect(logFileStem('C:\\Windows\\system32\\cmd.exe')).toBe('C Windows system32 cmd.exe')
    expect(logFileStem('..')).toBe('terminal')
    expect(logFileStem('   ')).toBe('terminal')
    expect(logFileStem('x'.repeat(100))).toHaveLength(60)
  })

  it('adds a sortable local timestamp', () => {
    expect(logFileName('bash', new Date(2026, 11, 5, 7, 3, 9))).toBe('bash_2026-12-05_07-03-09.log')
  })

  it('validates settings', () => {
    expect(logSettingsSchema.safeParse(defaultLogSettings()).success).toBe(true)
    expect(logSettingsSchema.safeParse({ ...defaultLogSettings(), format: 'html' }).success).toBe(
      false
    )
  })
})

describe('SessionLogger', () => {
  let dir: string
  const changes: [number, string, string | null][] = []
  const now = () => new Date(2026, 11, 15, 17, 53, 51)

  beforeEach(() => {
    vi.useFakeTimers()
    dir = mkdtempSync(join(tmpdir(), 'shellcraft-log-'))
    changes.length = 0
  })
  afterEach(() => {
    vi.useRealTimers()
    rmSync(dir, { recursive: true, force: true })
  })

  const logger = () => new SessionLogger((o, s, p) => changes.push([o, s, p]), now)
  const opts = (format: 'text' | 'raw' = 'text', timestamps = false) => ({
    sessionId: 's1',
    ownerId: 7,
    title: 'bash',
    directory: join(dir, 'nested', 'logs'),
    format,
    timestamps
  })

  it('writes plain text with a header and footer, creating the folder', () => {
    const log = logger()
    const path = log.start(opts())
    expect(path).toBe(join(dir, 'nested', 'logs', 'bash_2026-12-15_17-53-51.log'))
    log.write('s1', '\x1b[32m$ \x1b[0mecho hi\r\nhi\r\n$ ')
    log.write('other', 'ignored')
    expect(log.stop('s1', 'process exited with code 0')).toBe(path)
    const text = readFileSync(path, 'utf8').split('\n')
    expect(text[0]).toContain('ShellCraft log: bash')
    expect(text.slice(1, 4)).toEqual(['$ echo hi', 'hi', '$ '])
    expect(text[4]).toContain('process exited with code 0')
    expect(changes).toEqual([
      [7, 's1', path],
      [7, 's1', null]
    ])
    expect(log.size).toBe(0)
  })

  it('writes raw output byte for byte with no header', () => {
    const log = logger()
    const path = log.start(opts('raw'))
    log.write('s1', '\x1b[31mred\x1b[0m\r\n')
    log.stop('s1')
    expect(readFileSync(path, 'utf8')).toBe('\x1b[31mred\x1b[0m\r\n')
  })

  it('timestamps lines when asked', () => {
    const log = logger()
    const path = log.start(opts('text', true))
    log.write('s1', 'one\n')
    log.stop('s1')
    expect(readFileSync(path, 'utf8')).toContain('[17:53:51] one\n')
  })

  it('buffers writes and flushes on a timer or when large', () => {
    const log = logger()
    const path = log.start(opts('raw'))
    log.write('s1', 'abc')
    expect(readFileSync(path, 'utf8')).toBe('')
    vi.advanceTimersByTime(LOG_FLUSH_MS)
    expect(readFileSync(path, 'utf8')).toBe('abc')
    log.write('s1', 'x'.repeat(LOG_FLUSH_BYTES))
    expect(readFileSync(path, 'utf8')).toHaveLength(3 + LOG_FLUSH_BYTES)
    log.stop('s1')
  })

  it('keeps one log per session and separate files for same-named tabs', () => {
    const log = logger()
    const a = log.start(opts())
    expect(log.start(opts())).toBe(a)
    const b = log.start({ ...opts(), sessionId: 's2' })
    expect(b).not.toBe(a)
    expect(log.list(7).map((l) => l.sessionId)).toEqual(['s1', 's2'])
    expect(log.list(8)).toEqual([])
    log.stopAll()
    expect(readdirSync(join(dir, 'nested', 'logs'))).toHaveLength(2)
  })

  it('stops only the logs of a closed window', () => {
    const log = logger()
    log.start(opts())
    log.start({ ...opts(), sessionId: 's2', ownerId: 8 })
    log.stopOwner(7)
    expect(log.get('s1')).toBeNull()
    expect(log.owner('s2')).toBe(8)
    log.stopAll()
  })
})
