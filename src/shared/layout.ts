/**
 * Pure, immutable helpers for the workspace layout tree.
 *
 * A workspace's layout is a tree: leaves are panes (each with its own tabs),
 * inner nodes are splits that lay their children out side by side
 * ('horizontal') or stacked ('vertical'). Kept free of Vue and Electron so it
 * can be unit tested directly.
 */

export type SplitDirection = 'horizontal' | 'vertical'
export type FocusDirection = 'left' | 'right' | 'up' | 'down'

export type TabStatus = 'starting' | 'running' | 'exited'

/** What an SSH tab connects to (absent for local shells). */
export interface SshTabInfo {
  target: { serverId: string } | { quick: { host: string; port: number; username?: string } }
  /** Run this instead of a login shell (cleared once it finishes). */
  run?: { title: string; command: string }
  /** Badge colour from the server's first label. */
  color?: string
}

export interface TabState {
  id: string
  sessionId: string
  profileId: string | null
  title: string
  status: TabStatus
  exitCode: number | null
  unread: number
  ssh?: SshTabInfo
}

export interface PaneNode {
  kind: 'pane'
  id: string
  tabs: TabState[]
  activeTabId: string | null
}

export interface SplitNode {
  kind: 'split'
  id: string
  direction: SplitDirection
  children: LayoutNode[]
  /** Fractions of the split's size, one per child, summing to 1. */
  sizes: number[]
}

export type LayoutNode = PaneNode | SplitNode

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export const MIN_SIZE_FRACTION = 0.05

export function createPane(id: string, tabs: TabState[] = []): PaneNode {
  return { kind: 'pane', id, tabs, activeTabId: tabs[0]?.id ?? null }
}

export function allPanes(node: LayoutNode): PaneNode[] {
  return node.kind === 'pane' ? [node] : node.children.flatMap(allPanes)
}

export function allTabs(node: LayoutNode): TabState[] {
  return allPanes(node).flatMap((pane) => pane.tabs)
}

export function findPane(node: LayoutNode, paneId: string): PaneNode | null {
  return allPanes(node).find((pane) => pane.id === paneId) ?? null
}

export function findPaneByTab(node: LayoutNode, tabId: string): PaneNode | null {
  return allPanes(node).find((pane) => pane.tabs.some((tab) => tab.id === tabId)) ?? null
}

function normalise(sizes: number[]): number[] {
  const total = sizes.reduce((sum, size) => sum + size, 0)
  if (total <= 0) return sizes.map(() => 1 / sizes.length)
  return sizes.map((size) => size / total)
}

/** Applies `fn` to the pane with `paneId`, returning a new tree. */
export function updatePane(
  node: LayoutNode,
  paneId: string,
  fn: (pane: PaneNode) => PaneNode
): LayoutNode {
  if (node.kind === 'pane') return node.id === paneId ? fn(node) : node
  let changed = false
  const children = node.children.map((child) => {
    const next = updatePane(child, paneId, fn)
    if (next !== child) changed = true
    return next
  })
  return changed ? { ...node, children } : node
}

/**
 * Splits `targetPaneId`, placing `newPane` after it. If the target already sits
 * in a split of the same direction, the new pane joins that split and takes half
 * of the target's space; otherwise the target is wrapped in a new split.
 */
export function splitPane(
  root: LayoutNode,
  targetPaneId: string,
  direction: SplitDirection,
  newPane: PaneNode,
  newSplitId: string
): LayoutNode {
  if (root.kind === 'pane') {
    if (root.id !== targetPaneId) return root
    return {
      kind: 'split',
      id: newSplitId,
      direction,
      children: [root, newPane],
      sizes: [0.5, 0.5]
    }
  }

  const index = root.children.findIndex(
    (child) => child.kind === 'pane' && child.id === targetPaneId
  )
  if (index >= 0) {
    if (root.direction === direction) {
      const children = [...root.children]
      children.splice(index + 1, 0, newPane)
      const sizes = [...root.sizes]
      const half = (sizes[index] ?? 0) / 2
      sizes.splice(index, 1, half, half)
      return { ...root, children, sizes }
    }
    const target = root.children[index] as PaneNode
    const children = [...root.children]
    children[index] = {
      kind: 'split',
      id: newSplitId,
      direction,
      children: [target, newPane],
      sizes: [0.5, 0.5]
    }
    return { ...root, children }
  }

  let changed = false
  const children = root.children.map((child) => {
    const next = splitPane(child, targetPaneId, direction, newPane, newSplitId)
    if (next !== child) changed = true
    return next
  })
  return changed ? { ...root, children } : root
}

