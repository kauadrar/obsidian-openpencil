// Pure live-reload frame cache invalidation helper for Present mode (Spec 59).
// No Vue or CanvasKit imports so tests run directly in Node.
import type { SceneGraph } from '@open-pencil/scene-graph'

function isDescendantOf(graph: SceneGraph, nodeId: string, ancestorId: string): boolean {
  let cur = graph.getNode(nodeId)
  let guard = 0
  while (cur && guard < 10_000) {
    if (cur.id === ancestorId) return true
    if (!cur.parentId) return false
    cur = graph.getNode(cur.parentId)
    guard++
  }
  return false
}

/**
 * Returns cached frame IDs that should be invalidated/re-exported for a set of dirty node IDs.
 * Callers should include `parentId` on `node:deleted` (and `oldParentId` / `previousParentId` on
 * reparent/reorder) because deleted nodes are already absent from the graph when events fire.
 */
export function findInvalidatedFrameIds(
  graph: SceneGraph,
  cachedFrameIds: readonly string[],
  dirtyNodeIds: Iterable<string>,
): string[] {
  const dirty = Array.from(dirtyNodeIds)
  if (dirty.length === 0) return []
  const out: string[] = []
  for (const frameId of cachedFrameIds) {
    if (!graph.getNode(frameId)) continue
    if (dirty.some((id) => id === frameId || isDescendantOf(graph, id, frameId))) {
      out.push(frameId)
    }
  }
  return out
}
