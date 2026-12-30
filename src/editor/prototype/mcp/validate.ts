// Pure validation & error codes for Spec 55 prototype MCP tools.
// No Vue imports so tests run directly in Node.
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import {
  ACTION_OPTIONS,
  ANIMATION_OPTIONS,
  DEFAULT_ANIMATION,
  DEFAULT_OVERLAY_OPTIONS,
  DEVICE_PRESETS,
  DIRECTION_OPTIONS,
  EASING_OPTIONS,
  FRAME_DEST_TYPES,
  isSafeLinkUrl,
  requiresDestination,
  requiresFrameDestination,
  TRIGGER_OPTIONS,
  type ActionType,
  type AnimationType,
  type Direction,
  type EasingType,
  type OverlayOptions,
  type OverlayPosition,
  type PagePrototypeData,
  type PresentationSettings,
  type PrototypeAction,
  type PrototypeAnimation,
  type PrototypeFlow,
  type PrototypeInteraction,
  type PrototypeTrigger,
  type TriggerType,
} from '../interactions.ts'

export type ProtoErrorCode =
  | 'NODE_NOT_FOUND'
  | 'NOT_A_FRAME'
  | 'NOT_TOP_LEVEL'
  | 'FLOW_NOT_FOUND'
  | 'INTERACTION_NOT_FOUND'
  | 'FLOW_EXISTS'
  | 'BAD_TRIGGER'
  | 'BAD_ACTION'
  | 'BAD_URL'
  | 'BAD_ANIMATION'
  | 'BAD_COLOR'
  | 'BAD_DEVICE'
  | 'READ_ONLY'
  | 'DOC_NOT_OPEN'
  | 'PRESENT_NOT_OPEN'
  | 'NO_FLOW'
  | 'NOT_IN_VIEW'
  | 'NO_INTERACTION'
  | 'CAPTURE_FAILED'
  | 'PHASE2_UNSUPPORTED'
  | 'TOO_LARGE'
  | 'INTERNAL'

export class ProtoMcpError extends Error {
  readonly code: ProtoErrorCode
  constructor(code: ProtoErrorCode, message: string) {
    super(`${code}: ${message}`)
    this.name = 'ProtoMcpError'
    this.code = code
  }
}

export function protoError(code: ProtoErrorCode, message: string): never {
  throw new ProtoMcpError(code, message)
}

export const MAX_URL_LENGTH = 2048
export const MAX_DELAY_MS = 60_000
export const MAX_DURATION_MS = 3000
export const MAX_FLOW_NAME_LENGTH = 60
export const MAX_INTERACTIONS_PER_STATE = 5000

const TRIGGER_TYPES = new Set<string>(TRIGGER_OPTIONS.map((o) => o.value))
const ACTION_TYPES = new Set<string>(ACTION_OPTIONS.map((o) => o.value))
const ANIMATION_TYPES = new Set<string>(ANIMATION_OPTIONS.map((o) => o.value))
const DIRECTION_TYPES = new Set<string>(DIRECTION_OPTIONS.map((o) => o.value))
const EASING_TYPES = new Set<string>(EASING_OPTIONS.map((o) => o.value))
const OVERLAY_POSITIONS = new Set<string>(['CENTER', 'TRIGGER', 'OFFSET'])

const PHASE2_TRIGGERS = new Set<string>(['GAMEPAD', 'ON_GAMEPAD'])
const PHASE2_ACTIONS = new Set<string>([
  'CHANGE_TO',
  'SET_VARIABLE',
  'SET_VARIABLE_MODE',
  'CONDITIONAL',
  'UPDATE_MEDIA_RUNTIME',
])

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

export function isNodeInPage(graph: SceneGraph, pageId: string, nodeId: string): boolean {
  let current: SceneNode | undefined = graph.getNode(nodeId)
  let guard = 0
  while (current && guard < 10_000) {
    if (current.id === pageId) return true
    if (!current.parentId) return false
    current = graph.getNode(current.parentId)
    guard++
  }
  return false
}

export function resolvePageId(graph: SceneGraph, currentPageId: string, requestedPageId?: unknown): string {
  if (requestedPageId === undefined || requestedPageId === null || requestedPageId === '') {
    return currentPageId
  }
  if (typeof requestedPageId !== 'string') {
    protoError('NODE_NOT_FOUND', `invalid page_id "${String(requestedPageId)}"`)
  }
  const pages = graph.getPages()
  const found = pages.find((p) => p.id === requestedPageId)
  if (!found) {
    protoError('NODE_NOT_FOUND', `no page with id "${requestedPageId}"`)
  }
  return found.id
}

