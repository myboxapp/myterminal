/**
 * Reads one line of user input from a terminal, the way OpenSSH asks for a
 * password: prompt written to the terminal, keystrokes collected until Enter,
 * optionally without echo. Ctrl+C or Ctrl+D (on an empty line) cancel.
 */
export class LineReader {
  private buffer = ''
  private pending: {
    echo: boolean
    resolve: (value: string | null) => void
  } | null = null

  constructor(private readonly write: (text: string) => void) {}

  get active(): boolean {
    return this.pending !== null
  }

  ask(prompt: string, echo: boolean): Promise<string | null> {
    this.cancel()
    this.buffer = ''
    this.write(prompt)
    return new Promise((resolve) => {
      this.pending = { echo, resolve }
    })
  }

  /** Feeds terminal input. Returns false when no question is waiting. */
  input(data: string): boolean {
    const pending = this.pending
    if (!pending) return false
    // Drop escape sequences (arrow keys, focus reports...).
    // eslint-disable-next-line no-control-regex
    const text = data.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[O[][A-Za-z~]|\x1b./g, '')
    for (const ch of text) {
      if (ch === '\r' || ch === '\n') {
        this.finish(this.buffer)
        this.write('\r\n')
        return true
      }
      if (ch === '\x03' || (ch === '\x04' && this.buffer === '')) {
        this.write('^C\r\n')
        this.finish(null)
        return true
      }
      if (ch === '\x7f' || ch === '\b') {
        if (this.buffer) {
          this.buffer = [...this.buffer].slice(0, -1).join('')
          if (pending.echo) this.write('\b \b')
        }
        continue
      }
      if (ch === '\x15') {
        // Ctrl+U: clear the line.
        if (pending.echo) this.write('\b \b'.repeat([...this.buffer].length))
        this.buffer = ''
        continue
      }
      if (ch < ' ') continue
      this.buffer += ch
      if (pending.echo) this.write(ch)
    }
    return true
  }

  /** Abandons the current question (answers null). */
  cancel(): void {
    this.finish(null)
  }

  private finish(value: string | null): void {
    const pending = this.pending
    this.pending = null
    this.buffer = ''
    pending?.resolve(value)
  }
}
