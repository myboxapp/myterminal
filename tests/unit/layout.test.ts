import { describe, expect, it } from 'vitest'
import {
  allPanes,
  createPane,
  neighbourPane,
  paneRects,
  removePane,
  setSplitSizes,
  splitPane,
  type LayoutNode,
  type SplitNode
} from '@shared/layout'

const ids = (root: LayoutNode): string[] => allPanes(root).map((p) => p.id)

describe('splitPane', () => {
  it('wraps a single pane in a split', () => {
    const root = splitPane(createPane('a'), 'a', 'horizontal', createPane('b'), 's1')
    expect(root).toMatchObject({ kind: 'split', direction: 'horizontal', sizes: [0.5, 0.5] })
    expect(ids(root)).toEqual(['a', 'b'])
  })

  it('joins an existing split of the same direction and halves the target', () => {
    let root = splitPane(createPane('a'), 'a', 'horizontal', createPane('b'), 's1')
    root = splitPane(root, 'a', 'horizontal', createPane('c'), 's2')
    expect(ids(root)).toEqual(['a', 'c', 'b'])
    expect((root as SplitNode).sizes).toEqual([0.25, 0.25, 0.5])
  })

  it('nests a split of the other direction', () => {
    let root = splitPane(createPane('a'), 'a', 'horizontal', createPane('b'), 's1')
    root = splitPane(root, 'b', 'vertical', createPane('c'), 's2')
    const split = root as SplitNode
    expect(split.children[1]).toMatchObject({ kind: 'split', direction: 'vertical' })
    expect(ids(root)).toEqual(['a', 'b', 'c'])
  })

  it('returns the same tree when the pane is missing', () => {
    const root = createPane('a')
    expect(splitPane(root, 'zzz', 'vertical', createPane('b'), 's')).toBe(root)
  })
})

describe('removePane', () => {
  it('collapses a split left with one child', () => {
    const root = splitPane(createPane('a'), 'a', 'horizontal', createPane('b'), 's1')
    expect(removePane(root, 'b')).toMatchObject({ kind: 'pane', id: 'a' })
  })

  it('returns null when the last pane goes', () => {
    expect(removePane(createPane('a'), 'a')).toBeNull()
  })

  it('renormalises sibling sizes', () => {
    let root = splitPane(createPane('a'), 'a', 'horizontal', createPane('b'), 's1')
    root = splitPane(root, 'b', 'horizontal', createPane('c'), 's1')
    const next = removePane(root, 'c') as SplitNode
    expect(next.sizes.reduce((s, n) => s + n, 0)).toBeCloseTo(1)
  })
})

describe('setSplitSizes', () => {
  it('clamps tiny panes and normalises', () => {
    const root = splitPane(createPane('a'), 'a', 'horizontal', createPane('b'), 's1')
    const next = setSplitSizes(root, 's1', [0.99, 0.01]) as SplitNode
    expect(next.sizes[1]).toBeGreaterThan(0.04)
    expect(next.sizes.reduce((s, n) => s + n, 0)).toBeCloseTo(1)
  })
})

describe('geometry', () => {
  // a | (b over c)
  let root: LayoutNode = splitPane(createPane('a'), 'a', 'horizontal', createPane('b'), 's1')
  root = splitPane(root, 'b', 'vertical', createPane('c'), 's2')

  it('computes pane rectangles', () => {
    const rects = paneRects(root, { x: 0, y: 0, width: 100, height: 100 })
    expect(rects.get('a')).toEqual({ x: 0, y: 0, width: 50, height: 100 })
    expect(rects.get('c')).toEqual({ x: 50, y: 50, width: 50, height: 50 })
  })

  it('finds neighbours in each direction', () => {
    expect(neighbourPane(root, 'a', 'right')).toBe('b')
    expect(neighbourPane(root, 'b', 'down')).toBe('c')
    expect(neighbourPane(root, 'c', 'up')).toBe('b')
    expect(neighbourPane(root, 'c', 'left')).toBe('a')
    expect(neighbourPane(root, 'a', 'left')).toBeNull()
  })
})
