// P1-B: Shared binding coverage traversal for analyze_spacing, analyze_colors, and list_collections.
// Single traversal helper; preserves all existing output fields additively.
import type { Effect, SceneGraph, SceneNode, VariableType } from '@open-pencil/scene-graph'
import { colorDistance, colorToHex } from '@open-pencil/scene-graph/color'
import { counterAxisSpacingOf } from '@open-pencil/scene-graph/layout'
import type { Color } from '@open-pencil/scene-graph/primitives'

const SHADOWS = new Set<Effect['type']>(['DROP_SHADOW', 'INNER_SHADOW'])

export const SPACING_BIND_FIELDS = [
  'itemSpacing',
  'counterAxisSpacing',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
] as const

export const RADIUS_BIND_FIELDS = [
  'cornerRadius',
  'topLeftRadius',
  'topRightRadius',
  'bottomLeftRadius',
  'bottomRightRadius',
] as const

export interface SpacingStatEntry {
  value: number
  count: number
  boundCount: number
  onGrid: boolean
}

export interface CollectionUsageCounts {
  COLOR: number
  FLOAT: number
  STRING: number
  BOOLEAN: number
}

function addCount(
  map: Map<number, { count: number; boundCount: number }>,
  value: number | null | undefined,
  bound: boolean,
): void {
  if (value === null || value === undefined || value <= 0) return
  const prev = map.get(value)
  if (prev) {
    prev.count++
    if (bound) prev.boundCount++
  } else {
    map.set(value, { count: 1, boundCount: bound ? 1 : 0 })
  }
}

export function computeCoveragePct(bound: number, unbound: number): number | null {
  const total = bound + unbound
  if (total === 0) return null
  return Math.round((bound / total) * 1000) / 10
}

function roundSpacingVal(value: number): number {
  return Math.round(value * 100) / 100
}

function isDescendantOrSelf(graph: SceneGraph, candidateId: string, rootId: string): boolean {
  if (candidateId === rootId) return true
  let cursor = graph.getNode(candidateId)
  const visited = new Set<string>()
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id)
    if (cursor.id === rootId) return true
    if (!cursor.parentId) break
    cursor = graph.getNode(cursor.parentId)
  }
  return false
}

function collectNodeAndDescendants(graph: SceneGraph, root: SceneNode): SceneNode[] {
  const result: SceneNode[] = []
  const stack: SceneNode[] = [root]
  const visited = new Set<string>()
  while (stack.length > 0) {
    const node = stack.pop()!
    if (visited.has(node.id)) continue
    visited.add(node.id)
    result.push(node)
    for (let i = node.childIds.length - 1; i >= 0; i--) {
      const child = graph.getNode(node.childIds[i])
      if (child) stack.push(child)
    }
  }
  return result
}

function collectSubtreeNodes(graph: SceneGraph, pageId: string): SceneNode[] {
  const result: SceneNode[] = []
  const page = graph.getNode(pageId)
  if (!page) return result
  const stack = [...page.childIds]
  while (stack.length > 0) {
    const id = stack.pop()!
    const node = graph.getNode(id)
    if (!node) continue
    result.push(node)
    for (let i = node.childIds.length - 1; i >= 0; i--) {
      stack.push(node.childIds[i])
    }
  }
  return result
}

