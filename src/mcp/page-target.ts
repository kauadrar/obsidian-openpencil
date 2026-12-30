// Spec 65: Page addressing, page switching, and alias/filter helpers.
// Pure module: no Vue, Obsidian, or Node imports so live editor, headless stdio, and node tests share it.
import { mcpError } from './errors.ts'
import { normalizeTargetPath } from './target.ts'

export interface MinimalPageNode {
  id: string
  name: string
  type: string
  parentId?: string | null
}

export interface MinimalPageGraph {
  getPages(): MinimalPageNode[]
  getNode(id: string): MinimalPageNode | null | undefined
}

export interface MinimalFigmaPageApi {
  currentPage: { id: string; name: string }
  getNodeById(id: string): unknown
  setCurrentPageAsync?(page: unknown): Promise<void>
}

const NODE_ARG_KEYS = ['parent_id', 'root_id', 'replace_id', 'id'] as const

/** Walks `parentId` links to find the owning CANVAS node ID for `nodeId`, or null if missing. */
export function getOwningPageId(graph: MinimalPageGraph, nodeId: string): string | null {
  let current = graph.getNode(nodeId)
  const seen = new Set<string>()
  while (current) {
    if (seen.has(current.id)) return null
    seen.add(current.id)
    if (current.type === 'CANVAS') return current.id
    if (!current.parentId) return null
    current = graph.getNode(current.parentId)
  }
  return null
}

/**
 * Validates and resolves an explicit `page_id` against `CANVAS` nodes in `graph` (ID only, never name).
 * Empty/whitespace string is rejected as `INVALID_ARGUMENT` (min length 1), never treated as absent.
 */
export function resolveStrictPageId(
  graph: MinimalPageGraph,
  rawPageId: unknown,
  documentId?: string,
): string | undefined {
  if (rawPageId === undefined) return undefined
  if (typeof rawPageId !== 'string' || rawPageId.trim().length === 0) {
    throw mcpError('INVALID_ARGUMENT', 'page_id must be a non-empty string')
  }
  const pageId = rawPageId.trim()
  const node = graph.getNode(pageId)
  const isCanvas = Boolean(node && node.type === 'CANVAS' && graph.getPages().some((p) => p.id === pageId))
  if (!isCanvas) {
    const docLabel = documentId && documentId.trim() ? documentId.trim() : 'active'
    throw mcpError('PAGE_NOT_FOUND', `Page "${pageId}" not found in document "${docLabel}"`)
  }
  return pageId
}

/**
 * Checks that any node ID arguments (`parent_id`, `root_id`, `replace_id`, `id`) present in `args`
 * belong to `pageId` when they exist in `graph`. Throws `PAGE_MISMATCH` on cross-page reference.
 */
export function assertNodeArgsOnPage(
  graph: MinimalPageGraph,
  pageId: string,
  args: Record<string, unknown>,
  keys: readonly string[] = NODE_ARG_KEYS,
): void {
  for (const key of keys) {
    const raw = args[key]
    if (typeof raw !== 'string' || !raw.trim()) continue
    const nodeId = raw.trim()
    const node = graph.getNode(nodeId)
    if (!node) continue
    const owner = getOwningPageId(graph, nodeId)
    if (owner && owner !== pageId) {
      throw mcpError('PAGE_MISMATCH', `Node "${nodeId}" is not on page "${pageId}"`)
    }
  }
}

/**
 * Resolves `page_id` (if given) and applies it to the ephemeral `FigmaAPI` instance so every tool
 * that reads or writes `figma.currentPage` honors the requested page.
 * When `page_id` is omitted and `fallbackCurrentPageId` is provided, sets `figma.currentPage` to
 * that page so live calls always reflect the editor's active page.
 */
export function applyTargetPage(
  graph: MinimalPageGraph,
  figma: MinimalFigmaPageApi,
  args: Record<string, unknown>,
  options?: { documentId?: string; fallbackCurrentPageId?: string; checkNodeArgs?: boolean },
): string | undefined {
  const requestedPageId = resolveStrictPageId(graph, args.page_id, options?.documentId)
  const targetPageId = requestedPageId ?? options?.fallbackCurrentPageId
  if (requestedPageId && options?.checkNodeArgs !== false) {
    assertNodeArgsOnPage(graph, requestedPageId, args)
  }
  if (targetPageId) {
    const pageProxy = figma.getNodeById(targetPageId)
    if (pageProxy) {
      figma.currentPage = pageProxy as { id: string; name: string }
    }
  }
  return requestedPageId
}