export function requireNodeOnPage(graph: SceneGraph, pageId: string, nodeId: unknown, role = 'node'): SceneNode {
  if (typeof nodeId !== 'string' || !nodeId) {
    protoError('NODE_NOT_FOUND', `no ${role} with id "${String(nodeId ?? '')}" on this page`)
  }
  const node = graph.getNode(nodeId)
  if (!node || node.id === pageId || !isNodeInPage(graph, pageId, nodeId)) {
    protoError('NODE_NOT_FOUND', `no ${role} with id "${nodeId}" on this page`)
  }
  return node
}

export function requireTopLevelFrame(graph: SceneGraph, pageId: string, nodeId: unknown, role = 'startNodeId'): SceneNode {
  const node = requireNodeOnPage(graph, pageId, nodeId, role)
  if (!FRAME_DEST_TYPES.has(node.type)) {
    protoError('NOT_A_FRAME', `node "${node.id}" (${node.type}) is not a valid frame`)
  }
  if (node.parentId !== pageId) {
    protoError('NOT_TOP_LEVEL', `node "${node.id}" must be a top-level frame on this page`)
  }
  return node
}

export function validateFlowName(name: unknown): string {
  if (typeof name !== 'string') {
    protoError('BAD_ACTION', 'flow name must be a string')
  }
  const trimmed = name.trim()
  if (trimmed.length < 1 || trimmed.length > MAX_FLOW_NAME_LENGTH) {
    protoError('BAD_ACTION', `flow name must be between 1 and ${MAX_FLOW_NAME_LENGTH} characters`)
  }
  return trimmed
}

export const TAP_TRIGGERS = new Set<string>([
  'ON_CLICK',
  'MOUSE_DOWN',
  'MOUSE_UP',
  'MOUSE_ENTER',
  'MOUSE_LEAVE',
])

export function validateColor(raw: unknown, code: ProtoErrorCode = 'BAD_COLOR'): string {
  if (typeof raw !== 'string' || !HEX_COLOR_RE.test(raw.trim())) {
    protoError(code, `invalid hex color "${String(raw ?? '')}"; expected #RRGGBB or #RRGGBBAA`)
  }
  return raw.trim().toUpperCase()
}

export function validateColorOrAuto(raw: unknown, code: ProtoErrorCode = 'BAD_COLOR'): string | undefined {
  if (typeof raw === 'string' && raw.trim().toLowerCase() === 'auto') {
    return undefined
  }
  return validateColor(raw, code)
}

export function validateUrl(raw: unknown): string {
  if (typeof raw !== 'string') {
    protoError('BAD_URL', 'url must be a string')
  }
  const trimmed = raw.trim()
  if (trimmed.length > MAX_URL_LENGTH) {
    protoError('BAD_URL', `url length ${trimmed.length} exceeds maximum ${MAX_URL_LENGTH}`)
  }
  if (!isSafeLinkUrl(trimmed)) {
    protoError('BAD_URL', `invalid or unsafe url "${trimmed}"; only http:// and https:// are allowed`)
  }
  return trimmed
}

export function validateTrigger(raw: unknown): PrototypeTrigger {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    protoError('BAD_TRIGGER', 'trigger must be an object with a type field')
  }
  const obj = raw as Record<string, unknown>
  const type = obj.type
  if (typeof type !== 'string') {
    protoError('BAD_TRIGGER', 'trigger.type must be a string')
  }
  if (PHASE2_TRIGGERS.has(type.toUpperCase())) {
    protoError('PHASE2_UNSUPPORTED', `trigger "${type}" is not supported in Phase 1`)
  }
  if (!TRIGGER_TYPES.has(type)) {
    protoError('BAD_TRIGGER', `unknown trigger type "${type}"`)
  }
  const trigger: PrototypeTrigger = { type: type as TriggerType }
  if (type === 'AFTER_DELAY') {
    const delayMs = obj.delayMs === undefined ? 1000 : obj.delayMs
    if (typeof delayMs !== 'number' || !Number.isFinite(delayMs)) {
      protoError('BAD_TRIGGER', 'trigger.delayMs must be a finite number')
    }
    if (delayMs < 0 || delayMs > MAX_DELAY_MS) {
      protoError('BAD_TRIGGER', `trigger.delayMs must be between 0 and ${MAX_DELAY_MS} (got ${delayMs})`)
    }
    trigger.delayMs = delayMs
  } else if (obj.delayMs !== undefined) {
    if (typeof obj.delayMs !== 'number' || !Number.isFinite(obj.delayMs) || obj.delayMs < 0 || obj.delayMs > MAX_DELAY_MS) {
      protoError('BAD_TRIGGER', `trigger.delayMs must be between 0 and ${MAX_DELAY_MS}`)
    }
  }
  if (type === 'KEY') {
    if (typeof obj.key !== 'string' || obj.key.length === 0) {
      protoError('BAD_TRIGGER', 'trigger.key is required for KEY trigger')
    }
    trigger.key = obj.key
  }
  return trigger
}

