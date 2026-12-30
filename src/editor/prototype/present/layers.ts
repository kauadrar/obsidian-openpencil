// Spec 64 §5: FIXED / STICKY_SCROLLS children of a scrolled Present frame.
// The frame is drawn as images, so a pinned child needs its own image to stay on screen.
// No Vue or CanvasKit imports so tests run directly in Node.
import { extractExportGraph } from '@open-pencil/core/io'
import type { SceneGraph } from '@open-pencil/scene-graph'
import type { ScrollBehavior } from '../interactions.ts'
import { readScrollBehavior } from '../persist.ts'
import type { ScrollOffset } from './history.ts'
import { computeScrolledPosition } from './runtime.ts'

export interface PinnedNode {
  nodeId: string
  /** Stored position, relative to the frame. */
  x: number
  y: number
  behavior: ScrollBehavior
  /** Move from the stored place to the viewport edge the node's constraint holds it to. */
  dock: { x: number; y: number }
}

/**
 * Visible direct children of the frame that do not simply scroll, in paint order. A FIXED child
 * constrained right or bottom keeps that distance from the viewport's edge when the frame is larger.
 */
export function pinnedChildren(
  graph: SceneGraph,
  frameId: string,
  viewport: { width: number; height: number },
): PinnedNode[] {
  const frame = graph.getNode(frameId)
  if (!frame) return []
  const toEdge = {
    x: Math.min(0, viewport.width - frame.width),
    y: Math.min(0, viewport.height - frame.height),
  }
  return graph.getChildren(frameId).flatMap((node) => {
    const behavior = readScrollBehavior(graph, node.id)
    if (!node.visible || behavior === 'SCROLLS') return []
    const fixed = behavior === 'FIXED'
    const dock = {
      x: fixed && node.horizontalConstraint === 'MAX' ? toEdge.x : 0,
      y: fixed && node.verticalConstraint === 'MAX' ? toEdge.y : 0,
    }
    return [{ nodeId: node.id, x: node.x, y: node.y, behavior, dock }]
  })
}

/** How far pinning moves a node from its stored place inside the scrolled frame. */
export function pinShift(pin: PinnedNode, scroll: ScrollOffset): { x: number; y: number } {
  const screen = computeScrolledPosition(pin.x, pin.y, scroll, pin.behavior)
  return {
    x: screen.x + scroll.x - pin.x + pin.dock.x,
    y: screen.y + scroll.y - pin.y + pin.dock.y,
  }
}

/** The pinned node `nodeId` is, or sits inside. */
export function pinFor(graph: SceneGraph, pins: readonly PinnedNode[], nodeId: string): PinnedNode | undefined {
  for (let node = graph.getNode(nodeId); node; node = node.parentId ? graph.getNode(node.parentId) : undefined) {
    const id = node.id
    const pin = pins.find((candidate) => candidate.nodeId === id)
    if (pin) return pin
  }
  return undefined
}

/** The shift of `nodeId`: that of the pinned node it is, or sits inside. */
export function nodeShift(
  graph: SceneGraph,
  pins: readonly PinnedNode[],
  nodeId: string,
  scroll: ScrollOffset,
): { x: number; y: number } {
  const pin = pinFor(graph, pins, nodeId)
  return pin ? pinShift(pin, scroll) : { x: 0, y: 0 }
}

export interface FrameLayer {
  /** null is the frame itself; otherwise a pinned node's own layer. */
  nodeId: string | null
  /** Offset of the frame-sized layer image inside the scrolled frame. */
  x: number
  y: number
}

/**
 * The images to stack for a frame at `scroll`, bottom first. `lifted` nodes paint on top: every FIXED
 * node of a frame that scrolls, also before it has moved, and a STICKY node while it is stuck.
 * Everything else stays in the frame image, in design paint order.
 */
export function frameLayers(
  pins: readonly PinnedNode[],
  scroll: ScrollOffset,
  scrolls: boolean,
): { split: boolean; lifted: string[]; layers: FrameLayer[] } {
  const moved = pins.flatMap((pin) => {
    const shift = pinShift(pin, scroll)
    const held = pin.behavior === 'FIXED' && scrolls
    return held || shift.x !== 0 || shift.y !== 0 ? [{ nodeId: pin.nodeId, ...shift }] : []
  })
  return {
    split: moved.length > 0,
    lifted: moved.map((layer) => layer.nodeId),
    layers: [{ nodeId: null, x: 0, y: 0 }, ...moved],
  }
}

/** Every set of nodes that scrolling can lift, so each one's frame image can be drawn ahead of time. */
export function liftableSets(pins: readonly PinnedNode[]): string[][] {
  // Just past the start, and just past each place where a sticky node begins to move.
  const past = (edges: number[]) => [0, ...[0, ...edges].map((edge) => Math.max(0, edge) + 0.001)]
  const sticky = pins.filter((pin) => pin.behavior === 'STICKY_SCROLLS')
  const sets = new Map<string, string[]>()
  for (const x of past(sticky.map((pin) => pin.x))) {
    for (const y of past(sticky.map((pin) => pin.y))) {
      const { lifted } = frameLayers(pins, { x, y }, true)
      if (lifted.length > 0) sets.set(lifted.join(' '), lifted)
    }
  }
  return [...sets.values()]
}

/**
 * A throwaway copy of the frame that draws one layer: with `only` null, everything but the `lifted`
 * nodes; otherwise that pinned node alone, on a transparent frame of the same size. The source
 * graph is not changed.
 */
export function frameLayerGraph(
  source: SceneGraph,
  frameId: string,
  lifted: readonly string[],
  only: string | null,
): SceneGraph {
  const { graph } = extractExportGraph(source, { scope: 'node', nodeId: frameId }, { shareNodes: true })
  const hidden = new Set(lifted)
  for (const child of graph.getChildren(frameId)) {
    const hide = only === null ? hidden.has(child.id) : child.id !== only
    // Replace the entry: layers may be shared with the live document.
    if (hide) graph.nodes.set(child.id, { ...child, visible: false })
  }
  const frame = graph.getNode(frameId)
  if (frame && only !== null) {
    graph.nodes.set(frameId, { ...frame, fills: [], strokes: [], effects: [], clipsContent: true })
  }
  return graph
}
