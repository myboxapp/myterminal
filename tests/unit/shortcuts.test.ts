import { describe, expect, it } from 'vitest'
import { matchShortcut, type KeyLike } from '../../src/renderer/src/lib/shortcuts'

const key = (k: Partial<KeyLike>): KeyLike => ({
  key: '',
  code: '',
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...k
})

describe('matchShortcut', () => {
  it('maps Ctrl+Shift combos to app actions', () => {
    expect(matchShortcut(key({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true }))).toEqual({
      type: 'newTab'
    })
    expect(matchShortcut(key({ key: 'D', code: 'KeyD', ctrlKey: true, shiftKey: true }))).toEqual({
      type: 'splitRight'
    })
  })

  it('maps library shortcuts', () => {
    const ctrlShift = (code: string) =>
      matchShortcut(key({ key: code.slice(3), code, ctrlKey: true, shiftKey: true }))
    expect(ctrlShift('KeyP')).toEqual({ type: 'palette' })
    expect(ctrlShift('KeyS')).toEqual({ type: 'saveSelection' })
    expect(ctrlShift('KeyL')).toEqual({ type: 'focusLibrary' })
    expect(ctrlShift('KeyU')).toEqual({ type: 'toggleRemotePanel' })
    expect(ctrlShift('KeyK')).toEqual({ type: 'lock' })
  })

  it('leaves plain Ctrl keys to the shell', () => {
    for (const code of ['KeyC', 'KeyD', 'KeyK', 'KeyR', 'KeyW', 'KeyT', 'KeyL', 'KeyZ']) {
      const k = code.slice(3).toLowerCase()
      expect(matchShortcut(key({ key: k, code, ctrlKey: true }))).toBeNull()
    }
  })

  it('switches workspaces with Ctrl+digit', () => {
    expect(matchShortcut(key({ key: '3', code: 'Digit3', ctrlKey: true }))).toEqual({
      type: 'selectWorkspace',
      index: 2
    })
  })

  it('moves focus with Alt+Arrow', () => {
    expect(matchShortcut(key({ key: 'ArrowLeft', altKey: true }))).toEqual({
      type: 'focusPane',
      direction: 'left'
    })
  })

  it('cycles tabs with Ctrl+Tab', () => {
    expect(matchShortcut(key({ key: 'Tab', code: 'Tab', ctrlKey: true }))).toEqual({
      type: 'nextTab'
    })
    expect(matchShortcut(key({ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true }))).toEqual({
      type: 'prevTab'
    })
  })
})