function toSortedEntries(
  map: Map<number, { count: number; boundCount: number }>,
  gridSize: number,
): SpacingStatEntry[] {
  return [...map.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .map(([value, stats]) => ({
      value,
      count: stats.count,
      boundCount: stats.boundCount,
      onGrid: value % gridSize === 0,
    }))
}

export interface SpacingScopeOptions {
  id?: string
  root_id?: string
}

/** Shared binding-coverage computation for analyze_spacing and spec62_analyze_spacing (Spec 66 R3). */
export function computeSpacingCoverage(
  graph: SceneGraph,
  pageId: string,
  gridSize: number,
  scopeOpts?: SpacingScopeOptions,
) {
  const hasId = typeof scopeOpts?.id === 'string' && scopeOpts.id.length > 0
  const hasRootId = typeof scopeOpts?.root_id === 'string' && scopeOpts.root_id.length > 0
  let nodes: SceneNode[]
  let scope: { id: string; name: string; type: string } | null = null

  if (hasRootId) {
    const rootNode = graph.getNode(scopeOpts!.root_id!)
    if (!rootNode) {
      return { ok: false, code: 'NODE_NOT_FOUND' as const, error: `Node "${scopeOpts!.root_id!}" not found` }
    }
    if (hasId) {
      const targetNode = graph.getNode(scopeOpts!.id!)
      if (!targetNode) {
        return { ok: false, code: 'NODE_NOT_FOUND' as const, error: `Node "${scopeOpts!.id!}" not found` }
      }
      if (!isDescendantOrSelf(graph, targetNode.id, rootNode.id)) {
        return {
          ok: false,
          code: 'SCOPE_MISMATCH' as const,
          error: `Node "${targetNode.id}" is not inside root_id "${rootNode.id}"`,
        }
      }
      nodes = [targetNode]
      scope = { id: targetNode.id, name: targetNode.name, type: targetNode.type }
    } else {
      nodes = collectNodeAndDescendants(graph, rootNode)
      scope = { id: rootNode.id, name: rootNode.name, type: rootNode.type }
    }
  } else if (hasId) {
    const targetNode = graph.getNode(scopeOpts!.id!)
    if (!targetNode) {
      return { ok: false, code: 'NODE_NOT_FOUND' as const, error: `Node "${scopeOpts!.id!}" not found` }
    }
    nodes = [targetNode]
    scope = { id: targetNode.id, name: targetNode.name, type: targetNode.type }
  } else {
    nodes = collectSubtreeNodes(graph, pageId)
  }

  const gapMap = new Map<number, { count: number; boundCount: number }>()
  const paddingMap = new Map<number, { count: number; boundCount: number }>()
  const spacingValueSet = new Set<number>()
  const radiiValueSet = new Set<number>()
  let spacingBound = 0
  let spacingUnbound = 0
  let radiiBound = 0
  let radiiUnbound = 0
  let boundNodes = 0
  let unboundNodes = 0

  for (const raw of nodes) {
    let hasRelevantValue = false
    let hasAnyBinding = false

    if (raw.layoutMode !== 'NONE') {
      if (raw.itemSpacing !== null && raw.itemSpacing > 0) {
        hasRelevantValue = true
        const rounded = roundSpacingVal(raw.itemSpacing)
        spacingValueSet.add(rounded)
        const bound = Boolean(raw.boundVariables['itemSpacing'])
        if (bound) {
          hasAnyBinding = true
          spacingBound++
        } else {
          spacingUnbound++
        }
        addCount(gapMap, rounded, bound)
      }
      if (raw.layoutWrap === 'WRAP') {
        const wrapGap = counterAxisSpacingOf(raw)
        if (wrapGap !== null && wrapGap > 0) {
          hasRelevantValue = true
          const rounded = roundSpacingVal(wrapGap)
          spacingValueSet.add(rounded)
          const bound = Boolean(raw.boundVariables['counterAxisSpacing'])
          if (bound) {
            hasAnyBinding = true
            spacingBound++
          } else {
            spacingUnbound++
          }
          addCount(gapMap, rounded, bound)
        }
      }
      for (const field of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'] as const) {
        const val = raw[field]
        if (val !== null && val > 0) {
          hasRelevantValue = true
          const rounded = roundSpacingVal(val)
          spacingValueSet.add(rounded)
          const bound = Boolean(raw.boundVariables[field])
          if (bound) {
            hasAnyBinding = true
            spacingBound++
          } else {
            spacingUnbound++
          }
          addCount(paddingMap, rounded, bound)
        }
      }
    }

    for (const field of RADIUS_BIND_FIELDS) {
      const val = raw[field]
      if (typeof val === 'number' && val > 0) {
        hasRelevantValue = true
        const rounded = roundSpacingVal(val)
        radiiValueSet.add(rounded)
        const bound = Boolean(raw.boundVariables[field])
        if (bound) {
          hasAnyBinding = true
          radiiBound++
        } else {
          radiiUnbound++
        }
      }
    }

    if (typeof raw.strokeWeight === 'number' && raw.strokeWeight > 0) {
      if (raw.boundVariables['strokeWeight']) hasAnyBinding = true
    }

    if (hasRelevantValue) {
      if (hasAnyBinding) boundNodes++
      else unboundNodes++
    }
  }

  const gaps = toSortedEntries(gapMap, gridSize)
  const paddings = toSortedEntries(paddingMap, gridSize)
  const numericBound = spacingBound + radiiBound
  const numericUnbound = spacingUnbound + radiiUnbound

  return {
    scope,
    totalNodes: nodes.length,
    gridSize,
    boundNodes,
    unboundNodes,
    spacing: {
      values: [...spacingValueSet].sort((a, b) => a - b),
      bound: spacingBound,
      unbound: spacingUnbound,
      coverage_pct: computeCoveragePct(spacingBound, spacingUnbound),
    },
    radii: {
      values: [...radiiValueSet].sort((a, b) => a - b),
      bound: radiiBound,
      unbound: radiiUnbound,
      coverage_pct: computeCoveragePct(radiiBound, radiiUnbound),
    },
    numeric_variable_binding: {
      bound: numericBound,
      unbound: numericUnbound,
      coverage_pct: computeCoveragePct(numericBound, numericUnbound),
    },
    gaps,
    paddings,
    offGridGaps: gaps.filter((g) => !g.onGrid).map((g) => g.value),
    offGridPaddings: paddings.filter((p) => !p.onGrid).map((p) => p.value),
  }
}

export function computeColorsCoverage(
  graph: SceneGraph,
  pageId: string,
  opts: { limit?: number; show_similar?: boolean; threshold?: number },
) {
  const limit = opts.limit ?? 50
  const threshold = opts.threshold ?? 15
  const nodes = collectSubtreeNodes(graph, pageId)
  const colorMap = new Map<string, { hex: string; color: Color; count: number; variableName: string | null }>()
  let boundNodes = 0

  for (const raw of nodes) {
    let nodeHasBoundColor = false
    const track = (field: string, color: Color) => {
      const varId = raw.boundVariables[field]
      const variable = varId ? graph.variables.get(varId) : undefined
      if (varId) nodeHasBoundColor = true
      const hex = colorToHex(color)
      const entry = colorMap.get(hex)
      if (entry) {
        entry.count++
        if (!entry.variableName && variable?.name) entry.variableName = variable.name
      } else {
        colorMap.set(hex, { hex, color, count: 1, variableName: variable?.name ?? null })
      }
    }

    raw.fills.forEach((fill, i) => {
      if (fill.type === 'SOLID' && fill.visible) track(`fills/${i}/color`, fill.color)
    })
    raw.strokes.forEach((stroke, i) => {
      if (stroke.visible) track(`strokes/${i}/color`, stroke.color)
    })
    raw.effects.forEach((effect, i) => {
      if (effect.visible && SHADOWS.has(effect.type)) track(`effects/${i}/color`, effect.color)
    })
    if (nodeHasBoundColor) boundNodes++
  }

  const all = [...colorMap.values()]
  const sorted = all.sort((a, b) => b.count - a.count)
  const result: {
    totalNodes: number
    uniqueColors: number
    variableColors: number
    boundNodes: number
    colors: { hex: string; count: number; variableName: string | null }[]
    similarClusters?: { colors: string[]; totalCount: number; suggestedHex: string }[]
  } = {
    totalNodes: nodes.length,
    uniqueColors: colorMap.size,
    variableColors: all.filter((c) => c.variableName).length,
    boundNodes,
    colors: sorted.slice(0, limit).map((c) => ({ hex: c.hex, count: c.count, variableName: c.variableName })),
  }

  if (opts.show_similar) {
    const hardcoded = sorted.filter((c) => !c.variableName)
    const used = new Set<string>()
    const clusters: { colors: string[]; totalCount: number; suggestedHex: string }[] = []
    for (const color of hardcoded) {
      if (used.has(color.hex)) continue
      const cluster = [color]
      used.add(color.hex)
      for (const other of hardcoded) {
        if (used.has(other.hex)) continue
        if (colorDistance(color.color, other.color) <= threshold) {
          cluster.push(other)
          used.add(other.hex)
        }
      }
      if (cluster.length > 1) {
        clusters.push({
          colors: cluster.map((c) => c.hex),
          totalCount: cluster.reduce((sum, c) => sum + c.count, 0),
          suggestedHex: color.hex,
        })
      }
    }
    result.similarClusters = clusters.sort((a, b) => b.colors.length - a.colors.length)
  }

  return result
}

/** Single whole-document traversal computing bound-field counts per collection by VariableType. */
export function computeCollectionUsage(graph: SceneGraph): Map<string, CollectionUsageCounts> {
  const usageByCollection = new Map<string, CollectionUsageCounts>()
  for (const col of graph.getLiveCollections()) {
    usageByCollection.set(col.id, { COLOR: 0, FLOAT: 0, STRING: 0, BOOLEAN: 0 })
  }

  for (const page of graph.getPages()) {
    for (const raw of collectSubtreeNodes(graph, page.id)) {
      const bound = raw.boundVariables
      if (!bound) continue
      for (const varId of Object.values(bound)) {
        if (!varId) continue
        const variable = graph.variables.get(varId)
        if (!variable || variable.deleted) continue
        const counts = usageByCollection.get(variable.collectionId)
        if (!counts) continue
        const t = variable.type as VariableType
        if (t === 'COLOR' || t === 'FLOAT' || t === 'STRING' || t === 'BOOLEAN') {
          counts[t]++
        }
      }
    }
  }

  return usageByCollection
}

export function execListCollections(graph: SceneGraph) {
  const usageMap = computeCollectionUsage(graph)
  const collections = graph.getLiveCollections().map((col) => ({
    ...col,
    usage: usageMap.get(col.id) ?? { COLOR: 0, FLOAT: 0, STRING: 0, BOOLEAN: 0 },
  }))
  return { count: collections.length, collections }
}