function validateOverlay(raw: unknown): OverlayOptions {
  if (raw === undefined || raw === null) {
    return { ...DEFAULT_OVERLAY_OPTIONS }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    protoError('BAD_ACTION', 'action.overlay must be an object')
  }
  const obj = raw as Record<string, unknown>
  const position = obj.position === undefined ? DEFAULT_OVERLAY_OPTIONS.position : obj.position
  if (typeof position !== 'string' || !OVERLAY_POSITIONS.has(position)) {
    protoError('BAD_ACTION', `unknown overlay position "${String(position)}"`)
  }
  const closeOnOutside = obj.closeOnOutside === undefined ? DEFAULT_OVERLAY_OPTIONS.closeOnOutside : obj.closeOnOutside
  if (typeof closeOnOutside !== 'boolean') {
    protoError('BAD_ACTION', 'action.overlay.closeOnOutside must be a boolean')
  }
  const dimColor = obj.dimColor === undefined ? DEFAULT_OVERLAY_OPTIONS.dimColor : validateColor(obj.dimColor, 'BAD_COLOR')
  const dimOpacity = obj.dimOpacity === undefined ? DEFAULT_OVERLAY_OPTIONS.dimOpacity : obj.dimOpacity
  if (typeof dimOpacity !== 'number' || !Number.isFinite(dimOpacity) || dimOpacity < 0 || dimOpacity > 1) {
    protoError('BAD_ACTION', 'action.overlay.dimOpacity must be between 0 and 1')
  }
  const out: OverlayOptions = {
    position: position as OverlayPosition,
    closeOnOutside,
    dimColor,
    dimOpacity,
  }
  if (obj.offsetX !== undefined) {
    if (typeof obj.offsetX !== 'number' || !Number.isFinite(obj.offsetX)) {
      protoError('BAD_ACTION', 'action.overlay.offsetX must be a finite number')
    }
    out.offsetX = obj.offsetX
  }
  if (obj.offsetY !== undefined) {
    if (typeof obj.offsetY !== 'number' || !Number.isFinite(obj.offsetY)) {
      protoError('BAD_ACTION', 'action.overlay.offsetY must be a finite number')
    }
    out.offsetY = obj.offsetY
  }
  return out
}

export function validateAction(graph: SceneGraph, pageId: string, raw: unknown): PrototypeAction {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    protoError('BAD_ACTION', 'action must be an object with a type field')
  }
  const obj = raw as Record<string, unknown>
  const type = obj.type
  if (typeof type !== 'string') {
    protoError('BAD_ACTION', 'action.type must be a string')
  }
  if (PHASE2_ACTIONS.has(type.toUpperCase())) {
    protoError('PHASE2_UNSUPPORTED', `action "${type}" is not supported in Phase 1`)
  }
  if (!ACTION_TYPES.has(type)) {
    protoError('BAD_ACTION', `unknown action type "${type}"`)
  }
  const actionType = type as ActionType
  const action: PrototypeAction = { type: actionType }

  if (actionType === 'OPEN_LINK') {
    action.url = validateUrl(obj.url)
    return action
  }

  if (requiresDestination(actionType)) {
    if (typeof obj.destinationId !== 'string' || !obj.destinationId) {
      protoError('BAD_ACTION', `action "${actionType}" requires destinationId`)
    }
    const dest = requireNodeOnPage(graph, pageId, obj.destinationId, 'destination')
    if (requiresFrameDestination(actionType) && !FRAME_DEST_TYPES.has(dest.type)) {
      protoError('NOT_A_FRAME', `destination "${dest.id}" (${dest.type}) is not a valid frame`)
    }
    action.destinationId = dest.id
    if (actionType === 'OPEN_OVERLAY' || actionType === 'SWAP_OVERLAY') {
      action.overlay = validateOverlay(obj.overlay)
    }
  }
  return action
}