/** Resolves `switch_page` arguments (`page` by name or ID, `page_id` by ID only). */
export function resolveSwitchPageTarget(
  graph: MinimalPageGraph,
  args: { page?: unknown; page_id?: unknown },
  documentId?: string,
): { id: string; name: string } {
  const hasPage = args.page !== undefined
  const hasPageId = args.page_id !== undefined
  if (!hasPage && !hasPageId) {
    throw mcpError('INVALID_ARGUMENT', 'switch_page requires "page" or "page_id"')
  }
  const docLabel = documentId && documentId.trim() ? documentId.trim() : 'active'

  let fromId: MinimalPageNode | undefined
  if (hasPageId) {
    const resolvedId = resolveStrictPageId(graph, args.page_id, documentId)!
    fromId = graph.getPages().find((p) => p.id === resolvedId)
  }

  let fromPage: MinimalPageNode | undefined
  if (hasPage) {
    if (typeof args.page !== 'string' || args.page.trim().length === 0) {
      throw mcpError('INVALID_ARGUMENT', 'page must be a non-empty string')
    }
    const pageVal = args.page.trim()
    const pages = graph.getPages()
    fromPage = pages.find((p) => p.name === pageVal) ?? pages.find((p) => p.id === pageVal)
    if (!fromPage) {
      throw mcpError('PAGE_NOT_FOUND', `Page "${pageVal}" not found in document "${docLabel}"`)
    }
  }

  if (fromPage && fromId && fromPage.id !== fromId.id) {
    throw mcpError(
      'ARGUMENT_CONFLICT',
      `"page" and "page_id" disagree: page=${String(args.page)}, page_id=${String(args.page_id)}`,
    )
  }

  const target = fromId ?? fromPage!
  return { id: target.id, name: target.name }
}

/** Normalizes `get_page_tree` `depth` / `max_depth` aliases (Spec 65 decision 4). */
export function normalizeGetPageTreeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const hasDepth = args.depth !== undefined
  const hasMaxDepth = args.max_depth !== undefined
  if (hasDepth && hasMaxDepth && args.depth !== args.max_depth) {
    throw mcpError(
      'ARGUMENT_CONFLICT',
      `"depth" and "max_depth" disagree: depth=${String(args.depth)}, max_depth=${String(args.max_depth)}`,
    )
  }
  const next: Record<string, unknown> = { ...args }
  if (hasMaxDepth) {
    const raw = args.max_depth
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
      throw mcpError('INVALID_ARGUMENT', `max_depth must be an integer >= 1`)
    }
    next.depth = raw
    delete next.max_depth
  }
  return next
}

/**
 * The arguments a core tool accepts. `page_id` has already picked the page (`applyTargetPage`), and a tool whose
 * strict input does not declare it would reject it ("Invalid key: Expected never").
 */
export function coreToolArgs(
  tool: { name: string; input: unknown },
  args: Record<string, unknown>,
): Record<string, unknown> {
  const next = tool.name === 'get_page_tree' ? normalizeGetPageTreeArgs(args) : args
  const entries = (tool.input as { entries?: object }).entries
  if (next.page_id === undefined || (entries && 'page_id' in entries)) return next
  const { page_id: _pageId, ...rest } = next
  return rest
}

/** Filters `list_recent_documents` entries by optional `document_id` / `path` (Spec 65 decision 7). */
export function filterRecentDocuments<T extends { path: string; name: string }>(
  files: readonly T[],
  args: { document_id?: unknown; path?: unknown; agent_name?: unknown },
): T[] {
  const docIdRaw = typeof args.document_id === 'string' && args.document_id.trim() ? args.document_id.trim() : undefined
  const pathRaw = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : undefined
  const docIdNorm = docIdRaw ? normalizeTargetPath(docIdRaw) : undefined
  const pathNorm = pathRaw ? normalizeTargetPath(pathRaw) : undefined
  if (docIdNorm && pathNorm && docIdNorm !== pathNorm) {
    throw mcpError(
      'DOCUMENT_MISMATCH',
      `document_id ("${docIdNorm}") and path ("${pathNorm}") refer to different documents`,
    )
  }
  const target = docIdNorm ?? pathNorm
  if (!target) return [...files]
  const match = files.find((f) => normalizeTargetPath(f.path) === target || f.name === target)
  return match ? [match] : []
}
