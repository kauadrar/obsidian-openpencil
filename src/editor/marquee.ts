// The marquee's selection rule (spec 50). The SDK selects a top-level frame that opens by itself only when the
// rectangle fully encloses it, so a drag across the top of a frame selected nothing. Every eligible layer is now
// selected when the rectangle touches it, as in Figma and the desktop app. vite.config.ts points the SDK's
// `canvas/transform/marquee.js` here, so the canvas input uses this file instead.
import { getAxisAlignedWorldBounds } from '@open-pencil/scene-graph/coordinate'
import type { Editor } from '@open-pencil/core'
import type { Rect } from '@open-pencil/scene-graph/primitives'

/**
 * The SDK's click-versus-drag rule: a pointer that moved less than 3 screen pixels is a click. The SDK keeps it in
 * a module with no type declarations, so it is repeated here (spec 50).
 */
export function isPastPointerDragThreshold(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  threshold = 3,
): boolean {
  const dx = currentX - startX
  const dy = currentY - startY
  return dx * dx + dy * dy >= threshold * threshold
}

/** The drag `startMarquee` records: where it began and the open container it began in. */
interface MarqueeDrag {
  startX: number
  startY: number
  containerId?: string
  selectsSection: boolean
}

/** Whether the two rectangles share any area. Strict, so a rectangle that only touches an edge selects nothing. */
export function intersects(a: Rect, b: Rect): boolean {
  return a.x + a.width > b.x && a.x < b.x + b.width && a.y + a.height > b.y && a.y < b.y + b.height
}

/**
 * The layers a marquee selects: the visible, unlocked children of the scope it started in (or of the page), whose
 * bounds share any area with the rectangle. A page-level drag selects top-level layers, not their children. A
 * rectangle with no area (a straight drag) selects nothing, as a click does (spec 50).
 */
export function marqueeHits(
  graph: Editor['graph'],
  scopeId: string | null,
  pageId: string,
  rect: Rect,
): string[] {
  if (rect.width === 0 || rect.height === 0) return []
  const hits: string[] = []
  for (const node of graph.getChildren(scopeId ?? pageId)) {
    if (!node.visible || node.locked) continue
    if (intersects(rect, getAxisAlignedWorldBounds(node, graph))) hits.push(node.id)
  }
  return hits
}

export function handleMarqueeMove(editor: Editor, d: MarqueeDrag, cx: number, cy: number): void {
  const rect: Rect = {
    x: Math.min(d.startX, cx),
    y: Math.min(d.startY, cy),
    width: Math.abs(cx - d.startX),
    height: Math.abs(cy - d.startY),
  }
  const scopeId = d.containerId ?? editor.state.enteredContainerId ?? null
  editor.select(marqueeHits(editor.graph, scopeId, editor.state.currentPageId, rect))
  editor.setMarquee(rect)
}

/**
 * Ends a marquee; a click on a section's empty area, without a drag, selects it when nothing was selected, as in
 * Figma, where the same click with a selection only deselects.
 */
export function finishMarquee(editor: Editor, d: MarqueeDrag): void {
  const container = d.containerId ? editor.graph.getNode(d.containerId) : undefined
  const marquee = editor.state.marquee
  const zoom = editor.state.zoom
  if (
    !(!!marquee && isPastPointerDragThreshold(0, 0, marquee.width * zoom, marquee.height * zoom)) &&
    d.selectsSection &&
    container?.type === 'SECTION'
  ) {
    editor.select([container.id])
  }
  editor.setMarquee(null)
}
