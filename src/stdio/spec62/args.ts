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
  layoutMode?: string
  layoutWrap?: string
  itemSpacing?: number | null
  counterAxisSpacing?: number | null
  paddingTop?: number | null
  paddingRight?: number | null
  paddingBottom?: number | null
  paddingLeft?: number | null
  children?: readonly MinimalSpacingNode[]
}

const NON_CONTAINER_TYPES = new Set(['TEXT', 'VECTOR', 'LINE', 'STAR', 'POLYGON', 'ELLIPSE', 'RECTANGLE', 'ROUNDED_RECTANGLE'])

function addCount(map: Map<number, number>, value: number | null | undefined): void {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const rounded = roundSpacing(value)
    map.set(rounded, (map.get(rounded) ?? 0) + 1)
  }
}

/**
 * Spec 62 Items 2.3 & 8: Subtree-scoped `analyze_spacing` with `root_id`/`id` and `grid`/`gridSize`
 * aliases plus float rounding.
 */
export function analyzeSpacingScoped(
  figma: {
    currentPage: MinimalSpacingNode
    getNodeById: (id: string) => MinimalSpacingNode | null
  },
  rawArgs: ScopedSpacingArgs,
): RawSpacingResult | { code: string; error: string } {
  const aliased = resolveAliases('analyze_spacing', rawArgs as Record<string, unknown>)
  if (!aliased.ok) return aliased.error

  const grid = aliased.args.grid !== undefined ? Number(aliased.args.grid) : 8
  if (!Number.isFinite(grid) || grid <= 0) {
    return { code: 'INVALID_ARGUMENT', error: `'grid' must be a positive number; got ${String(aliased.args.grid)}` }
  }

  const rootId = typeof aliased.args.root_id === 'string' ? aliased.args.root_id : undefined
  let root: MinimalSpacingNode = figma.currentPage
  let scope: { id: string; name: string; type: string } | null = null

  if (rootId !== undefined) {
    const found = figma.getNodeById(rootId)
    if (!found) {
      return { code: 'NODE_NOT_FOUND', error: `Node not found: ${rootId}` }
    }
    if (NON_CONTAINER_TYPES.has(found.type) && (!found.children || found.children.length === 0)) {
      return { code: 'NOT_A_CONTAINER', error: `Node '${rootId}' (${found.type}) is not a container.` }
    }
    root = found
    scope = { id: found.id, name: found.name, type: found.type }
  }

  const gapMap = new Map<number, number>()
  const paddingMap = new Map<number, number>()
  let totalNodes = 0

  const stack: MinimalSpacingNode[] = [root]
  while (stack.length > 0) {
    const node = stack.pop()!
    totalNodes++
    if (node.layoutMode && node.layoutMode !== 'NONE') {
      addCount(gapMap, node.itemSpacing)
      if (node.layoutWrap === 'WRAP') addCount(gapMap, node.counterAxisSpacing)
      addCount(paddingMap, node.paddingTop)
      addCount(paddingMap, node.paddingRight)
      addCount(paddingMap, node.paddingBottom)
      addCount(paddingMap, node.paddingLeft)
    }
    if (node.children) {
      for (const child of node.children) stack.push(child)
    }
  }

  const gaps = [...gapMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => ({ value, count, onGrid: isOnGrid(value, grid) }))
  const paddings = [...paddingMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => ({ value, count, onGrid: isOnGrid(value, grid) }))

  return {
    scope,
    totalNodes,
    gridSize: grid,
    gaps,
    paddings,
    offGridGaps: gaps.filter((g) => !g.onGrid).map((g) => g.value),
    offGridPaddings: paddings.filter((p) => !p.onGrid).map((p) => p.value),
  }
}
