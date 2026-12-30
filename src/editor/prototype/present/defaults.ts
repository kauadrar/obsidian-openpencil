// Pure read-time presentation settings inference and resolution for Spec 59.
// No Vue or CanvasKit imports so tests run directly in Node.
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import {
  DEVICE_PRESETS,
  FRAME_DEST_TYPES,
  type PagePrototypeData,
  type PrototypeFlow,
} from '../interactions.ts'

export const FIT_FRAME_PRESET = 'None (fit frame)'
export const DARK_BACKDROP = '#1E1E1E'
export const LIGHT_BACKDROP = '#F5F5F5'
const PRESET_TOLERANCE_PX = 2

export type PresentationSource = 'stored' | 'inferred'
export type BackdropSource = 'stored' | 'inferred' | 'theme'

export interface ResolvedPresentation {
  device: { name: string; width: number | null; height: number | null }
  backdropColor: string | null
  source: { device: PresentationSource; backdrop: BackdropSource }
}

const warnedMissingCustomDims = new Set<string>()

function linearizeChannel(c: number): number {
  const clamped = Math.max(0, Math.min(1, c))
  return clamped <= 0.04045 ? clamped / 12.92 : ((clamped + 0.055) / 1.055) ** 2.4
}

/** Rec. 709 relative luminance on sRGB channels in [0, 1]. */
export function relativeLuminance(r: number, g: number, b: number): number {
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  )
}

function getCandidateFrames(graph: SceneGraph, pageId: string, flows: readonly PrototypeFlow[]): SceneNode[] {
  const isUsable = (node: SceneNode | undefined): node is SceneNode =>
    Boolean(
      node &&
        node.visible !== false &&
        Number.isFinite(node.width) &&
        Number.isFinite(node.height) &&
        node.width > 0 &&
        node.height > 0,
    )

  if (flows.length > 0) {
    const out: SceneNode[] = []
    for (const flow of flows) {
      const node = graph.getNode(flow.startNodeId)
      if (isUsable(node)) out.push(node)
    }
    return out
  }

  return graph
    .getChildren(pageId)
    .filter((n) => FRAME_DEST_TYPES.has(n.type) && isUsable(n))
}

/** Match width/height to a built-in preset within ±2px on each axis (no rotation). */
export function matchDevicePreset(width: number, height: number): { name: string; width: number; height: number } | null {
  for (const preset of DEVICE_PRESETS) {
    if (typeof preset.width !== 'number' || typeof preset.height !== 'number') continue
    if (
      Math.abs(width - preset.width) <= PRESET_TOLERANCE_PX &&
      Math.abs(height - preset.height) <= PRESET_TOLERANCE_PX
    ) {
      return { name: preset.name, width: preset.width, height: preset.height }
    }
  }
  return null
}

/**
 * A frame as wide as a preset and taller than it is a scrolling screen of that device. Fitting the
 * viewport to the whole frame instead would leave nothing to scroll.
 */
function matchScrollingPreset(width: number, height: number): { name: string; width: number; height: number } | null {
  for (const preset of DEVICE_PRESETS) {
    if (typeof preset.width !== 'number' || typeof preset.height !== 'number') continue
    if (Math.abs(width - preset.width) <= PRESET_TOLERANCE_PX && height > preset.height) {
      return { name: preset.name, width: preset.width, height: preset.height }
    }
  }
  return null
}

function inferDevice(candidates: readonly SceneNode[]): { name: string; width: number | null; height: number | null } {
  if (candidates.length === 0) {
    return { name: FIT_FRAME_PRESET, width: null, height: null }
  }
  // Group by rounded (w, h), weight each group by area, preserve first-seen order on ties.
  const groups = new Map<string, { width: number; height: number; totalArea: number; order: number }>()
  candidates.forEach((frame, index) => {
    const key = `${Math.round(frame.width)}x${Math.round(frame.height)}`
    const area = frame.width * frame.height
    const existing = groups.get(key)
    if (existing) {
      existing.totalArea += area
    } else {
      groups.set(key, { width: frame.width, height: frame.height, totalArea: area, order: index })
    }
  })

  let best: { width: number; height: number; totalArea: number; order: number } | null = null
  for (const group of groups.values()) {
    if (!best || group.totalArea > best.totalArea || (group.totalArea === best.totalArea && group.order < best.order)) {
      best = group
    }
  }
  if (!best) return { name: FIT_FRAME_PRESET, width: null, height: null }

  const match = matchDevicePreset(best.width, best.height) ?? matchScrollingPreset(best.width, best.height)
  if (match) return match
  return { name: FIT_FRAME_PRESET, width: null, height: null }
}

function toHexByte(channel: number): string {
  const clamped = Math.max(0, Math.min(255, Math.round(channel * 255)))
  return clamped.toString(16).padStart(2, '0').toUpperCase()
}

function colorToHex(color: { r: number; g: number; b: number }): string {
  return `#${toHexByte(color.r)}${toHexByte(color.g)}${toHexByte(color.b)}`
}

