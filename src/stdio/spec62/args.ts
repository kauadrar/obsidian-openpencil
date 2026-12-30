// Spec 62 Items 2 & 8, Spec 68 R5 (coordinates with Spec 66 R3):
// Parameter alias resolution, unknown-argument hints (Levenshtein), float-safe spacing rounding,
// grid compliance, and unified `analyze_spacing` with Spec 66 R3 coverage output.
import { graphOf } from '@open-pencil/core/figma-api'
import type { SceneGraph } from '@open-pencil/scene-graph'
import { RADIUS_BIND_FIELDS } from '../../editor/tokens/mcp/coverage.ts'

export const TOOL_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  get_page_tree: {
    max_depth: 'depth',
  },
  analyze_spacing: {
    gridSize: 'grid',
  },
  find_nodes: {
    parentId: 'parent_id',
    rootFrameId: 'root_id',
  },
}

export interface UnknownArgumentError {
  code: 'UNKNOWN_ARGUMENT'
  error: string
  argument: string
  suggestions: string[]
  accepted: string[]
}

export interface ConflictingArgumentsError {
  code: 'CONFLICTING_ARGUMENTS'
  error: string
}

function normalizeName(name: string): string {
  return name.toLowerCase().replaceAll('_', '')
}

export function levenshtein(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  const prev = new Array<number>(n + 1)
  const curr = new Array<number>(n + 1)
  for (let j = 0; j <= n; j++) prev[j] = j
  for (let i = 1; i <= m; i++) {
    curr[0] = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j]
  }
  return prev[n]
}

export function suggestClosestNames(
  name: string,
  candidates: readonly string[],
  maxDistance = 2,
): string[] {
  const norm = normalizeName(name)
  const ranked: Array<{ name: string; distance: number }> = []
  for (const candidate of candidates) {
    const distance = levenshtein(norm, normalizeName(candidate))
    if (distance <= maxDistance) {
      ranked.push({ name: candidate, distance })
    }
  }
  ranked.sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
  return ranked.map((entry) => entry.name)
}

export function unknownArgumentError(
  toolName: string,
  argument: string,
  accepted: readonly string[],
  aliasMap?: Readonly<Record<string, string>>,
): UnknownArgumentError {
  const aliases = aliasMap ?? TOOL_ALIASES[toolName]
  const aliasTarget = aliases?.[argument]
  const suggestions = aliasTarget
    ? [aliasTarget]
    : suggestClosestNames(argument, accepted, 2)
  const hint =
    suggestions.length > 0 ? ` Did you mean '${suggestions[0]}'?` : ''
  return {
    code: 'UNKNOWN_ARGUMENT',
    error: `'${argument}' is not a parameter of ${toolName}.${hint}`,
    argument,
    suggestions,
    accepted: [...accepted],
  }
}

export function resolveAliases(
  toolName: string,
  rawArgs: Record<string, unknown>,
  customAliases?: Readonly<Record<string, string>>,
): { ok: true; args: Record<string, unknown> } | { ok: false; error: ConflictingArgumentsError } {
  const aliases = customAliases ?? TOOL_ALIASES[toolName] ?? {}
  const resolved: Record<string, unknown> = { ...rawArgs }
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (!(alias in resolved) || resolved[alias] === undefined) continue
    const aliasVal = resolved[alias]
    if (canonical in resolved && resolved[canonical] !== undefined && resolved[canonical] !== aliasVal) {
      return {
        ok: false,
        error: {
          code: 'CONFLICTING_ARGUMENTS',
          error: `Conflicting arguments '${alias}' (${String(aliasVal)}) and '${canonical}' (${String(resolved[canonical])}) in ${toolName}.`,
        },
      }
    }
    resolved[canonical] = aliasVal
    delete resolved[alias]
  }
  return { ok: true, args: resolved }
}

/** Round spacing values to 2 decimal places to eliminate float32 storage noise (e.g. 3.5999999046325684 -> 3.6). */
export function roundSpacing(value: number): number {
  return Math.round(value * 100) / 100
}

/** Float-safe grid compliance check for any positive grid size (integer or decimal). */
export function isOnGrid(value: number, grid: number): boolean {
  if (!Number.isFinite(value) || !Number.isFinite(grid) || grid <= 0) return false
  const rounded = roundSpacing(value)
  const ratio = rounded / grid
  return Math.abs(ratio - Math.round(ratio)) < 1e-6
}

function coveragePct(bound: number, unbound: number): number | null {
  const total = bound + unbound
  if (total === 0) return null
  return Math.round((bound / total) * 1000) / 10
}