export function validateAnimation(raw: unknown, base: PrototypeAnimation = DEFAULT_ANIMATION): PrototypeAnimation {
  if (raw === undefined || raw === null) {
    return { ...base }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    protoError('BAD_ANIMATION', 'animation must be an object')
  }
  const obj = raw as Record<string, unknown>
  const type = obj.type === undefined ? base.type : obj.type
  if (typeof type !== 'string' || !ANIMATION_TYPES.has(type)) {
    protoError('BAD_ANIMATION', `unknown animation type "${String(type)}"`)
  }
  const easing = obj.easing === undefined ? base.easing : obj.easing
  if (typeof easing !== 'string' || !EASING_TYPES.has(easing)) {
    protoError('BAD_ANIMATION', `unknown animation easing "${String(easing)}"`)
  }
  const durationMs = obj.durationMs === undefined ? base.durationMs : obj.durationMs
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs)) {
    protoError('BAD_ANIMATION', 'animation.durationMs must be a finite number')
  }
  if (durationMs < 0 || durationMs > MAX_DURATION_MS) {
    protoError('BAD_ANIMATION', `animation.durationMs must be between 0 and ${MAX_DURATION_MS} (got ${durationMs})`)
  }
  const direction = obj.direction === undefined ? base.direction : obj.direction
  if (direction !== undefined && (typeof direction !== 'string' || !DIRECTION_TYPES.has(direction))) {
    protoError('BAD_ANIMATION', `unknown animation direction "${String(direction)}"`)
  }
  return {
    type: type as AnimationType,
    direction: direction as Direction | undefined,
    durationMs,
    easing: easing as EasingType,
  }
}

export function resolveDevicePresetDimensions(
  settings: PresentationSettings,
): { device: string | null; width: number | null; height: number | null; backgroundColor: string | null } {
  const deviceName = settings.devicePreset ?? null
  if (!deviceName) {
    return {
      device: null,
      width: null,
      height: null,
      backgroundColor: settings.backgroundColor ?? null,
    }
  }
  const preset = DEVICE_PRESETS.find((p) => p.name === deviceName)
  if (preset) {
    return {
      device: preset.name,
      width: preset.width ?? null,
      height: preset.height ?? null,
      backgroundColor: settings.backgroundColor ?? null,
    }
  }
  return {
    device: deviceName,
    width: typeof settings.width === 'number' ? settings.width : null,
    height: typeof settings.height === 'number' ? settings.height : null,
    backgroundColor: settings.backgroundColor ?? null,
  }
}

export function validatePresentationPatch(
  current: PresentationSettings,
  patch: { device?: unknown; width?: unknown; height?: unknown; backgroundColor?: unknown },
): { next: PresentationSettings; changed: boolean } {
  let devicePreset = current.devicePreset
  let width = current.width
  let height = current.height
  let backgroundColor = current.backgroundColor

  if (patch.device !== undefined) {
    if (typeof patch.device !== 'string') {
      protoError('BAD_DEVICE', `unknown device "${String(patch.device)}"`)
    }
    if (patch.device === 'auto') {
      devicePreset = undefined
      width = undefined
      height = undefined
    } else if (patch.device === 'Custom') {
      const w = patch.width
      const h = patch.height
      if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0 || typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
        protoError('BAD_DEVICE', 'Custom device requires positive numeric width and height')
      }
      devicePreset = 'Custom'
      width = w
      height = h
    } else {
      const preset = DEVICE_PRESETS.find((p) => p.name === patch.device)
      if (!preset) {
        protoError('BAD_DEVICE', `unknown device preset "${patch.device}"`)
      }
      devicePreset = preset.name
      width = undefined
      height = undefined
    }
  } else if (patch.width !== undefined || patch.height !== undefined) {
    if (current.devicePreset !== 'Custom') {
      protoError('BAD_DEVICE', 'width and height can only be changed when device is "Custom"')
    }
    const w = patch.width ?? current.width
    const h = patch.height ?? current.height
    if (typeof w !== 'number' || !Number.isFinite(w) || w <= 0 || typeof h !== 'number' || !Number.isFinite(h) || h <= 0) {
      protoError('BAD_DEVICE', 'Custom device requires positive numeric width and height')
    }
    width = w
    height = h
  }

  if (patch.backgroundColor !== undefined) {
    backgroundColor = validateColorOrAuto(patch.backgroundColor, 'BAD_COLOR')
  }

  const next: PresentationSettings = {}
  if (devicePreset !== undefined) next.devicePreset = devicePreset
  if (devicePreset === 'Custom' && width !== undefined) next.width = width
  if (devicePreset === 'Custom' && height !== undefined) next.height = height
  if (backgroundColor !== undefined) next.backgroundColor = backgroundColor

  const changed =
    (next.devicePreset ?? null) !== (current.devicePreset ?? null) ||
    (next.backgroundColor ?? null) !== (current.backgroundColor ?? null) ||
    (next.width ?? null) !== (current.width ?? null) ||
    (next.height ?? null) !== (current.height ?? null)

  return { next, changed }
}

