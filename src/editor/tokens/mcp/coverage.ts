// P1-B: Shared binding coverage traversal for analyze_colors and list_collections.
// Single traversal helper; preserves all existing output fields additively.
import type { Effect, SceneGraph, SceneNode, VariableType } from '@open-pencil/scene-graph'
import { colorDistance, colorToHex } from '@open-pencil/scene-graph/color'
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

export interface CollectionUsageCounts {
  COLOR: number
  FLOAT: number
  STRING: number
  BOOLEAN: number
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