export interface RawSpacingValue {
  value: number
  count: number
  onGrid: boolean
  boundCount?: number
}

export interface SpacingCoverageSummary {
  values: number[]
  bound: number
  unbound: number
  coverage_pct: number | null
}

export interface NumericBindingSummary {
  bound: number
  unbound: number
  coverage_pct: number | null
}

export interface RawSpacingResult {
  totalNodes: number
  gridSize: number
  grid?: number
  boundNodes?: number
  unboundNodes?: number
  gaps: RawSpacingValue[]
  paddings: RawSpacingValue[]
  offGridGaps: number[]
  offGridPaddings: number[]
  scope?: { id: string; name: string; type: string } | null
  spacing?: SpacingCoverageSummary
  radii?: SpacingCoverageSummary
  numeric_variable_binding?: NumericBindingSummary
}

function normalizeSpacingList(items: readonly RawSpacingValue[], grid: number): RawSpacingValue[] {
  const counts = new Map<number, { count: number; boundCount: number }>()
  for (const item of items) {
    const rounded = roundSpacing(item.value)
    const prev = counts.get(rounded) ?? { count: 0, boundCount: 0 }
    prev.count += item.count
    prev.boundCount += item.boundCount ?? 0
    counts.set(rounded, prev)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([value, stats]) => ({
      value,
      count: stats.count,
      ...(items.some((i) => i.boundCount !== undefined) ? { boundCount: stats.boundCount } : {}),
      onGrid: isOnGrid(value, grid),
    }))
}

/** Normalizes an `analyze_spacing` result by rounding float noise and recomputing `onGrid`. */
export function normalizeSpacingResult(result: RawSpacingResult): RawSpacingResult {
  const grid = result.gridSize
  const gaps = normalizeSpacingList(result.gaps, grid)
  const paddings = normalizeSpacingList(result.paddings, grid)
  return {
    ...result,
    grid,
    gaps,
    paddings,
    offGridGaps: gaps.filter((g) => !g.onGrid).map((g) => g.value),
    offGridPaddings: paddings.filter((p) => !p.onGrid).map((p) => p.value),
  }
}

export interface ScopedSpacingArgs {
  root_id?: string
  id?: string
  grid?: number
  gridSize?: number
  page_id?: string
}

interface MinimalSpacingNode {
  id: string
  name: string
  type: string
  layoutMode?: string
  layoutWrap?: string
  itemSpacing?: number | null
  counterAxisSpacing?: number | null
  paddingTop?: number | null
  paddingRight?: number | null
  paddingBottom?: number | null
  paddingLeft?: number | null
  cornerRadius?: number | symbol | null
  topLeftRadius?: number | symbol | null
  topRightRadius?: number | symbol | null
  bottomRightRadius?: number | symbol | null
  bottomLeftRadius?: number | symbol | null
  strokeWeight?: number | symbol | null
  boundVariables?: Readonly<Record<string, unknown>>
  children?: readonly MinimalSpacingNode[]
}

const NON_CONTAINER_TYPES = new Set(['TEXT', 'VECTOR', 'LINE', 'STAR', 'POLYGON', 'ELLIPSE', 'RECTANGLE', 'ROUNDED_RECTANGLE'])

function tryGraphOf(figma: unknown): SceneGraph | null {
  if (!figma || typeof figma !== 'object') return null
  try {
    return graphOf(figma)
  } catch {
    return null
  }
}

function isDescendantOrSelf(root: MinimalSpacingNode, targetId: string): boolean {
  const stack: MinimalSpacingNode[] = [root]
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (cur.id === targetId) return true
    if (cur.children) {
      for (const child of cur.children) stack.push(child)
    }
  }
  return false
}

function addCount(
  map: Map<number, { count: number; boundCount: number }>,
  value: number | null | undefined,
  bound: boolean,
): void {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const rounded = roundSpacing(value)
    const prev = map.get(rounded)
    if (prev) {
      prev.count++
      if (bound) prev.boundCount++
    } else {
      map.set(rounded, { count: 1, boundCount: bound ? 1 : 0 })
    }
  }
}

/**
 * Spec 68 R5 (coordinates with Spec 66 R3): Unified `analyze_spacing`.
 * - `id`: analyze this single node only.
 * - `root_id`: analyze this node and all its descendants.
 * - neither: analyze the active page (or `page_id`).
 * - both: `id` must equal `root_id` or be a descendant of it; else `SCOPE_MISMATCH`.
 * - `grid` / `gridSize`: positive number (default 8); differing values -> `INVALID_ARGUMENT`.
 */
