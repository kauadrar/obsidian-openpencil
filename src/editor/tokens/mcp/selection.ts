// Spec 66 R2: Selection sync contract helpers and Valibot schemas for
// set_selection, get_selection, and switch_page.
// No Vue imports so unit tests run directly in Node.
import type { SceneGraph } from '@open-pencil/scene-graph'
import * as v from 'valibot'

export const MAX_SELECTION_IDS = 5_000

const commonDocArgs = {
  document_id: v.optional(v.string()),
  path: v.optional(v.string()),
  page_id: v.optional(v.string()),
}

export interface SelectionToolDef {
  name: string
  description: string
  mutates: boolean
  schema: ReturnType<typeof v.strictObject>
}

export const ENHANCED_SELECTION_TOOLS: readonly string[] = [
  'set_selection',
  'get_selection',
  'switch_page',
]

export const SELECTION_MCP_TOOLS: readonly SelectionToolDef[] = [
  {
    name: 'set_selection',
    mutates: true,
    description:
      'Replace the current selection atomically with the given node IDs on the active page (de-duplicated in request order). Pass an empty array to clear selection.',
    schema: v.strictObject({
      ...commonDocArgs,
      ids: v.array(v.string()),
    }),
  },
  {
    name: 'get_selection',
    mutates: false,
    description: 'Return the current selection IDs in order and total count.',
    schema: v.strictObject({
      ...commonDocArgs,
    }),
  },
  {
    name: 'switch_page',
    mutates: true,
    description: 'Switch to a different page by name or ID and clear the current selection.',
    schema: v.strictObject({
      ...commonDocArgs,
      page: v.string(),
    }),
  },
]

function findOwningPage(graph: SceneGraph, nodeId: string): { id: string; name: string } | null {
  let cursor = graph.getNode(nodeId)
  const visited = new Set<string>()
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id)
    if (cursor.type === 'CANVAS') {
      return { id: cursor.id, name: cursor.name }
    }
    if (!cursor.parentId) break
    cursor = graph.getNode(cursor.parentId)
  }
  return null
}

export type SelectionValidationResult =
  | { ok: true; ids: string[] }
  | { ok: false; code: 'INVALID_VALUE' | 'SELECTION_ID_NOT_FOUND'; field: string; reason: string; error: string }

/**
 * Validates `ids` for `set_selection` atomically against `activePageId`.
 * Deduplicates while preserving first-occurrence request order.
 */
export function validateSelectionIds(
  graph: SceneGraph,
  activePageId: string,
  rawIds: unknown,
): SelectionValidationResult {
  if (!Array.isArray(rawIds)) {
    const reason = 'ids must be an array of node id strings'
    return { ok: false, code: 'INVALID_VALUE', field: 'ids', reason, error: reason }
  }
  if (rawIds.length > MAX_SELECTION_IDS) {
    const reason = 'max 5000 ids per call'
    return { ok: false, code: 'INVALID_VALUE', field: 'ids', reason, error: reason }
  }

  const seen = new Set<string>()
  const deduped: string[] = []
  for (const raw of rawIds) {
    if (typeof raw !== 'string') {
      const reason = 'ids must contain only strings'
      return { ok: false, code: 'INVALID_VALUE', field: 'ids', reason, error: reason }
    }
    const node = graph.getNode(raw)
    if (!node || node.type === 'CANVAS') {
      const reason = `Node "${raw}" not found`
      return { ok: false, code: 'SELECTION_ID_NOT_FOUND', field: 'ids', reason, error: reason }
    }
    const owner = findOwningPage(graph, raw)
    if (owner && owner.id !== activePageId) {
      const reason = `node is on page ${owner.name}; switch page first`
      return { ok: false, code: 'SELECTION_ID_NOT_FOUND', field: 'ids', reason, error: reason }
    }
    if (!seen.has(raw)) {
      seen.add(raw)
      deduped.push(raw)
    }
  }

  return { ok: true, ids: deduped }
}

export function selectionResponse(ids: readonly string[]): { selection: string[]; total: number } {
  return { selection: [...ids], total: ids.length }
}