function firstOpaqueSolidFillColor(node: SceneNode): { r: number; g: number; b: number } | null {
  const fills = node.fills
  if (!Array.isArray(fills)) return null
  for (const fill of fills) {
    if (!fill || fill.visible === false || fill.type !== 'SOLID') continue
    const fillOpacity = typeof fill.opacity === 'number' ? fill.opacity : 1
    if (fillOpacity < 1) continue
    if (!fill.color) continue
    const colorAlpha = typeof fill.color.a === 'number' ? fill.color.a : 1
    if (colorAlpha < 1) continue
    return fill.color
  }
  return null
}

/**
 * Spec 64 §8 backdrop inference:
 * 1. Solid, fully opaque fill (alpha 1) of the start frame (first flow start, else first top-level frame).
 * 2. Solid, fully opaque fill of the first frame in flow order that has one.
 * 3. Returns null when no frame has a solid opaque fill (caller uses DARK_BACKDROP #1E1E1E).
 */
function inferBackdropColor(
  graph: SceneGraph,
  pageId: string,
  candidates: readonly SceneNode[],
  flow?: PrototypeFlow,
): string | null {
  const ordered: SceneNode[] = []
  const seen = new Set<string>()
  const push = (node: SceneNode | undefined) => {
    if (node && !seen.has(node.id) && node.visible !== false) {
      seen.add(node.id)
      ordered.push(node)
    }
  }
  if (flow) push(graph.getNode(flow.startNodeId))
  for (const c of candidates) push(c)
  for (const child of graph.getChildren(pageId)) {
    if (FRAME_DEST_TYPES.has(child.type)) push(child)
  }
  for (const frame of ordered) {
    const color = firstOpaqueSolidFillColor(frame)
    if (color) return colorToHex(color)
  }
  return null
}

function resolveStoredDevice(
  devicePreset: string,
  width: number | undefined,
  height: number | undefined,
  warnKey: string,
): { name: string; width: number | null; height: number | null } {
  if (devicePreset === 'Custom') {
    if (
      typeof width === 'number' &&
      Number.isFinite(width) &&
      width > 0 &&
      typeof height === 'number' &&
      Number.isFinite(height) &&
      height > 0
    ) {
      return { name: 'Custom', width, height }
    }
    if (!warnedMissingCustomDims.has(warnKey)) {
      warnedMissingCustomDims.add(warnKey)
      console.warn(`[openpencil] stored Custom device missing width/height for ${warnKey}; falling back to ${FIT_FRAME_PRESET}`)
    }
    return { name: FIT_FRAME_PRESET, width: null, height: null }
  }
  const preset = DEVICE_PRESETS.find((p) => p.name === devicePreset)
  if (preset) {
    return {
      name: preset.name,
      width: typeof preset.width === 'number' ? preset.width : null,
      height: typeof preset.height === 'number' ? preset.height : null,
    }
  }
  return {
    name: devicePreset,
    width: typeof width === 'number' ? width : null,
    height: typeof height === 'number' ? height : null,
  }
}

/**
 * Pure read-time resolver for page/flow presentation settings (Spec 59 §3.1, §3.6).
 * Precedence for each field: flow stored -> page stored -> inferred (or theme fallback).
 * Never mutates the graph.
 */
export function resolvePresentation(
  graph: SceneGraph,
  pageId: string,
  pageData: PagePrototypeData,
  flowId?: string,
): ResolvedPresentation {
  const flow = flowId ? pageData.flows.find((f) => f.id === flowId) : undefined
  const candidates = getCandidateFrames(graph, pageId, pageData.flows)

  let device: { name: string; width: number | null; height: number | null }
  let deviceSource: PresentationSource
  if (flow && typeof flow.device === 'string' && flow.device.length > 0) {
    device = resolveStoredDevice(flow.device, flow.width, flow.height, `${pageId}:${flow.id}`)
    deviceSource = 'stored'
  } else if (typeof pageData.settings.devicePreset === 'string' && pageData.settings.devicePreset.length > 0) {
    device = resolveStoredDevice(
      pageData.settings.devicePreset,
      pageData.settings.width,
      pageData.settings.height,
      pageId,
    )
    deviceSource = 'stored'
  } else {
    device = inferDevice(candidates)
    deviceSource = 'inferred'
  }

  let backdropColor: string | null
  let backdropSource: BackdropSource
  if (flow && typeof flow.backgroundColor === 'string' && flow.backgroundColor.length > 0) {
    backdropColor = flow.backgroundColor
    backdropSource = 'stored'
  } else if (typeof pageData.settings.backgroundColor === 'string' && pageData.settings.backgroundColor.length > 0) {
    backdropColor = pageData.settings.backgroundColor
    backdropSource = 'stored'
  } else {
    const inferred = inferBackdropColor(graph, pageId, candidates, flow)
    backdropColor = inferred ?? DARK_BACKDROP
    backdropSource = inferred === null ? 'theme' : 'inferred'
  }

  return {
    device,
    backdropColor,
    source: { device: deviceSource, backdrop: backdropSource },
  }
}

/** Formats a resolved presentation for MCP responses (`prototype_get_presentation_settings`, `prototype_get_state`). */
export function formatResolvedPresentation(resolved: ResolvedPresentation): {
  device: string
  width: number | null
  height: number | null
  backgroundColor: string | null
  source: { device: PresentationSource; backdrop: BackdropSource }
} {
  return {
    device: resolved.device.name,
    width: resolved.device.width,
    height: resolved.device.height,
    backgroundColor: resolved.backdropColor,
    source: resolved.source,
  }
}
