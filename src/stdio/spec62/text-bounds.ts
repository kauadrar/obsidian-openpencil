// Spec 68 R1: Text bounds recompute helper shared by update_node and batch_update.
import { sizeAutoResizingText } from '@open-pencil/core/layout'
import { graphOf } from '@open-pencil/core/figma-api'
import type { SceneGraph } from '@open-pencil/scene-graph'

export interface TextBoundsResult {
  width: number
  height: number
}

/**
 * Recomputes a TEXT node's bounds using @open-pencil/core's sizeAutoResizingText.
 * - WIDTH_AND_HEIGHT: updates width and height to measured bounds.
 * - HEIGHT: keeps width, updates height at current width.
 * - NONE / TRUNCATE: keeps width and height unchanged (updates derivedTextHeight only).
 * Returns the post-recompute { width, height }, or null if the node is missing or not TEXT.
 */
export function recomputeTextBounds(graph: SceneGraph, nodeId: string): TextBoundsResult | null {
  const node = graph.getNode(nodeId)
  if (!node || node.type !== 'TEXT') return null

  if (node.textAutoResize === 'WIDTH_AND_HEIGHT' && node.text === '') {
    // Let core measure line height first, then read back the resulting bounds.
    sizeAutoResizingText(graph, nodeId)
    const after = graph.getNode(nodeId)
    return after ? { width: after.width, height: after.height } : null
  }

  sizeAutoResizingText(graph, nodeId)
  const after = graph.getNode(nodeId)
  return after ? { width: after.width, height: after.height } : null
}

/**
 * Safe wrapper for code paths that may receive either a real FigmaAPI instance (bound to a
 * SceneGraph) or a lightweight mock object in unit tests.
 */
export function safeRecomputeTextBounds(figma: unknown, nodeId: string): TextBoundsResult | null {
  if (!figma || typeof figma !== 'object') return null
  try {
    const graph = graphOf(figma)
    return recomputeTextBounds(graph, nodeId)
  } catch {
    return null
  }
}
