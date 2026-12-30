// Spec 62 Item 6: Reflow helper for shifting sibling content below when resizing a header/banner frame height.

export interface ResizeReflowArgs {
  id: string
  width?: number
  height?: number
  reflow?: 'none' | 'push_below'
  dry_run?: boolean
}

export interface ReflowMove {
  id: string
  name: string
  dy: number
}

export interface ReflowSkip {
  id: string
  name: string
  reason: 'straddles_edge'
}

export interface ResizeReflowResult {
  id: string
  updated: string[]
  reflow?: {
    mode: 'push_below'
    delta_y: number
    moved: ReflowMove[]
    skipped: ReflowSkip[]
  }
  note?: string
}

interface MinimalReflowNode {
  id: string
  name: string
  type: string
  x: number
  y: number
  width: number
  height: number
  layoutMode?: string
  layoutPositioning?: string
  parent?: MinimalReflowNode | null
  children?: readonly MinimalReflowNode[]
  resize: (width: number, height: number) => void
}

const EDGE_TOLERANCE = 0.5

/**
 * Resizes a node and optionally pushes siblings positioned below its old bottom edge vertically
 * by `delta_y = newHeight - oldHeight`. Supports `dry_run: true` to preview without writes.
 */
export function resizeNodeWithReflow(
  figma: { getNodeById: (id: string) => MinimalReflowNode | null },
  args: ResizeReflowArgs,
): ResizeReflowResult | { code: string; error: string } {
  const node = figma.getNodeById(args.id)
  if (!node) {
    return { code: 'NODE_NOT_FOUND', error: `Node not found: ${args.id}` }
  }

  const oldY = node.y
  const oldW = node.width
  const oldH = node.height
  const nextW = args.width ?? oldW
  const nextH = args.height ?? oldH
  const updated: string[] = []
  if (args.width !== undefined) updated.push('width')
  if (args.height !== undefined) updated.push('height')

  const mode = args.reflow ?? 'none'
  const dryRun = args.dry_run === true

  if (mode === 'none') {
    if (!dryRun && updated.length > 0) node.resize(nextW, nextH)
    return { id: node.id, updated }
  }

  const deltaY = Math.round((nextH - oldH) * 100) / 100
  const parent = node.parent

  if (!parent || deltaY === 0) {
    if (!dryRun && updated.length > 0) node.resize(nextW, nextH)
    return {
      id: node.id,
      updated,
      reflow: { mode: 'push_below', delta_y: deltaY, moved: [], skipped: [] },
    }
  }

  // If the parent uses auto layout and this node is in normal flow, auto layout handles reflow.
  if (
    parent.layoutMode &&
    parent.layoutMode !== 'NONE' &&
    node.layoutPositioning !== 'ABSOLUTE'
  ) {
    if (!dryRun && updated.length > 0) node.resize(nextW, nextH)
    return {
      id: node.id,
      updated,
      reflow: { mode: 'push_below', delta_y: deltaY, moved: [], skipped: [] },
      note: 'parent auto layout reflows its children',
    }
  }

  const oldBottom = oldY + oldH
  const moved: ReflowMove[] = []
  const skipped: ReflowSkip[] = []

  for (const sibling of parent.children ?? []) {
    if (sibling.id === node.id) continue
    const sibTop = sibling.y
    const sibBottom = sibling.y + sibling.height

    if (sibTop >= oldBottom - EDGE_TOLERANCE) {
      moved.push({ id: sibling.id, name: sibling.name, dy: deltaY })
      if (!dryRun) {
        sibling.y = Math.round((sibling.y + deltaY) * 100) / 100
      }
    } else if (sibTop < oldBottom && sibBottom > oldBottom) {
      skipped.push({ id: sibling.id, name: sibling.name, reason: 'straddles_edge' })
    }
    // Siblings completely above (sibBottom <= oldY) are unchanged and not listed.
  }

  if (!dryRun && updated.length > 0) {
    node.resize(nextW, nextH)
  }

  return {
    id: node.id,
    updated,
    reflow: { mode: 'push_below', delta_y: deltaY, moved, skipped },
  }
}