export function analyzeSpacingScoped(
  figma: {
    currentPage: MinimalSpacingNode
    getNodeById: (id: string) => MinimalSpacingNode | null
  },
  rawArgs: ScopedSpacingArgs,
): RawSpacingResult | { ok: false; code: string; error: string } {
  if (
    rawArgs.grid !== undefined &&
    rawArgs.gridSize !== undefined &&
    Number(rawArgs.grid) !== Number(rawArgs.gridSize)
  ) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      error: `Conflicting 'grid' (${String(rawArgs.grid)}) and 'gridSize' (${String(rawArgs.gridSize)}).`,
    }
  }

  const rawGrid = rawArgs.grid ?? rawArgs.gridSize
  const grid = rawGrid !== undefined ? Number(rawGrid) : 8
  if (!Number.isFinite(grid) || grid <= 0) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      error: `'grid' must be a positive number; got ${String(rawGrid)}`,
    }
  }

  const singleId = typeof rawArgs.id === 'string' ? rawArgs.id : undefined
  const rootId = typeof rawArgs.root_id === 'string' ? rawArgs.root_id : undefined

  const graph = tryGraphOf(figma)

  let rootNode: MinimalSpacingNode | null = null
  let singleNode: MinimalSpacingNode | null = null

  if (rootId !== undefined) {
    rootNode = figma.getNodeById(rootId)
    if (!rootNode) {
      return { ok: false, code: 'NODE_NOT_FOUND', error: `Node not found: ${rootId}` }
    }
    if (NON_CONTAINER_TYPES.has(rootNode.type) && (!rootNode.children || rootNode.children.length === 0)) {
      return {
        ok: false,
        code: 'NOT_A_CONTAINER',
        error: `Node '${rootId}' (${rootNode.type}) is not a container.`,
      }
    }
  }

  if (singleId !== undefined) {
    singleNode = figma.getNodeById(singleId)
    if (!singleNode) {
      return { ok: false, code: 'NODE_NOT_FOUND', error: `Node not found: ${singleId}` }
    }
  }

  if (rootNode && singleNode) {
    if (!isDescendantOrSelf(rootNode, singleNode.id)) {
      return {
        ok: false,
        code: 'SCOPE_MISMATCH',
        error: `Node '${singleId}' is not inside subtree '${rootId}'.`,
      }
    }
  }

  let scope: { id: string; name: string; type: string } | null = null
  let nodesToAnalyze: MinimalSpacingNode[] = []

  if (singleNode) {
    // `id` alone or with valid ancestor `root_id`: single node only.
    scope = { id: singleNode.id, name: singleNode.name, type: singleNode.type }
    nodesToAnalyze = [singleNode]
  } else if (rootNode) {
    // `root_id` only: subtree (root + descendants).
    scope = { id: rootNode.id, name: rootNode.name, type: rootNode.type }
    const stack: MinimalSpacingNode[] = [rootNode]
    while (stack.length > 0) {
      const node = stack.pop()!
      nodesToAnalyze.push(node)
      if (node.children) {
        for (const child of node.children) stack.push(child)
      }
    }
  } else {
    // Neither: active page (or requested `page_id`).
    let pageNode: MinimalSpacingNode = figma.currentPage
    if (typeof rawArgs.page_id === 'string' && rawArgs.page_id.trim()) {
      const requested = figma.getNodeById(rawArgs.page_id.trim())
      if (requested) pageNode = requested
    }
    const stack: MinimalSpacingNode[] = [pageNode]
    while (stack.length > 0) {
      const node = stack.pop()!
      nodesToAnalyze.push(node)
      if (node.children) {
        for (const child of node.children) stack.push(child)
      }
    }
  }

  const gapMap = new Map<number, { count: number; boundCount: number }>()
  const paddingMap = new Map<number, { count: number; boundCount: number }>()
  const radiusMap = new Map<number, { count: number; boundCount: number }>()
  let boundNodes = 0
  let unboundNodes = 0
  let spacingBound = 0
  let spacingUnbound = 0
  let radiiBound = 0
  let radiiUnbound = 0
  let strokeWeightBound = 0
  let strokeWeightUnbound = 0

  for (const node of nodesToAnalyze) {
    const raw = graph?.getNode(node.id)
    const boundVars = (raw?.boundVariables ?? node.boundVariables ?? {}) as Record<string, string | undefined>
    const layoutMode = raw?.layoutMode ?? node.layoutMode
    const layoutWrap = raw?.layoutWrap ?? node.layoutWrap
    const itemSpacing = raw?.itemSpacing ?? node.itemSpacing
    const counterAxisSpacing = raw?.counterAxisSpacing ?? node.counterAxisSpacing
    const padTop = raw?.paddingTop ?? node.paddingTop
    const padRight = raw?.paddingRight ?? node.paddingRight
    const padBottom = raw?.paddingBottom ?? node.paddingBottom
    const padLeft = raw?.paddingLeft ?? node.paddingLeft

    let hasRelevantValue = false
    let hasAnyBinding = false

    if (layoutMode && layoutMode !== 'NONE') {
      if (typeof itemSpacing === 'number' && Number.isFinite(itemSpacing) && itemSpacing > 0) {
        hasRelevantValue = true
        const bound = Boolean(boundVars['itemSpacing'])
        if (bound) {
          hasAnyBinding = true
          spacingBound++
        } else {
          spacingUnbound++
        }
        addCount(gapMap, itemSpacing, bound)
      }
      if (layoutWrap === 'WRAP' && typeof counterAxisSpacing === 'number' && Number.isFinite(counterAxisSpacing) && counterAxisSpacing > 0) {
        hasRelevantValue = true
        const bound = Boolean(boundVars['counterAxisSpacing'])
        if (bound) {
          hasAnyBinding = true
          spacingBound++
        } else {
          spacingUnbound++
        }
        addCount(gapMap, counterAxisSpacing, bound)
      }
      const padFields = [
        ['paddingTop', padTop],
        ['paddingRight', padRight],
        ['paddingBottom', padBottom],
        ['paddingLeft', padLeft],
      ] as const
      for (const [field, val] of padFields) {
        if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
          hasRelevantValue = true
          const bound = Boolean(boundVars[field])
          if (bound) {
            hasAnyBinding = true
            spacingBound++
          } else {
            spacingUnbound++
          }
          addCount(paddingMap, val, bound)
        }
      }
    }

    for (const field of RADIUS_BIND_FIELDS) {
      const val = (raw as Record<string, unknown> | undefined)?.[field] ?? (node as unknown as Record<string, unknown>)[field]
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        hasRelevantValue = true
        const bound = Boolean(boundVars[field])
        if (bound) {
          hasAnyBinding = true
          radiiBound++
        } else {
          radiiUnbound++
        }
        addCount(radiusMap, val, bound)
      }
    }

    const strokeWeight = raw?.strokeWeight ?? node.strokeWeight
    if (typeof strokeWeight === 'number' && Number.isFinite(strokeWeight) && strokeWeight > 0) {
      if (boundVars['strokeWeight']) {
        hasAnyBinding = true
        strokeWeightBound++
      } else {
        strokeWeightUnbound++
      }
    }

    if (hasRelevantValue) {
      if (hasAnyBinding) boundNodes++
      else unboundNodes++
    }
  }

  const gaps = [...gapMap.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([value, stats]) => ({ value, count: stats.count, boundCount: stats.boundCount, onGrid: isOnGrid(value, grid) }))
  const paddings = [...paddingMap.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([value, stats]) => ({ value, count: stats.count, boundCount: stats.boundCount, onGrid: isOnGrid(value, grid) }))

  const spacingValues = [...new Set([...gapMap.keys(), ...paddingMap.keys()])].sort((a, b) => a - b)
  const radiiValues = [...radiusMap.keys()].sort((a, b) => a - b)
  const numericBound = spacingBound + radiiBound + strokeWeightBound
  const numericUnbound = spacingUnbound + radiiUnbound + strokeWeightUnbound

  return {
    scope,
    totalNodes: nodesToAnalyze.length,
    grid,
    gridSize: grid,
    boundNodes,
    unboundNodes,
    gaps,
    paddings,
    offGridGaps: gaps.filter((g) => !g.onGrid).map((g) => g.value),
    offGridPaddings: paddings.filter((p) => !p.onGrid).map((p) => p.value),
    spacing: {
      values: spacingValues,
      bound: spacingBound,
      unbound: spacingUnbound,
      coverage_pct: coveragePct(spacingBound, spacingUnbound),
    },
    radii: {
      values: radiiValues,
      bound: radiiBound,
      unbound: radiiUnbound,
      coverage_pct: coveragePct(radiiBound, radiiUnbound),
    },
    numeric_variable_binding: {
      bound: numericBound,
      unbound: numericUnbound,
      coverage_pct: coveragePct(numericBound, numericUnbound),
    },
  }
}