export function validateFlowPresentationPatch(
  current: PrototypeFlow,
  patch: { device?: unknown; width?: unknown; height?: unknown; backgroundColor?: unknown },
): { next: PrototypeFlow; changed: boolean } {
  const { next: settingsNext, changed } = validatePresentationPatch(
    {
      devicePreset: current.device,
      width: current.width,
      height: current.height,
      backgroundColor: current.backgroundColor,
    },
    patch,
  )
  const next: PrototypeFlow = {
    id: current.id,
    name: current.name,
    startNodeId: current.startNodeId,
  }
  if (settingsNext.devicePreset !== undefined) next.device = settingsNext.devicePreset
  if (settingsNext.width !== undefined) next.width = settingsNext.width
  if (settingsNext.height !== undefined) next.height = settingsNext.height
  if (settingsNext.backgroundColor !== undefined) next.backgroundColor = settingsNext.backgroundColor
  return { next, changed }
}

/** Post-write integrity validation for persisted node interactions. */
export function isValidStoredInteractions(raw: unknown): raw is PrototypeInteraction[] {
  if (!Array.isArray(raw)) return false
  for (const ix of raw) {
    if (!ix || typeof ix !== 'object') return false
    const obj = ix as Record<string, unknown>
    if (typeof obj.id !== 'string' || !obj.id) return false
    const trigger = obj.trigger as Record<string, unknown> | undefined
    if (!trigger || typeof trigger.type !== 'string' || !TRIGGER_TYPES.has(trigger.type)) return false
    const action = obj.action as Record<string, unknown> | undefined
    if (!action || typeof action.type !== 'string' || !ACTION_TYPES.has(action.type)) return false
    const anim = obj.animation as Record<string, unknown> | undefined
    if (!anim || typeof anim.type !== 'string' || !ANIMATION_TYPES.has(anim.type)) return false
    if (typeof anim.durationMs !== 'number' || !Number.isFinite(anim.durationMs) || anim.durationMs < 0 || anim.durationMs > MAX_DURATION_MS) return false
    if (typeof anim.easing !== 'string' || !EASING_TYPES.has(anim.easing)) return false
  }
  return true
}

/** Post-write integrity validation for persisted page prototype data. */
export function isValidStoredPageData(raw: unknown): raw is PagePrototypeData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj.flows)) return false
  for (const flow of obj.flows) {
    if (!flow || typeof flow !== 'object') return false
    const f = flow as Record<string, unknown>
    if (typeof f.id !== 'string' || typeof f.name !== 'string' || typeof f.startNodeId !== 'string') return false
    if (f.device !== undefined && typeof f.device !== 'string') return false
    if (f.backgroundColor !== undefined && (typeof f.backgroundColor !== 'string' || !HEX_COLOR_RE.test(f.backgroundColor))) {
      return false
    }
  }
  const settings = obj.settings as Record<string, unknown> | undefined
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return false
  if (settings.devicePreset !== undefined && typeof settings.devicePreset !== 'string') return false
  if (
    settings.backgroundColor !== undefined &&
    (typeof settings.backgroundColor !== 'string' || !HEX_COLOR_RE.test(settings.backgroundColor))
  ) {
    return false
  }
  return true
}