/**
 * Removes a pane. Splits left with one child collapse into that child.
 * Returns null when the last pane is removed.
 */
export function removePane(root: LayoutNode, paneId: string): LayoutNode | null {
  if (root.kind === 'pane') return root.id === paneId ? null : root

  const children: LayoutNode[] = []
  const sizes: number[] = []
  let changed = false
  root.children.forEach((child, i) => {
    const next = removePane(child, paneId)
    if (next !== child) changed = true
    if (next) {
      children.push(next)
      sizes.push(root.sizes[i] ?? 0)
    }
  })
  if (!changed) return root
  if (children.length === 0) return null
  if (children.length === 1) return children[0] as LayoutNode
  return { ...root, children, sizes: normalise(sizes) }
}

/** Sets a split's child sizes, clamping each to a minimum and renormalising. */
export function setSplitSizes(root: LayoutNode, splitId: string, sizes: number[]): LayoutNode {
  if (root.kind === 'pane') return root
  if (root.id === splitId) {
    if (sizes.length !== root.children.length) return root
    const clamped = normalise(sizes.map((size) => Math.max(MIN_SIZE_FRACTION, size)))
    return { ...root, sizes: clamped }
  }
  let changed = false
  const children = root.children.map((child) => {
    const next = setSplitSizes(child, splitId, sizes)
    if (next !== child) changed = true
    return next
  })
  return changed ? { ...root, children } : root
}

/** Computes each pane's rectangle inside `bounds`. */
export function paneRects(node: LayoutNode, bounds: Rect): Map<string, Rect> {
  const rects = new Map<string, Rect>()
  const walk = (current: LayoutNode, rect: Rect): void => {
    if (current.kind === 'pane') {
      rects.set(current.id, rect)
      return
    }
    let offset = 0
    current.children.forEach((child, i) => {
      const fraction = current.sizes[i] ?? 0
      if (current.direction === 'horizontal') {
        const width = rect.width * fraction
        walk(child, { x: rect.x + offset, y: rect.y, width, height: rect.height })
        offset += width
      } else {
        const height = rect.height * fraction
        walk(child, { x: rect.x, y: rect.y + offset, width: rect.width, height })
        offset += height
      }
    })
  }
  walk(node, bounds)
  return rects
}

/** Finds the pane next to `paneId` in a direction (for Alt+Arrow focus moves). */
export function neighbourPane(
  root: LayoutNode,
  paneId: string,
  direction: FocusDirection
): string | null {
  const rects = paneRects(root, { x: 0, y: 0, width: 1, height: 1 })
  const from = rects.get(paneId)
  if (!from) return null
  const eps = 1e-6
  const centre = { x: from.x + from.width / 2, y: from.y + from.height / 2 }

  let best: { id: string; distance: number } | null = null
  for (const [id, rect] of rects) {
    if (id === paneId) continue
    const overlapsY = rect.y < from.y + from.height - eps && rect.y + rect.height > from.y + eps
    const overlapsX = rect.x < from.x + from.width - eps && rect.x + rect.width > from.x + eps
    let ok = false
    if (direction === 'left') ok = overlapsY && rect.x + rect.width <= from.x + eps
    if (direction === 'right') ok = overlapsY && rect.x >= from.x + from.width - eps
    if (direction === 'up') ok = overlapsX && rect.y + rect.height <= from.y + eps
    if (direction === 'down') ok = overlapsX && rect.y >= from.y + from.height - eps
    if (!ok) continue
    const other = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    const distance = Math.hypot(other.x - centre.x, other.y - centre.y)
    if (!best || distance < best.distance) best = { id, distance }
  }
  return best?.id ?? null
}
