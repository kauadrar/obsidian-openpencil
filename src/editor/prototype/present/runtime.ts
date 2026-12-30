// Pure Present runtime helpers for Spec 64 (§1 SCROLL_TO, §3 actions/triggers, §5 scroll/fixed/sticky, §7 mode switching).
// No Vue or CanvasKit imports so tests run directly in Node.
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import type {
  ConditionPayload,
  OverflowDirection,
  PrototypeInteraction,
  ScrollAxis,
  ScrollBehavior,
} from '../interactions.ts'
import type { ScrollOffset } from './history.ts'

export type VariablePrimitive = string | number | boolean

export interface PresentSessionState {
  variables: Record<string, VariablePrimitive>
  /** Variables SET_VARIABLE has written this session. */
  assignedVariables: Set<string>
  /** Maps `${scopeFrameId}:${collectionId}` -> modeId (use '*' for global fallback). */
  scopedModes: Map<string, string>
  /** Maps instance nodeId -> overridden componentId for CHANGE_TO (session-only). */
  instanceOverrides: Map<string, string>
  /** Tracks which ON_SCROLL interaction IDs have fired since last reset below threshold. */
  firedScrollInteractions: Set<string>
}

/** A variable value as Present reports it: colors as `#RRGGBB`. */
export function variablePrimitive(raw: unknown): VariablePrimitive | undefined {
  if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') return raw
  if (!raw || typeof raw !== 'object' || !('r' in raw && 'g' in raw && 'b' in raw)) return undefined
  const c = raw as { r: number; g: number; b: number }
  const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0').toUpperCase()
  return `#${byte(c.r)}${byte(c.g)}${byte(c.b)}`
}

export function createPresentSessionState(graph: SceneGraph): PresentSessionState {
  const variables: Record<string, VariablePrimitive> = {}
  for (const variable of graph.variables.values()) {
    const col = graph.variableCollections.get(variable.collectionId)
    const activeModeId = col?.defaultModeId ?? col?.modes[0]?.modeId
    if (!activeModeId) continue
    const value = variablePrimitive(variable.valuesByMode[activeModeId])
    if (value !== undefined) variables[variable.id] = value
  }
  return {
    variables,
    assignedVariables: new Set(),
    scopedModes: new Map(),
    instanceOverrides: new Map(),
    firedScrollInteractions: new Set(),
  }
}

export function setSessionVariableMode(
  session: PresentSessionState,
  collectionId: string,
  modeId: string,
  scopeFrameId: string,
): void {
  session.scopedModes.set(`${scopeFrameId}:${collectionId}`, modeId)
}

export function resolveEffectiveModeForNode(
  graph: SceneGraph,
  session: PresentSessionState,
  nodeId: string,
  collectionId: string,
): string | null {
  let current: SceneNode | undefined = graph.getNode(nodeId)
  let guard = 0
  while (current && guard < 10_000) {
    const key = `${current.id}:${collectionId}`
    if (session.scopedModes.has(key)) {
      return session.scopedModes.get(key) ?? null
    }
    if (!current.parentId) break
    current = graph.getNode(current.parentId)
    guard++
  }
  return null
}

