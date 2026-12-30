// export_image wired to the headless renderer, shared by the editor's live executor and the stdio bridge (spec 35).
// No Node imports, so the editor bundle can use it without loading the stdio path's font scanning.
import type { FigmaAPI } from '@open-pencil/core/figma-api'
import { exportBounds, headlessRenderNodes, rasterSize } from '@open-pencil/core/io/formats/raster'

type Graph = Parameters<typeof headlessRenderNodes>[0]

/**
 * Pixel size at scale 1 of what an export of `ids` draws, overflow of unclipped frames included.
 * Null when they draw nothing.
 */
export function renderedSize(graph: Graph, ids: string[]): { width: number; height: number } | null {
  const bounds = exportBounds(graph, ids)
  return bounds ? rasterSize(bounds, 1) : null
}

/** The page a node belongs to, found by walking up its parents; null when the id is unknown. */
export function pageOf(figma: FigmaAPI, id: string): string | null {
  let node = figma.getNodeById(id) as { id: string; type: string; parent?: unknown } | null
  while (node && node.type !== 'PAGE') node = (node.parent as typeof node) ?? null
  return node ? node.id : null
}

export function wireExportImage(figma: FigmaAPI, graph: Graph): void {
  figma.exportImage = async (ids, options) => {
    const pageId = ids.length > 0 ? pageOf(figma, ids[0]) : null
    if (!pageId) return null
    return headlessRenderNodes(graph, pageId, ids, { scale: options.scale, format: options.format })
  }
}
