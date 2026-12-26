import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IPty } from 'node-pty'
import { FLUSH_BYTES, FLUSH_MS, PtyManager, type PtySink } from '../../src/main/pty/manager'

class FakePty {
  pid = 1234
  written: string[] = []
  killed = false
  resized: [number, number][] = []
  private dataFns: ((d: string) => void)[] = []
  private exitFns: ((e: { exitCode: number; signal?: number }) => void)[] = []
  onData = (fn: (d: string) => void) => {
    this.dataFns.push(fn)
    return { dispose: () => {} }
  }
  onExit = (fn: (e: { exitCode: number; signal?: number }) => void) => {
    this.exitFns.push(fn)
    return { dispose: () => {} }
  }
  write = (d: string) => void this.written.push(d)
  resize = (c: number, r: number) => void this.resized.push([c, r])
  kill = () => {
    this.killed = true
  }
  emit(d: string) {
    this.dataFns.forEach((fn) => fn(d))
  }
  exit(code: number) {
    this.exitFns.forEach((fn) => fn({ exitCode: code }))
  }
}

const profile = { id: 'bash', name: 'bash', command: '/bin/bash', args: [], isDefault: true }

function setup(ownerId = 1) {
  const fake = new FakePty()
  const spawn = vi.fn(() => fake as unknown as IPty)
  const manager = new PtyManager({ spawn }, { PATH: '/bin', ELECTRON_RUN_AS_NODE: '1' })
  const sink: PtySink & { chunks: string[]; exits: number[] } = {
    ownerId,
    chunks: [],
    exits: [],
    isDestroyed: () => false,
    data(_id, d) {
      this.chunks.push(d)
    },
    exit(_id, code) {
      this.exits.push(code)
    }
  }
  manager.create({ sessionId: 's1', profile, cols: 80, rows: 24, sink })
  return { fake, spawn, manager, sink }
}

describe('PtyManager', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('spawns with a clean environment', () => {
    const { spawn } = setup()
    const env = (spawn.mock.calls[0] as unknown[])[2] as { env: Record<string, string> }
    expect(env.env['TERM']).toBe('xterm-256color')
    expect(env.env['ELECTRON_RUN_AS_NODE']).toBeUndefined()
    expect(env.env['PATH']).toBe('/bin')
  })

  it('batches output into one message per flush window', () => {
    const { fake, sink } = setup()
    fake.emit('a')
    fake.emit('b')
    fake.emit('c')
    expect(sink.chunks).toEqual([])
    vi.advanceTimersByTime(FLUSH_MS)
    expect(sink.chunks).toEqual(['abc'])
  })

  it('flushes immediately when the buffer is large', () => {
    const { fake, sink } = setup()
    fake.emit('x'.repeat(FLUSH_BYTES))
    expect(sink.chunks).toHaveLength(1)
  })

  it('only lets the owning window write, resize or kill', () => {
    const { fake, manager } = setup(1)
    manager.write('s1', 'ls\r', 2)
    manager.resize('s1', 100, 30, 2)
    expect(manager.kill('s1', 2)).toBe(false)
    expect(fake.written).toEqual([])
    expect(fake.resized).toEqual([])
    manager.write('s1', 'ls\r', 1)
    expect(fake.written).toEqual(['ls\r'])
  })

  it('flushes pending output before reporting exit', () => {
    const { fake, sink, manager } = setup()
    fake.emit('bye')
    fake.exit(0)
    expect(sink.chunks).toEqual(['bye'])
    expect(sink.exits).toEqual([0])
    expect(manager.size).toBe(0)
  })

  it('kills every session of a closed window', () => {
    const { fake, manager } = setup(7)
    manager.killOwner(7)
    expect(fake.killed).toBe(true)
    expect(manager.size).toBe(0)
  })

  it('reports nothing from sessions killed because their page went away', () => {
    const { fake, sink, manager } = setup(7)
    manager.killOwner(7)
    fake.emit('late')
    fake.exit(0)
    vi.advanceTimersByTime(FLUSH_MS)
    expect(sink.chunks).toEqual([])
    expect(sink.exits).toEqual([])
  })
})
