// Screen-space geometry for Spec 56 agent edit markers.
// Reuses @open-pencil/core/geometry's createSceneGeometry so bounds and rotation
// match the SDK hover outline (outlineHoveredNode) exactly.

import { createSceneGeometry, type ViewportTransform } from '@open-pencil/core/geometry'
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'

export interface ScreenMarkerBox {
  nodeId: string
  x: number
  y: number
  width: number
  height: number
  /** World rotation angle in degrees. */
  rotationDeg: number
  /** Screen-scaled border radius matching the node's corner radius when uniform. */
  borderRadius: number
  /** Screen-fixed stroke width (1 px normal, 2 px for SECTION — matches SDK hover outline). */
  strokeWidth: number
  /** True when the node is larger than the viewport and was clamped to the visible edge. */
  clamped: boolean
}

function isNodeHiddenInHierarchy(graph: SceneGraph, node: SceneNode): boolean {
  let current: SceneNode | undefined = node
  while (current) {
    if (!current.visible) return true
    current = current.parentId ? graph.getNode(current.parentId) : undefined
  }
  return false
}

function getBorderRadius(node: SceneNode, zoom: number): number {
  if (node.type === 'ELLIPSE') {
    return Math.min(node.width, node.height) * zoom * 0.5
  }
  const r = node.cornerRadius
  if (typeof r === 'number' && Number.isFinite(r) && r > 0) {
    return r * zoom
  }
  return 0
}

/**
 * Computes the screen-space box for a node marker using SDK `createSceneGeometry`.
 * Returns `null` when the node does not exist, is hidden, or is completely off-screen.
 */
export function computeNodeScreenBox(
  graph: SceneGraph,
  nodeId: string,
  viewport: ViewportTransform,
  viewportSize: { width: number; height: number },
): ScreenMarkerBox | null {
  const node = graph.getNode(nodeId)
  if (!node) return null
  if (isNodeHiddenInHierarchy(graph, node)) return null

  const geometry = createSceneGeometry(graph)
  const { panX, panY, zoom } = viewport

  // Viewport culling via axis-aligned world bounds from the SDK helper.
  const worldBounds = geometry.bounds(node)
  const aabbLeft = worldBounds.x * zoom + panX
  const aabbTop = worldBounds.y * zoom + panY
  const aabbRight = aabbLeft + worldBounds.width * zoom
  const aabbBottom = aabbTop + worldBounds.height * zoom

  if (
    aabbRight <= 0 ||
    aabbBottom <= 0 ||
    aabbLeft >= viewportSize.width ||
    aabbTop >= viewportSize.height
  ) {
    return null
  }

  const m = geometry.unreflectedWorldMatrix(node)
  const scaleX = Math.hypot(m[0], m[3])
  const scaleY = Math.hypot(m[1], m[4])
  const rotationDeg = (Math.atan2(m[3], m[0]) * 180) / Math.PI
  const isAxisAligned = Math.abs(rotationDeg) < 0.01

  let x = m[2] * zoom + panX
  let y = m[5] * zoom + panY
  let width = node.width * scaleX * zoom
  let height = node.height * scaleY * zoom
  let clamped = false

  // For huge axis-aligned nodes exceeding the viewport, clip to the visible area
  // so the shimmer stays within the visible part (spec 56 D.6).
  if (isAxisAligned && (width > viewportSize.width * 1.5 || height > viewportSize.height * 1.5)) {
    const left = Math.max(0, x)
    const top = Math.max(0, y)
    const right = Math.min(viewportSize.width, x + width)
    const bottom = Math.min(viewportSize.height, y + height)
    if (right <= left || bottom <= top) return null
    x = left
    y = top
    width = right - left
    height = bottom - top
    clamped = true
  }

  const strokeWidth = node.type === 'SECTION' ? 2 : 1
  return {
    nodeId,
    x,
    y,
    width: Math.max(1, width),
    height: Math.max(1, height),
    rotationDeg: isAxisAligned ? 0 : rotationDeg,
    borderRadius: clamped ? 0 : getBorderRadius(node, zoom),
    strokeWidth,
    clamped,
  }
}
