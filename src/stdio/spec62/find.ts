// Spec 62 Item 5 & Spec 68 R4: Unified `find_nodes` with glob matching, subtree/direct-child
// scoping, `parent_id`/`parentId`/`rootFrameId`, and pagination (`total`, `returned`, `truncated`,
// `nextOffset`).
import { resolveAliases } from './args.ts'

export type NameMatchMode = 'auto' | 'substring' | 'glob' | 'exact'

export interface FindNodesEnhancedArgs {
  name?: string
  name_match?: NameMatchMode
  type?: string
  root_id?: string
  rootFrameId?: string
  parent_id?: string
  parentId?: string
  limit?: number
  offset?: number
}

export interface FindNodesEnhancedEntry {
  id: string
  name: string
  type: string
  parent_id: string | null
  parentId: string | null
  rootFrameId: string | null
}

export interface FindNodesEnhancedResult {
  matches: FindNodesEnhancedEntry[]
  nodes: FindNodesEnhancedEntry[]
  count: number
  total: number
  returned: number
  offset: number
  truncated: boolean
  nextOffset: number | null
  page: string
  warnings?: Array<{ code: 'NOT_A_CONTAINER'; message: string }>
}

interface MinimalFindNode {
  id: string
  name: string
  type: string
  parent?: MinimalFindNode | null
  children?: readonly MinimalFindNode[]
}

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 1000
export const ALLOWED_FIND_NODE_TYPES: ReadonlySet<string> = new Set([
  'FRAME',
  'RECTANGLE',
  'ELLIPSE',
  'TEXT',
  'LINE',
  'STAR',
  'POLYGON',
  'SECTION',
  'GROUP',
  'COMPONENT',
  'INSTANCE',
  'VECTOR',
  'ROUNDED_RECTANGLE',
])

const CONTAINER_TYPES = new Set([
  'PAGE',
  'CANVAS',
  'FRAME',
  'GROUP',
  'SECTION',
  'COMPONENT',
  'COMPONENT_SET',
  'INSTANCE',
  'SLOT',
  'BOOLEAN_OPERATION',
])

/**
 * Compiles a case-insensitive anchored glob pattern (`*` -> any run, `?` -> single char,
 * all other regex metacharacters escaped literally).
 */
