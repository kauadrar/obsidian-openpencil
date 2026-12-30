// Spec 64 §3/§7: what Present draws once the session differs from the document. Variable modes,
// variable values and CHANGE_TO are applied to a throwaway copy; the document is never changed.
// No Vue or CanvasKit imports so tests run directly in Node.
import { computeAllLayouts } from '@open-pencil/core/layout'
import { extractExportGraph } from '@open-pencil/core/io'
import type { SceneGraph } from '@open-pencil/scene-graph'
import {
  collectionHoldsMode,
  reconcileVariableBindings,
  resolveVariableInModes,
} from '@open-pencil/scene-graph/variables'
import { type PresentSessionState, type VariablePrimitive, variablePrimitive } from './runtime.ts'

function hexColor(hex: string) {
  const digits = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(hex)
  if (!digits) return null
  const channel = (text: string, at: number) => parseInt(text.slice(at, at + 2), 16) / 255
  const [, rgb, alpha] = digits
  return { r: channel(rgb, 0), g: channel(rgb, 2), b: channel(rgb, 4), a: alpha ? channel(alpha, 0) : 1 }
}

/** Every variable as `frameId` shows it: in its active modes, with this session's assigned values. */
export function presentVariableValues(
  graph: SceneGraph,
  frameId: string,
  session: PresentSessionState,
): Record<string, VariablePrimitive> {
  const modeFor = (collectionId: string): string => {
    for (let node = graph.getNode(frameId); node; node = node.parentId ? graph.getNode(node.parentId) : undefined) {
      const modeId = session.scopedModes.get(`${node.id}:${collectionId}`) ?? node.variableModes[collectionId]
      if (modeId && collectionHoldsMode(graph, collectionId, modeId)) return modeId
    }
    return graph.variableCollections.get(collectionId)?.defaultModeId ?? ''
  }
  const assigned = new Map(
    [...session.assignedVariables].flatMap((id) => {
      const value = session.variables[id]
      const stored = graph.variables.get(id)?.type === 'COLOR' && typeof value === 'string' ? hexColor(value) : value
      return stored === null ? [] : [[id, stored] as const]
    }),
  )
  const values: Record<string, VariablePrimitive> = {}
  // A deleted variable stays in the graph for the layers still bound to it, but it is not listed.
  for (const { id } of graph.getLiveVariables()) {
    try {
      const value = variablePrimitive(resolveVariableInModes(graph, id, modeFor, new Set(), undefined, assigned))
      if (value !== undefined) values[id] = value
    } catch {
      // A broken alias or a missing value has nothing to report.
    }
  }
  return values
}

/** `source` itself while the session changes nothing; otherwise a copy of `frameIds` as the session shows them. */
export function projectSessionGraph(
  source: SceneGraph,
  frameIds: readonly string[],
  session: PresentSessionState,
): SceneGraph {
  const { scopedModes, assignedVariables, instanceOverrides } = session
  if (scopedModes.size === 0 && assignedVariables.size === 0 && instanceOverrides.size === 0) return source
  const { graph } = extractExportGraph(source, {
    scope: 'selection',
    // CHANGE_TO targets come along: a variant no instance uses yet is not a dependency of the frame.
    nodeIds: [...new Set([...frameIds, ...instanceOverrides.values()])],
  })

  let swapped = false
  for (const [nodeId, componentId] of instanceOverrides) {
    const before = graph.getNode(nodeId)
    if (before?.type !== 'INSTANCE' || before.componentId === componentId) continue
    const { pluginData } = before
    graph.swapInstanceComponent(nodeId, componentId)
    // The instance keeps its own interactions and scroll settings.
    graph.updateNode(nodeId, { pluginData })
    swapped = true
  }

  for (const variableId of assignedVariables) {
    const variable = graph.variables.get(variableId)
    if (!variable) continue
    const assigned: VariablePrimitive = session.variables[variableId]
    const value = variable.type === 'COLOR' && typeof assigned === 'string' ? hexColor(assigned) : assigned
    if (value === null) continue
    const valuesByMode = Object.fromEntries(Object.keys(variable.valuesByMode).map((modeId) => [modeId, value]))
    graph.variables.set(variableId, { ...variable, valuesByMode })
  }

  for (const [key, modeId] of scopedModes) {
    // Node ids and collection ids both contain ':', so match against the known collections.
    for (const collectionId of graph.variableCollections.keys()) {
      if (!key.endsWith(`:${collectionId}`)) continue
      const node = graph.getNode(key.slice(0, -collectionId.length - 1))
      if (node) graph.updateNode(node.id, { variableModes: { ...node.variableModes, [collectionId]: modeId } })
    }
  }

  for (const frameId of frameIds) {
    if (!graph.getNode(frameId)) continue
    const relaid = reconcileVariableBindings(graph, { subtrees: [frameId] })
    if (swapped || relaid.length > 0) computeAllLayouts(graph, frameId)
  }
  return graph
}