/** Resolves the active hex fill color for a node bound to a color variable inside Present session modes. */
export function resolveBoundFillColorHex(
  graph: SceneGraph,
  session: PresentSessionState,
  nodeId: string,
): string | null {
  const node = graph.getNode(nodeId)
  if (!node) return null
  const boundVarId = (node as unknown as { boundVariables?: Record<string, string> }).boundVariables?.['fills/0/color']
    ?? (node as unknown as { boundVariables?: Record<string, string> }).boundVariables?.['fills']
  if (!boundVarId) return null

  const variable = graph.variables.get(boundVarId)
  if (!variable) return null
  // Scoped mode override (SET_VARIABLE_MODE) takes precedence over initial default variable value.
  const scopedModeId = resolveEffectiveModeForNode(graph, session, nodeId, variable.collectionId)
  if (scopedModeId) {
    const raw = variable.valuesByMode[scopedModeId]
    if (typeof raw === 'string' && raw.startsWith('#')) return raw.toUpperCase()
    if (raw && typeof raw === 'object' && 'r' in raw && 'g' in raw && 'b' in raw) {
      const c = raw as { r: number; g: number; b: number }
      const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0').toUpperCase()
      return `#${byte(c.r)}${byte(c.g)}${byte(c.b)}`
    }
  }
  const overrideVal = session.variables[variable.id]
  if (typeof overrideVal === 'string' && overrideVal.startsWith('#')) {
    return overrideVal.toUpperCase()
  }
  const effectiveModeId =
    graph.variableCollections.get(variable.collectionId)?.defaultModeId
    ?? graph.variableCollections.get(variable.collectionId)?.modes[0]?.modeId
  if (!effectiveModeId) return null
  const raw = variable.valuesByMode[effectiveModeId]
  if (typeof raw === 'string' && raw.startsWith('#')) return raw.toUpperCase()
  if (raw && typeof raw === 'object' && 'r' in raw && 'g' in raw && 'b' in raw) {
    const c = raw as { r: number; g: number; b: number }
    const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0').toUpperCase()
    return `#${byte(c.r)}${byte(c.g)}${byte(c.b)}`
  }
  return null
}

export function evaluateCondition(
  session: Pick<PresentSessionState, 'variables'>,
  condition: ConditionPayload,
): boolean {
  if (!(condition.variableId in session.variables)) return false
  const actual = session.variables[condition.variableId]
  const expected = condition.value
  switch (condition.operator) {
    case 'EQ':
      return actual === expected
    case 'NEQ':
      return actual !== expected
    case 'GT':
      return typeof actual === 'number' && typeof expected === 'number' && actual > expected
    case 'GTE':
      return typeof actual === 'number' && typeof expected === 'number' && actual >= expected
    case 'LT':
      return typeof actual === 'number' && typeof expected === 'number' && actual < expected
    case 'LTE':
      return typeof actual === 'number' && typeof expected === 'number' && actual <= expected
    default:
      return false
  }
}

export interface FramePlacement {
  x: number
  y: number
  anchorX: 'start' | 'center'
  anchorY: 'start' | 'center'
  overflowX: boolean
  overflowY: boolean
}

/**
 * Resolves effective overflow for a frame inside a Present viewport.
 * Oversized frames fall back to scrolling along the overflowing axis even before
 * an explicit `overflowDirection` is authored.
 */
export function resolveEffectiveOverflow(
  authored: OverflowDirection,
  frameW: number,
  frameH: number,
  viewportW: number,
  viewportH: number,
): OverflowDirection {
  const needsX = viewportW > 0 && frameW > viewportW
  const needsY = viewportH > 0 && frameH > viewportH
  const canX = authored === 'HORIZONTAL' || authored === 'BOTH' || needsX
  const canY = authored === 'VERTICAL' || authored === 'BOTH' || needsY
  if (canX && canY) return 'BOTH'
  if (canX) return 'HORIZONTAL'
  if (canY) return 'VERTICAL'
  return 'NONE'
}

/**
 * Computes frame placement inside the Present viewport.
 * When a frame exceeds the viewport on an axis, anchor at `0` (top/left) instead of
 * centering so nothing is clipped negatively off-screen.
 */
export function computeFramePlacement(
  frameW: number,
  frameH: number,
  viewportW: number,
  viewportH: number,
): FramePlacement {
  const overflowX = viewportW > 0 && frameW > viewportW
  const overflowY = viewportH > 0 && frameH > viewportH
  return {
    x: overflowX ? 0 : Math.round((viewportW - frameW) / 2),
    y: overflowY ? 0 : Math.round((viewportH - frameH) / 2),
    anchorX: overflowX ? 'start' : 'center',
    anchorY: overflowY ? 'start' : 'center',
    overflowX,
    overflowY,
  }
}

