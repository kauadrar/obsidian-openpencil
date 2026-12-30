// Lossless pluginData persistence for Spec 54 prototypes.
// Verified on @open-pencil/* 0.19.0:
// - Regular node (FRAME/etc.) pluginData round-trips through exportFigFile / parseFigFile.
// - PAGE (CANVAS) node pluginData is dropped by exportFigFile, so page flows and presentation
//   settings are stored on graph.rootId keyed by pageId under pluginId 'open-pencil'.
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import {
  DEFAULT_PRESENTATION_SETTINGS,
  usesDirection,
  type PagePrototypeData,
  type PrototypeInteraction,
} from './interactions.ts'

export const PROTO_PLUGIN_ID = 'open-pencil'
export const PROTO_KEY = 'openpencil.prototype'

interface PluginDataEntry {
  pluginId?: string
  key: string
  value: string
}

function getEntries(node: SceneNode | undefined): PluginDataEntry[] {
  const raw = (node as (SceneNode & { pluginData?: PluginDataEntry[] }) | undefined)?.pluginData
  return Array.isArray(raw) ? raw : []
}

function readRaw(node: SceneNode | undefined): string | null {
  const entry = getEntries(node).find((e) => e.key === PROTO_KEY)
  return entry ? entry.value : null
}

function writeRaw(graph: SceneGraph, nodeId: string, value: string | null): void {
  const node = graph.getNode(nodeId)
  if (!node) return
  const kept = getEntries(node).filter((e) => e.key !== PROTO_KEY)
  const next = value === null ? kept : [...kept, { pluginId: PROTO_PLUGIN_ID, key: PROTO_KEY, value }]
  graph.updateNode(nodeId, { pluginData: next } as Partial<SceneNode>)
}

function normalizeInteractionOnRead(ix: PrototypeInteraction): PrototypeInteraction {
  if (ix?.animation && !usesDirection(ix.animation.type) && 'direction' in ix.animation && ix.animation.direction !== undefined) {
    const { direction: _dropped, ...restAnim } = ix.animation
    return { ...ix, animation: restAnim }
  }
  return ix
}

export function readNodeInteractions(graph: SceneGraph, nodeId: string): PrototypeInteraction[] {
  const raw = readRaw(graph.getNode(nodeId))
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as PrototypeInteraction[]).map(normalizeInteractionOnRead) : []
  } catch {
    return []
  }
}

export function writeNodeInteractions(
  graph: SceneGraph,
  nodeId: string,
  interactions: readonly PrototypeInteraction[],
): void {
  writeRaw(graph, nodeId, interactions.length === 0 ? null : JSON.stringify(interactions))
}

function readAllPagesData(graph: SceneGraph): Record<string, PagePrototypeData> {
  const raw = readRaw(graph.getNode(graph.rootId))
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, PagePrototypeData>)
      : {}
  } catch {
    return {}
  }
}

export function readPagePrototypeData(graph: SceneGraph, pageId: string): PagePrototypeData {
  const entry = readAllPagesData(graph)[pageId]
  if (!entry) {
    return { flows: [], settings: { ...DEFAULT_PRESENTATION_SETTINGS } }
  }
  return {
    flows: Array.isArray(entry.flows) ? entry.flows : [],
    settings: {
      devicePreset: entry.settings?.devicePreset ?? DEFAULT_PRESENTATION_SETTINGS.devicePreset,
      backgroundColor: entry.settings?.backgroundColor ?? DEFAULT_PRESENTATION_SETTINGS.backgroundColor,
      ...(typeof entry.settings?.width === 'number' ? { width: entry.settings.width } : {}),
      ...(typeof entry.settings?.height === 'number' ? { height: entry.settings.height } : {}),
    },
  }
}

export function writePagePrototypeData(graph: SceneGraph, pageId: string, data: PagePrototypeData): void {
  const all = readAllPagesData(graph)
  const isEmpty =
    data.flows.length === 0 &&
    data.settings.devicePreset === DEFAULT_PRESENTATION_SETTINGS.devicePreset &&
    data.settings.backgroundColor === DEFAULT_PRESENTATION_SETTINGS.backgroundColor
  if (isEmpty) delete all[pageId]
  else all[pageId] = data
  const keys = Object.keys(all)
  writeRaw(graph, graph.rootId, keys.length === 0 ? null : JSON.stringify(all))
}

/** Walks visible/existing nodes under a page that carry prototype interactions. */
export function collectPageInteractions(
  graph: SceneGraph,
  pageId: string,
): { nodeId: string; interactions: PrototypeInteraction[] }[] {
  const out: { nodeId: string; interactions: PrototypeInteraction[] }[] = []
  const walk = (id: string) => {
    const node = graph.getNode(id)
    if (!node) return
    const list = readNodeInteractions(graph, id)
    if (list.length > 0) out.push({ nodeId: id, interactions: list })
    for (const childId of node.childIds) walk(childId)
  }
  const page = graph.getNode(pageId)
  if (page) {
    for (const childId of page.childIds) walk(childId)
  }
  return out
}

/** Removes any interaction wires targeting the given deleted node IDs. */
export function removeWiresTo(graph: SceneGraph, pageId: string, deletedIds: ReadonlySet<string>): number {
  let removed = 0
  for (const { nodeId, interactions } of collectPageInteractions(graph, pageId)) {
    const filtered = interactions.filter(
      (ix) => !ix.action.destinationId || !deletedIds.has(ix.action.destinationId),
    )
    if (filtered.length !== interactions.length) {
      removed += interactions.length - filtered.length
      writeNodeInteractions(graph, nodeId, filtered)
    }
  }
  const pageData = readPagePrototypeData(graph, pageId)
  const nextFlows = pageData.flows.filter((f) => !deletedIds.has(f.startNodeId))
  if (nextFlows.length !== pageData.flows.length) {
    writePagePrototypeData(graph, pageId, { ...pageData, flows: nextFlows })
  }
  return removed
}
