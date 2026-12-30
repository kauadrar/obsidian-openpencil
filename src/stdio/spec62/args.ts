// Spec 62 Items 2 & 8: Parameter alias resolution, unknown-argument hints (Levenshtein),
// and float-safe spacing rounding / grid compliance.

export const TOOL_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  get_page_tree: {
    max_depth: 'depth',
  },
  analyze_spacing: {
    id: 'root_id',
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

export interface RawSpacingValue {
  value: number
  count: number
  onGrid: boolean
}

export interface RawSpacingResult {
  totalNodes: number
  gridSize: number
  gaps: RawSpacingValue[]
  paddings: RawSpacingValue[]
  offGridGaps: number[]
  offGridPaddings: number[]
  scope?: { id: string; name: string; type: string } | null
  spacing?: { values: number[]; bound: number; unbound: number; coverage_pct: number | null }
  radii?: { values: number[]; bound: number; unbound: number; coverage_pct: number | null }
  numeric_variable_binding?: { bound: number; unbound: number; coverage_pct: number | null }
}

function normalizeSpacingList(items: readonly RawSpacingValue[], grid: number): RawSpacingValue[] {
  const counts = new Map<number, number>()
  for (const item of items) {
    const rounded = roundSpacing(item.value)
    counts.set(rounded, (counts.get(rounded) ?? 0) + item.count)
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => ({ value, count, onGrid: isOnGrid(value, grid) }))
}

/** Normalizes an `analyze_spacing` result by rounding float noise and recomputing `onGrid`. */
export function normalizeSpacingResult(result: RawSpacingResult): RawSpacingResult {
  const grid = result.gridSize
  const gaps = normalizeSpacingList(result.gaps, grid)
  const paddings = normalizeSpacingList(result.paddings, grid)
  return {
    ...result,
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
}

interface MinimalSpacingNode {
  id: string
  name: string
  type: string
  parent?: MinimalSpacingNode | null
  layoutMode?: string
  layoutWrap?: string
  itemSpacing?: number | null
  counterAxisSpacing?: number | null
  paddingTop?: number | null
  paddingRight?: number | null
  paddingBottom?: number | null
  paddingLeft?: number | null
  cornerRadius?: number | null
  topLeftRadius?: number | null
  topRightRadius?: number | null
  bottomLeftRadius?: number | null
  bottomRightRadius?: number | null
  boundVariables?: Record<string, string | undefined>
  children?: readonly MinimalSpacingNode[]
}

const RADIUS_FIELDS = [
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomLeftRadius',
  'bottomRightRadius',
] as const

const NON_CONTAINER_TYPES = new Set(['TEXT', 'VECTOR', 'LINE', 'STAR', 'POLYGON', 'ELLIPSE', 'RECTANGLE', 'ROUNDED_RECTANGLE'])

function computePct(bound: number, unbound: number): number | null {
  const total = bound + unbound
  if (total === 0) return null
  return Math.round((bound / total) * 1000) / 10
}

function isWithinSubtree(candidate: MinimalSpacingNode, root: MinimalSpacingNode): boolean {
  if (candidate.id === root.id) return true
  const stack: MinimalSpacingNode[] = [root]
  const visited = new Set<string>()
  while (stack.length > 0) {
    const node = stack.pop()!
    if (visited.has(node.id)) continue
    visited.add(node.id)
    if (node.id === candidate.id) return true
    if (node.children) {
      for (const child of node.children) stack.push(child)
    }
  }
  return false
}

function addCount(map: Map<number, number>, value: number | null | undefined): void {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const rounded = roundSpacing(value)
    map.set(rounded, (map.get(rounded) ?? 0) + 1)
  }
}

/**
 * Spec 62 / Spec 66 R3: Subtree-scoped `analyze_spacing` with `root_id`/`id` scoping,
 * `grid`/`gridSize` alias, float rounding, radii, and numeric variable binding coverage.
 */
export function analyzeSpacingScoped(
  figma: {
    currentPage: MinimalSpacingNode
    getNodeById: (id: string) => MinimalSpacingNode | null
  },
  rawArgs: ScopedSpacingArgs,
): RawSpacingResult | { code: string; error: string } {
  const rawGrid = rawArgs.grid ?? rawArgs.gridSize
  const grid = rawGrid !== undefined ? Number(rawGrid) : 8
  if (!Number.isFinite(grid) || grid <= 0) {
    return { code: 'INVALID_ARGUMENT', error: `'grid' must be a positive number; got ${String(rawGrid)}` }
  }

  const hasId = typeof rawArgs.id === 'string' && rawArgs.id.length > 0
  const hasRootId = typeof rawArgs.root_id === 'string' && rawArgs.root_id.length > 0

  let root: MinimalSpacingNode = figma.currentPage
  let singleNodeOnly = false
  let scope: { id: string; name: string; type: string } | null = null

  if (hasRootId) {
    const foundRoot = figma.getNodeById(rawArgs.root_id!)
    if (!foundRoot) {
      return { code: 'NODE_NOT_FOUND', error: `Node not found: ${rawArgs.root_id!}` }
    }
    if (hasId) {
      const foundId = figma.getNodeById(rawArgs.id!)
      if (!foundId) {
        return { code: 'NODE_NOT_FOUND', error: `Node not found: ${rawArgs.id!}` }
      }
      if (!isWithinSubtree(foundId, foundRoot)) {
        return { code: 'SCOPE_MISMATCH', error: `Node "${foundId.id}" is not inside root_id "${foundRoot.id}"` }
      }
      root = foundId
      singleNodeOnly = true
      scope = { id: foundId.id, name: foundId.name, type: foundId.type }
    } else {
      if (NON_CONTAINER_TYPES.has(foundRoot.type) && (!foundRoot.children || foundRoot.children.length === 0)) {
        return { code: 'NOT_A_CONTAINER', error: `Node '${rawArgs.root_id!}' (${foundRoot.type}) is not a container.` }
      }
      root = foundRoot
      scope = { id: foundRoot.id, name: foundRoot.name, type: foundRoot.type }
    }
  } else if (hasId) {
    const foundId = figma.getNodeById(rawArgs.id!)
    if (!foundId) {
      return { code: 'NODE_NOT_FOUND', error: `Node not found: ${rawArgs.id!}` }
    }
    root = foundId
    singleNodeOnly = true
    scope = { id: foundId.id, name: foundId.name, type: foundId.type }
  }

  const gapMap = new Map<number, number>()
  const paddingMap = new Map<number, number>()
  const spacingValues = new Set<number>()
  const radiiValues = new Set<number>()
  let spacingBound = 0
  let spacingUnbound = 0
  let radiiBound = 0
  let radiiUnbound = 0
  let totalNodes = 0

  const trackSpacing = (field: string, value: number | null | undefined, map: Map<number, number>, boundVars: Record<string, string | undefined>) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return
    const rounded = roundSpacing(value)
    spacingValues.add(rounded)
    if (boundVars[field]) spacingBound++
    else spacingUnbound++
    addCount(map, rounded)
  }

  const stack: MinimalSpacingNode[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    totalNodes++
    const boundVars = node.boundVariables ?? {}
    if (node.layoutMode && node.layoutMode !== 'NONE') {
      trackSpacing('itemSpacing', node.itemSpacing, gapMap, boundVars)
      if (node.layoutWrap === 'WRAP') trackSpacing('counterAxisSpacing', node.counterAxisSpacing, gapMap, boundVars)
      trackSpacing('paddingTop', node.paddingTop, paddingMap, boundVars)
      trackSpacing('paddingRight', node.paddingRight, paddingMap, boundVars)
      trackSpacing('paddingBottom', node.paddingBottom, paddingMap, boundVars)
      trackSpacing('paddingLeft', node.paddingLeft, paddingMap, boundVars)
    }
    for (const field of RADIUS_FIELDS) {
      const val = node[field]
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        radiiValues.add(roundSpacing(val))
        if (boundVars[field]) radiiBound++
        else radiiUnbound++
      }
    }
    if (!singleNodeOnly && node.children) {
      for (const child of node.children) stack.push(child)
    }
  }

  const gaps = [...gapMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => ({ value, count, onGrid: isOnGrid(value, grid) }))
  const paddings = [...paddingMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => ({ value, count, onGrid: isOnGrid(value, grid) }))
  const numericBound = spacingBound + radiiBound
  const numericUnbound = spacingUnbound + radiiUnbound

  return {
    scope,
    totalNodes,
    gridSize: grid,
    spacing: {
      values: [...spacingValues].sort((a, b) => a - b),
      bound: spacingBound,
      unbound: spacingUnbound,
      coverage_pct: computePct(spacingBound, spacingUnbound),
    },
    radii: {
      values: [...radiiValues].sort((a, b) => a - b),
      bound: radiiBound,
      unbound: radiiUnbound,
      coverage_pct: computePct(radiiBound, radiiUnbound),
    },
    numeric_variable_binding: {
      bound: numericBound,
      unbound: numericUnbound,
      coverage_pct: computePct(numericBound, numericUnbound),
    },
    gaps,
    paddings,
    offGridGaps: gaps.filter((g) => !g.onGrid).map((g) => g.value),
    offGridPaddings: paddings.filter((p) => !p.onGrid).map((p) => p.value),
  }
}