export function compileGlob(pattern: string): RegExp {
  let regex = '^'
  for (const ch of pattern) {
    if (ch === '*') regex += '.*'
    else if (ch === '?') regex += '.'
    else regex += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  regex += '$'
  return new RegExp(regex, 'i')
}

export function buildNameMatcher(name: string | undefined, mode: NameMatchMode): ((n: string) => boolean) | null {
  if (!name) return null
  const effective: NameMatchMode =
    mode === 'auto' ? (name.includes('*') || name.includes('?') ? 'glob' : 'substring') : mode
  if (effective === 'glob') {
    const re = compileGlob(name)
    return (candidate) => re.test(candidate)
  }
  const lower = name.toLowerCase()
  if (effective === 'exact') {
    return (candidate) => candidate.toLowerCase() === lower
  }
  return (candidate) => candidate.toLowerCase().includes(lower)
}

function rootFrameIdOf(node: MinimalFindNode): string | null {
  let current: MinimalFindNode | null | undefined = node
  let lastFrame: string | null = null
  while (current && current.type !== 'PAGE' && current.type !== 'CANVAS' && current.type !== 'DOCUMENT') {
    if (current.type === 'FRAME' || current.type === 'COMPONENT' || current.type === 'INSTANCE' || current.type === 'SECTION') {
      lastFrame = current.id
    }
    current = current.parent
  }
  return lastFrame
}

export function findNodesEnhanced(
  figma: {
    currentPage: MinimalFindNode
    getNodeById: (id: string) => MinimalFindNode | null
  },
  rawArgs: FindNodesEnhancedArgs,
): FindNodesEnhancedResult | { ok: false; code: string; error: string } {
  const aliased = resolveAliases('find_nodes', rawArgs as Record<string, unknown>)
  if (!aliased.ok) return { ok: false, ...aliased.error }

  const args = aliased.args as FindNodesEnhancedArgs
  const rootId = typeof args.root_id === 'string' ? args.root_id : undefined
  const parentId = typeof args.parent_id === 'string' ? args.parent_id : undefined

  if (rootId !== undefined && parentId !== undefined) {
    return {
      ok: false,
      code: 'CONFLICTING_ARGUMENTS',
      error: "Cannot specify both 'root_id' and 'parent_id'. Use 'root_id' for subtree search or 'parent_id' for direct children.",
    }
  }

  const typeFilter = args.type
  if (typeFilter !== undefined && !ALLOWED_FIND_NODE_TYPES.has(typeFilter)) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      error: `Invalid node type '${typeFilter}'. Allowed: ${[...ALLOWED_FIND_NODE_TYPES].join(', ')}.`,
    }
  }

  const rawLimit = args.limit ?? DEFAULT_LIMIT
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(rawLimit)))
  const offset = Math.max(0, Math.floor(args.offset ?? 0))
  const mode: NameMatchMode = args.name_match ?? 'auto'
  const matchesName = buildNameMatcher(args.name, mode)

  const pageName = figma.currentPage.name

  const scopeId = parentId ?? rootId
  let scopeRoot: MinimalFindNode = figma.currentPage
  if (scopeId !== undefined) {
    const found = figma.getNodeById(scopeId)
    if (!found) {
      return { ok: false, code: 'NODE_NOT_FOUND', error: `Node not found: ${scopeId}` }
    }
    if (!CONTAINER_TYPES.has(found.type) && (!found.children || found.children.length === 0)) {
      return {
        matches: [],
        nodes: [],
        count: 0,
        total: 0,
        returned: 0,
        offset,
        truncated: false,
        nextOffset: null,
        page: pageName,
        warnings: [
          {
            code: 'NOT_A_CONTAINER',
            message: `Node '${scopeId}' (${found.type}) cannot contain child nodes.`,
          },
        ],
      }
    }
    scopeRoot = found
  }

  const matches: FindNodesEnhancedEntry[] = []
  let total = 0

  const visit = (node: MinimalFindNode, currentParentId: string | null) => {
    if (typeFilter && node.type !== typeFilter) return
    if (matchesName && !matchesName(node.name)) return
    const index = total
    total++
    if (index >= offset && matches.length < limit) {
      const pid = node.parent?.id ?? currentParentId
      const rootFrameId = rootFrameIdOf(node)
      matches.push({
        id: node.id,
        name: node.name,
        type: node.type,
        parent_id: pid,
        parentId: pid,
        rootFrameId,
      })
    }
  }

  if (parentId !== undefined) {
    for (const child of scopeRoot.children ?? []) {
      visit(child, scopeRoot.id)
    }
  } else {
    // Iterative DFS over descendants (excluding the scope root itself, matching Figma findAll).
    const stack: Array<{ node: MinimalFindNode; parentId: string | null }> = []
    const rootChildren = scopeRoot.children ?? []
    for (let i = rootChildren.length - 1; i >= 0; i--) {
      stack.push({ node: rootChildren[i], parentId: scopeRoot.id })
    }
    while (stack.length > 0) {
      const { node, parentId: pid } = stack.pop()!
      visit(node, pid)
      if (node.children && node.children.length > 0) {
        for (let i = node.children.length - 1; i >= 0; i--) {
          stack.push({ node: node.children[i], parentId: node.id })
        }
      }
    }
  }

  const returned = matches.length
  const truncated = returned < total - offset
  const nextOffset = truncated ? offset + returned : null

  return {
    matches,
    nodes: matches,
    count: total,
    total,
    returned,
    offset,
    truncated,
    nextOffset,
    page: pageName,
  }
}
