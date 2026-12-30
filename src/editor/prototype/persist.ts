// Lossless pluginData persistence for Spec 54 prototypes.
// Verified on @open-pencil/* 0.19.0:
// - Regular node (FRAME/etc.) pluginData round-trips through exportFigFile / parseFigFile.
// - PAGE (CANVAS) node pluginData is dropped by exportFigFile, so page flows and presentation
//   settings are stored on graph.rootId keyed by pageId under pluginId 'open-pencil'.
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import {
  stripTrigger,
  usesDirection,
  type OverflowDirection,
  type PagePrototypeData,
  type PresentationSettings,
  type PrototypeInteraction,
  type ScrollBehavior,
} from './interactions.ts'
import { resolvePresentation, type ResolvedPresentation } from './present/defaults.ts'

export const PROTO_PLUGIN_ID = 'open-pencil'
export const PROTO_KEY = 'openpencil.prototype'
export const SCROLL_KEY = 'openpencil.scroll'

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

/** Drops what an interaction's types give no meaning to. Applied on read, for stored data, and on write. */
function normalizeInteraction(stored: PrototypeInteraction): PrototypeInteraction {
  const ix = stored?.trigger ? { ...stored, trigger: stripTrigger(stored.trigger) } : stored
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
    return Array.isArray(parsed) ? (parsed as PrototypeInteraction[]).map(normalizeInteraction) : []
  } catch {
    return []
  }
}

export function writeNodeInteractions(
  graph: SceneGraph,
  nodeId: string,
  interactions: readonly PrototypeInteraction[],
): void {
  writeRaw(graph, nodeId, interactions.length === 0 ? null : JSON.stringify(interactions.map(normalizeInteraction)))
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

function cleanSettings(raw: PresentationSettings | undefined): PresentationSettings {
  const out: PresentationSettings = {}
  if (typeof raw?.devicePreset === 'string' && raw.devicePreset.length > 0) {
    out.devicePreset = raw.devicePreset
  }
  if (typeof raw?.backgroundColor === 'string' && raw.backgroundColor.length > 0) {
    out.backgroundColor = raw.backgroundColor
  }
  if (typeof raw?.width === 'number' && Number.isFinite(raw.width)) {
    out.width = raw.width
  }
  if (typeof raw?.height === 'number' && Number.isFinite(raw.height)) {
    out.height = raw.height
  }
  return out
}

export function readPagePrototypeData(graph: SceneGraph, pageId: string): PagePrototypeData {
  const entry = readAllPagesData(graph)[pageId]
  if (!entry) {
    return { flows: [], settings: {} }
  }
  return {
    flows: Array.isArray(entry.flows) ? entry.flows : [],
    settings: cleanSettings(entry.settings),
  }
}

export function resolvePresentationSettings(
  graph: SceneGraph,
  pageId: string,
  flowId?: string,
): ResolvedPresentation {
  return resolvePresentation(graph, pageId, readPagePrototypeData(graph, pageId), flowId)
}

export function writePagePrototypeData(graph: SceneGraph, pageId: string, data: PagePrototypeData): void {
  const all = readAllPagesData(graph)
  const settings = cleanSettings(data.settings)
  const hasSettings =
    settings.devicePreset !== undefined ||
    settings.backgroundColor !== undefined ||
    settings.width !== undefined ||
    settings.height !== undefined
  const isEmpty = data.flows.length === 0 && !hasSettings
  if (isEmpty) delete all[pageId]
  else all[pageId] = { flows: data.flows, settings }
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

export interface NodeScrollSettings {
  overflowDirection?: OverflowDirection
  scrollBehavior?: ScrollBehavior
}

function readRawKey(node: SceneNode | undefined, key: string): string | null {
  const entry = getEntries(node).find((e) => e.key === key)
  return entry ? entry.value : null
}

function writeRawKey(graph: SceneGraph, nodeId: string, key: string, value: string | null): void {
  const node = graph.getNode(nodeId)
  if (!node) return
  const kept = getEntries(node).filter((e) => e.key !== key)
  const next = value === null ? kept : [...kept, { pluginId: PROTO_PLUGIN_ID, key, value }]
  graph.updateNode(nodeId, { pluginData: next } as Partial<SceneNode>)
}

/** Reads Spec 64 scroll settings stored on a node (if any). */
export function readNodeScrollSettings(graph: SceneGraph, nodeId: string): NodeScrollSettings {
  const raw = readRawKey(graph.getNode(nodeId), SCROLL_KEY)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as NodeScrollSettings)
      : {}
  } catch {
    return {}
  }
}

export function readOverflowDirection(graph: SceneGraph, nodeId: string): OverflowDirection {
  const val = readNodeScrollSettings(graph, nodeId).overflowDirection
  if (val === 'VERTICAL' || val === 'HORIZONTAL' || val === 'BOTH' || val === 'NONE') return val
  return 'NONE'
}

export function readScrollBehavior(graph: SceneGraph, nodeId: string): ScrollBehavior {
  const val = readNodeScrollSettings(graph, nodeId).scrollBehavior
  if (val === 'FIXED' || val === 'STICKY_SCROLLS' || val === 'SCROLLS') return val
  return 'SCROLLS'
}

export function writeNodeScrollSettings(
  graph: SceneGraph,
  nodeId: string,
  patch: NodeScrollSettings,
): void {
  const current = readNodeScrollSettings(graph, nodeId)
  const next: NodeScrollSettings = { ...current }
  if (patch.overflowDirection !== undefined) {
    if (patch.overflowDirection === 'NONE') delete next.overflowDirection
    else next.overflowDirection = patch.overflowDirection
  }
  if (patch.scrollBehavior !== undefined) {
    if (patch.scrollBehavior === 'SCROLLS') delete next.scrollBehavior
    else next.scrollBehavior = patch.scrollBehavior
  }
  const hasAny = next.overflowDirection !== undefined || next.scrollBehavior !== undefined
  writeRawKey(graph, nodeId, SCROLL_KEY, hasAny ? JSON.stringify(next) : null)
}
