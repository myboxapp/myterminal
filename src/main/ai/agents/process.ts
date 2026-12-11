import {
  spawn as nodeSpawn,
  execFile,
  type ChildProcessWithoutNullStreams
} from 'node:child_process'
import { spawn as crossSpawn } from 'cross-spawn'

/**
 * Starting AI CLIs. On Windows npm installs them as `.cmd` shims, which Node can
 * only start through cmd.exe; cross-spawn does that with correct quoting.
 */
export function spawnCli(
  executable: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv }
): ChildProcessWithoutNullStreams {
  const launch = process.platform === 'win32' ? crossSpawn : nodeSpawn
  return launch(executable, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    // Own process group on Unix, so stopping kills the CLI's children too.
    detached: process.platform !== 'win32'
  }) as ChildProcessWithoutNullStreams
}

/** Kills a CLI and everything it started. */
export function killTree(child: ChildProcessWithoutNullStreams): void {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
  if (process.platform === 'win32') {
    execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {})
    return
  }
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
  setTimeout(() => {
    try {
      if (child.exitCode === null && child.pid) process.kill(-child.pid, 'SIGKILL')
    } catch {
      // gone
    }
  }, 2_000).unref()
}

/** Splits a stream into lines. */
export function onLines(stream: NodeJS.ReadableStream, listener: (line: string) => void): void {
  let rest = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    rest += chunk
    let index: number
    while ((index = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, index).replace(/\r$/, '')
      rest = rest.slice(index + 1)
      if (line.trim()) listener(line)
    }
  })
  stream.on('end', () => {
    if (rest.trim()) listener(rest.replace(/\r$/, ''))
    rest = ''
  })
}

export interface RunResult {
  code: number | null
  stderr: string
}

/**
 * Runs a CLI once: writes `input` to stdin, hands each stdout line to `onLine`,
 * and resolves when it exits. Aborting kills it.
 */
export function runCli(options: {
  executable: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  input?: string
  signal: AbortSignal
  onLine: (line: string) => void
}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawnCli(options.executable, options.args, { cwd: options.cwd, env: options.env })
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }
    let stderr = ''
    const abort = (): void => killTree(child)
    options.signal.addEventListener('abort', abort, { once: true })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-8_000)
    })
    onLines(child.stdout, (line) => {
      try {
        options.onLine(line)
      } catch (error) {
        console.error('[ai] bad output line', error)
      }
    })
    child.stdin.on('error', () => {})
    child.once('error', (error) => {
      options.signal.removeEventListener('abort', abort)
      reject(error)
    })
    child.once('close', (code) => {
      options.signal.removeEventListener('abort', abort)
      resolve({ code, stderr })
    })
    if (options.input !== undefined) child.stdin.end(options.input)
    else child.stdin.end()
  })
}

/** The last meaningful line of a CLI's stderr, for an error message. */
export function stderrSummary(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    // eslint-disable-next-line no-control-regex -- strips colour codes
    .map((line) => line.replace(/\x1b\[[0-9;]*m/g, '').trim())
    .filter(Boolean)
  return lines.slice(-3).join(' ').slice(0, 600)
}

/** Runs a short CLI command (version, help, auth status) and collects its output. */
export function capture(
  executable: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number }
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawnCli(executable, args, options)
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout = (stdout + chunk).slice(-200_000)
    })
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-20_000)
    })
    child.stdin.on('error', () => {})
    child.stdin.end()
    const timer = setTimeout(() => {
      killTree(child)
      reject(new Error(`"${args.join(' ')}" did not finish in time`))
    }, options.timeoutMs ?? 15_000)
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}