export function computeMaxScroll(
  graph: SceneGraph,
  frameId: string,
  viewportW: number,
  viewportH: number,
  overflow: OverflowDirection,
): ScrollOffset {
  const frame = graph.getNode(frameId)
  if (!frame || overflow === 'NONE') return { x: 0, y: 0 }
  const origin = graph.getAbsolutePosition(frameId)
  let maxX = frame.width
  let maxY = frame.height
  const walk = (id: string) => {
    const node = graph.getNode(id)
    if (!node || !node.visible) return
    const pos = graph.getAbsolutePosition(id)
    maxX = Math.max(maxX, pos.x - origin.x + node.width)
    maxY = Math.max(maxY, pos.y - origin.y + node.height)
    for (const cid of node.childIds) walk(cid)
  }
  for (const cid of frame.childIds) walk(cid)
  const canX = overflow === 'HORIZONTAL' || overflow === 'BOTH'
  const canY = overflow === 'VERTICAL' || overflow === 'BOTH'
  return {
    x: canX ? Math.max(0, maxX - viewportW) : 0,
    y: canY ? Math.max(0, maxY - viewportH) : 0,
  }
}

export function computeScrollToOffset(
  graph: SceneGraph,
  frameId: string,
  destinationId: string,
  viewportW: number,
  viewportH: number,
  overflow: OverflowDirection,
  currentOffset: ScrollOffset = { x: 0, y: 0 },
): ScrollOffset {
  const frame = graph.getNode(frameId)
  const dest = graph.getNode(destinationId)
  if (!frame || !dest) return currentOffset
  const origin = graph.getAbsolutePosition(frameId)
  const pos = graph.getAbsolutePosition(destinationId)
  const relX = pos.x - origin.x
  const relY = pos.y - origin.y
  const maxScroll = computeMaxScroll(graph, frameId, viewportW, viewportH, overflow)
  const canX = overflow === 'HORIZONTAL' || overflow === 'BOTH'
  const canY = overflow === 'VERTICAL' || overflow === 'BOTH'
  return {
    x: canX ? Math.max(0, Math.min(maxScroll.x, relX)) : currentOffset.x,
    y: canY ? Math.max(0, Math.min(maxScroll.y, relY)) : currentOffset.y,
  }
}

/**
 * Spec 64 §5: Compute screen-space position of a hotspot / child node inside a scrolled viewport.
 * - SCROLLS: moves with scroll offset (`base - scroll`).
 * - FIXED: stays at its original viewport position (`base`).
 * - STICKY_SCROLLS: scrolls until reaching viewport edge (0), then stays pinned at 0.
 */
export function computeScrolledPosition(
  baseX: number,
  baseY: number,
  scroll: ScrollOffset,
  behavior: ScrollBehavior,
): { x: number; y: number } {
  if (behavior === 'FIXED') {
    return { x: baseX, y: baseY }
  }
  if (behavior === 'STICKY_SCROLLS') {
    return {
      // A node stored past the leading edge is already there, so scrolling does not move it.
      x: Math.max(Math.min(0, baseX), baseX - scroll.x),
      y: Math.max(Math.min(0, baseY), baseY - scroll.y),
    }
  }
  return {
    x: baseX - scroll.x,
    y: baseY - scroll.y,
  }
}

/**
 * Spec 64 §3: Detects ON_SCROLL threshold crossings.
 * Fires once when offset crosses from below threshold to >= threshold.
 * Resets when offset drops below threshold.
 */
export function detectOnScrollTriggers(
  interactions: readonly PrototypeInteraction[],
  session: PresentSessionState,
  offset: ScrollOffset,
): PrototypeInteraction[] {
  const toFire: PrototypeInteraction[] = []
  for (const ix of interactions) {
    if (ix.trigger.type !== 'ON_SCROLL') continue
    const axis: ScrollAxis = ix.trigger.scrollAxis ?? 'VERTICAL'
    const threshold = ix.trigger.scrollThresholdPx ?? 0
    const value = axis === 'HORIZONTAL' ? offset.x : offset.y
    if (value >= threshold) {
      if (!session.firedScrollInteractions.has(ix.id)) {
        session.firedScrollInteractions.add(ix.id)
        toFire.push(ix)
      }
    } else {
      session.firedScrollInteractions.delete(ix.id)
    }
  }
  return toFire
}
