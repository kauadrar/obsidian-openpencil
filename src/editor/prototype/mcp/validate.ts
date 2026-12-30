// Pure validation & error codes for Spec 55 prototype MCP tools.
// No Vue imports so tests run directly in Node.
import type { SceneGraph, SceneNode } from '@open-pencil/scene-graph'
import {
  ACTION_OPTIONS,
  ANIMATION_OPTIONS,
  CONDITION_OPERATOR_OPTIONS,
  DEFAULT_ANIMATION,
  DEFAULT_OVERLAY_OPTIONS,
  DEVICE_PRESETS,
  DIRECTION_OPTIONS,
  EASING_OPTIONS,
  FRAME_DEST_TYPES,
  isSafeLinkUrl,
  normalizeEnumInput,
  normalizeScrollBehaviorInput,
  TRIGGER_FIELD_OWNERS,
  OVERFLOW_DIRECTION_OPTIONS,
  OVERLAY_POSITION_OPTIONS,
  PROPAGATE_MATCH_BY_OPTIONS,
  requiresDestination,
  requiresFrameDestination,
  requiresNodeInFrame,
  SCROLL_AXIS_OPTIONS,
  SCROLL_BEHAVIOR_OPTIONS,
  TRIGGER_OPTIONS,
  usesDirection,
  type ActionType,
  type AnimationType,
  type ConditionOperator,
  type Direction,
  type EasingType,
  type OverflowDirection,
  type OverlayOptions,
  type OverlayPosition,
  type PagePrototypeData,
  type PresentationSettings,
  type PropagateMatchBy,
  type PrototypeAction,
  type PrototypeAnimation,
  type PrototypeFlow,
  type PrototypeInteraction,
  type PrototypeTrigger,
  type ScrollAxis,
  type ScrollBehavior,
  type TriggerType,
} from '../interactions.ts'
import { readOverflowDirection } from '../persist.ts'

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
  | 'BATCH_EMPTY'
  | 'BATCH_TOO_LARGE'
  | 'BAD_BATCH_OP'
  | 'BATCH_FAILED'
  | 'BAD_ARGUMENT'
  | 'BAD_SCROLL'
  | 'VARIABLE_NOT_FOUND'
  | 'MODE_NOT_FOUND'
  | 'AMBIGUOUS_TARGET'
  | 'PAGE_MISMATCH'
  | 'INVALID_INPUT'
  | 'INVALID_ACTION'
  | 'INVALID_DESTINATION'
  | 'SCROLL_TARGET_NOT_IN_FRAME'
  | 'SCROLL_TARGET_IS_FRAME'
  | 'SCROLL_REQUIRES_SCROLLING_FRAME'
  | 'TYPE_MISMATCH'
  | 'NOT_AN_INSTANCE'
  | 'CONDITIONAL_TOO_DEEP'
  | 'SCALE_OUT_OF_RANGE'

export class ProtoMcpError extends Error {
  readonly code: ProtoErrorCode
  readonly details?: Record<string, unknown>
  constructor(code: ProtoErrorCode, message: string, details?: Record<string, unknown>) {
    super(`${code}: ${message}`)
    this.name = 'ProtoMcpError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

export function protoError(code: ProtoErrorCode, message: string, details?: Record<string, unknown>): never {
  throw new ProtoMcpError(code, message, details)
}

export const MAX_URL_LENGTH = 2048
export const MAX_DELAY_MS = 60_000
export const MAX_DURATION_MS = 3000
export const MAX_FLOW_NAME_LENGTH = 60
export const MAX_INTERACTIONS_PER_STATE = 5000
export const MAX_BATCH_OPS = 1000

const TRIGGER_LIST = TRIGGER_OPTIONS.map((o) => o.value)
const ACTION_LIST = ACTION_OPTIONS.map((o) => o.value)
const ANIMATION_LIST = ANIMATION_OPTIONS.map((o) => o.value)
const DIRECTION_LIST = DIRECTION_OPTIONS.map((o) => o.value)
const EASING_LIST = EASING_OPTIONS.map((o) => o.value)

const TRIGGER_TYPES = new Set<string>(TRIGGER_LIST)
const ACTION_TYPES = new Set<string>(ACTION_LIST)
const ANIMATION_TYPES = new Set<string>(ANIMATION_LIST)
const DIRECTION_TYPES = new Set<string>(DIRECTION_LIST)
const EASING_TYPES = new Set<string>(EASING_LIST)
const OVERLAY_POSITIONS = new Set<string>(OVERLAY_POSITION_OPTIONS)
const SCROLL_AXES = new Set<string>(SCROLL_AXIS_OPTIONS)
const CONDITION_OPERATORS = new Set<string>(CONDITION_OPERATOR_OPTIONS)
const OVERFLOW_DIRECTIONS = new Set<string>(OVERFLOW_DIRECTION_OPTIONS)
const SCROLL_BEHAVIORS = new Set<string>(SCROLL_BEHAVIOR_OPTIONS)
const PROPAGATE_MATCH_BYS = new Set<string>(PROPAGATE_MATCH_BY_OPTIONS)

const PHASE2_TRIGGERS = new Set<string>(['GAMEPAD', 'ON_GAMEPAD'])
const PHASE2_ACTIONS = new Set<string>(['UPDATE_MEDIA_RUNTIME'])

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

export const MAX_CONDITIONAL_DEPTH = 2

function normalizeEnum(raw: string): string {
  return normalizeEnumInput(raw) as string
}

export function isStrictDescendant(graph: SceneGraph, ancestorId: string, nodeId: string): boolean {
  if (ancestorId === nodeId) return false
  let current: SceneNode | undefined = graph.getNode(nodeId)
  let guard = 0
  while (current && guard < 10_000) {
    if (!current.parentId) return false
    if (current.parentId === ancestorId) return true
    current = graph.getNode(current.parentId)
    guard++
  }
  return false
}

export function findOwningTopLevelFrameId(graph: SceneGraph, pageId: string, nodeId: string): string | null {
  let current: SceneNode | undefined = graph.getNode(nodeId)
  let guard = 0
  while (current && guard < 10_000) {
    if (current.parentId === pageId && FRAME_DEST_TYPES.has(current.type)) {
      return current.id
    }
    if (current.id === pageId || !current.parentId) return null
    current = graph.getNode(current.parentId)
    guard++
  }
  return null
}

export function isRootFrame(graph: SceneGraph, nodeId: string): boolean {
  const node = graph.getNode(nodeId)
  if (!node || !node.parentId) return false
  const pageIds = new Set(graph.getPages().map((p) => p.id))
  return pageIds.has(node.parentId) && FRAME_DEST_TYPES.has(node.type)
}

export function validateOverflowDirection(raw: unknown): OverflowDirection {
  const norm = normalizeEnumInput(raw)
  if (typeof norm !== 'string' || !OVERFLOW_DIRECTIONS.has(norm)) {
    protoError(
      'INVALID_INPUT',
      `Invalid overflowDirection: expected one of ${OVERFLOW_DIRECTION_OPTIONS.join(', ')}`,
    )
  }
  return norm as OverflowDirection
}

export function validateScrollBehavior(raw: unknown): ScrollBehavior {
  const norm = normalizeScrollBehaviorInput(raw)
  if (typeof norm !== 'string' || !SCROLL_BEHAVIORS.has(norm)) {
    protoError(
      'INVALID_INPUT',
      `Invalid scrollBehavior: expected one of ${SCROLL_BEHAVIOR_OPTIONS.join(', ')}`,
    )
  }
  return norm as ScrollBehavior
}

export function validatePropagateMatchBy(raw: unknown): PropagateMatchBy {
  const norm = normalizeEnumInput(raw)
  if (typeof norm !== 'string' || !PROPAGATE_MATCH_BYS.has(norm)) {
    protoError(
      'INVALID_INPUT',
      `Invalid matchBy: expected one of ${PROPAGATE_MATCH_BY_OPTIONS.join(', ')} for a targetScope list; nodeId applies to an object targetScope`,
    )
  }
  return norm as PropagateMatchBy
}

/** matchBy for an object targetScope (spec 58 H), which has its own two ways of finding a target. */
export function validateScopeMatchBy(raw: unknown): 'name' | 'nodeId' {
  const norm = normalizeEnumInput(raw)
  if (norm === 'NAME') return 'name'
  if (norm === 'NODEID') return 'nodeId'
  protoError('INVALID_INPUT', 'Invalid matchBy: expected one of name, nodeId for an object targetScope; TYPE applies to a targetScope list')
}

export function validateScreenshotScale(raw: unknown): number {
  if (raw === undefined) return 1
  if (typeof raw !== 'number' || Number.isNaN(raw)) {
    protoError('INVALID_INPUT', 'scale must be a number')
  }
  if (!Number.isFinite(raw) || raw < 1 || raw > 3) {
    protoError('SCALE_OUT_OF_RANGE', 'scale must be between 1 and 3')
  }
  return raw
}

export function findPageIdForNode(graph: SceneGraph, nodeId: string): string | null {
  const pageIds = new Set(graph.getPages().map((p) => p.id))
  let current: SceneNode | undefined = graph.getNode(nodeId)
  let guard = 0
  while (current && guard < 10_000) {
    if (pageIds.has(current.id)) return current.id
    if (!current.parentId) return null
    current = graph.getNode(current.parentId)
    guard++
  }
  return null
}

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
  if (typeof obj.type !== 'string') {
    protoError('BAD_TRIGGER', 'trigger.type must be a string')
  }
  const type = normalizeEnum(obj.type)
  if (PHASE2_TRIGGERS.has(type)) {
    protoError('PHASE2_UNSUPPORTED', `trigger "${obj.type}" is not supported in Phase 1`)
  }
  if (!TRIGGER_TYPES.has(type)) {
    protoError('BAD_TRIGGER', `unknown trigger type "${obj.type}"; expected one of: ${TRIGGER_LIST.join(', ')}`)
  }
  const known = ['type', ...Object.keys(TRIGGER_FIELD_OWNERS)]
  const unknown = Object.keys(obj).filter((field) => !known.includes(field))
  if (unknown.length > 0) {
    protoError(
      'BAD_TRIGGER',
      `unknown trigger field ${unknown.map((field) => `"${field}"`).join(', ')}; expected one of: ${known.join(', ')}`,
    )
  }
  for (const [field, owner] of Object.entries(TRIGGER_FIELD_OWNERS)) {
    if (type !== owner && obj[field] !== undefined) {
      protoError('BAD_TRIGGER', `trigger.${field} is only allowed on ${owner} triggers (got ${type})`)
    }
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
  }
  if (type === 'KEY') {
    if (typeof obj.key !== 'string' || obj.key.length === 0) {
      protoError('BAD_TRIGGER', 'trigger.key is required for KEY trigger')
    }
    trigger.key = obj.key
  }
  if (type === 'ON_SCROLL') {
    const rawAxis = obj.scrollAxis === undefined ? 'VERTICAL' : obj.scrollAxis
    const axis = normalizeEnumInput(rawAxis)
    if (typeof axis !== 'string' || !SCROLL_AXES.has(axis)) {
      protoError(
        'INVALID_INPUT',
        `Invalid scrollAxis: expected one of ${SCROLL_AXIS_OPTIONS.join(', ')}`,
      )
    }
    const threshold = obj.scrollThresholdPx === undefined ? 0 : obj.scrollThresholdPx
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0) {
      protoError('INVALID_INPUT', 'trigger.scrollThresholdPx must be a finite number >= 0')
    }
    trigger.scrollAxis = axis as ScrollAxis
    trigger.scrollThresholdPx = threshold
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
  const rawPos = obj.position === undefined ? DEFAULT_OVERLAY_OPTIONS.position : obj.position
  if (typeof rawPos !== 'string') {
    protoError('BAD_ACTION', `unknown overlay position "${String(rawPos)}"; expected one of: ${OVERLAY_POSITION_OPTIONS.join(', ')}`)
  }
  const position = normalizeEnum(rawPos)
  if (!OVERLAY_POSITIONS.has(position)) {
    protoError('BAD_ACTION', `unknown overlay position "${rawPos}"; expected one of: ${OVERLAY_POSITION_OPTIONS.join(', ')}`)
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

function checkVariableValueType(variableType: string, value: unknown): boolean {
  if (variableType === 'BOOLEAN') return typeof value === 'boolean'
  if (variableType === 'FLOAT') return typeof value === 'number' && Number.isFinite(value)
  if (variableType === 'STRING') return typeof value === 'string'
  if (variableType === 'COLOR') return typeof value === 'string' && HEX_COLOR_RE.test(value.trim())
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
}

/** The variables and collections an action names, its CONDITIONAL branches included. */
function tokenReferences(action: PrototypeAction): Array<{ kind: 'variable' | 'collection'; id: string }> {
  const own = [
    ...(action.variable ? [{ kind: 'variable' as const, id: action.variable.variableId }] : []),
    ...(action.condition ? [{ kind: 'variable' as const, id: action.condition.variableId }] : []),
    ...(action.collectionId ? [{ kind: 'collection' as const, id: action.collectionId }] : []),
  ]
  return [...own, ...[...(action.ifActions ?? []), ...(action.elseActions ?? [])].flatMap(tokenReferences)]
}

/** The ids a stored action already names, which an edit may keep after they are deleted. */
export function referencedTokenIds(action: PrototypeAction): Set<string> {
  return new Set(tokenReferences(action).map((ref) => ref.id))
}

/** A variable is deleted on its own or with its collection; either way only old bindings still reach it. */
function isDeletedVariable(graph: SceneGraph, id: string): boolean {
  const variable = graph.variables.get(id)
  return Boolean(variable && (variable.deleted || graph.variableCollections.get(variable.collectionId)?.deleted))
}

/** Why an action cannot be copied: it names a variable or collection the document no longer has. */
export function deletedReferenceReason(graph: SceneGraph, action: PrototypeAction): 'DELETED_VARIABLE' | 'DELETED_COLLECTION' | null {
  for (const { kind, id } of tokenReferences(action)) {
    if (kind === 'variable' && (!graph.variables.has(id) || isDeletedVariable(graph, id))) return 'DELETED_VARIABLE'
    const collection = kind === 'collection' ? graph.variableCollections.get(id) : null
    if (kind === 'collection' && (!collection || collection.deleted)) return 'DELETED_COLLECTION'
  }
  return null
}

/** Refuses new wiring to a variable that is missing or deleted; an id the stored action already has stays. */
function requireWirableVariable(graph: SceneGraph, id: string, keptIds: ReadonlySet<string>): void {
  if (keptIds.has(id)) return
  if (isDeletedVariable(graph, id)) {
    protoError('VARIABLE_NOT_FOUND', `variable "${id}" was deleted; use a variable that is still in the document`)
  }
  if (!graph.variables.has(id)) protoError('VARIABLE_NOT_FOUND', `no variable with id "${id}"`)
}

export function validateAction(
  graph: SceneGraph,
  pageId: string,
  raw: unknown,
  sourceNodeId?: string,
  conditionalDepth = 0,
  keptIds: ReadonlySet<string> = new Set(),
): PrototypeAction {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    protoError('BAD_ACTION', 'action must be an object with a type field')
  }
  const obj = raw as Record<string, unknown>
  if (typeof obj.type !== 'string') {
    protoError('BAD_ACTION', 'action.type must be a string')
  }
  const type = normalizeEnum(obj.type)
  if (PHASE2_ACTIONS.has(type)) {
    protoError('PHASE2_UNSUPPORTED', `action "${obj.type}" is not supported in Phase 1`)
  }
  if (!ACTION_TYPES.has(type)) {
    protoError('BAD_ACTION', `unknown action type "${obj.type}"; expected one of: ${ACTION_LIST.join(', ')}`)
  }
  const actionType = type as ActionType
  const action: PrototypeAction = { type: actionType }

  if (actionType === 'OPEN_LINK') {
    action.url = validateUrl(obj.url)
    return action
  }

  if (actionType === 'SET_VARIABLE_MODE') {
    if (typeof obj.collectionId !== 'string' || !obj.collectionId) {
      protoError('BAD_ACTION', 'action "SET_VARIABLE_MODE" requires collectionId')
    }
    if (typeof obj.modeId !== 'string' || !obj.modeId) {
      protoError('BAD_ACTION', 'action "SET_VARIABLE_MODE" requires modeId')
    }
    const collection = graph.variableCollections.get(obj.collectionId)
    const kept = keptIds.has(obj.collectionId)
    if (collection?.deleted && !kept) {
      protoError('VARIABLE_NOT_FOUND', `variable collection "${obj.collectionId}" was deleted; use a collection that is still in the document`)
    }
    if (!collection && !kept) {
      protoError('VARIABLE_NOT_FOUND', `no variable collection with id "${obj.collectionId}"`)
    }
    if (collection && !collection.modes.some((m) => m.modeId === obj.modeId)) {
      protoError('MODE_NOT_FOUND', `no mode with id "${obj.modeId}" in collection "${obj.collectionId}"`)
    }
    action.collectionId = obj.collectionId
    action.modeId = obj.modeId
    if (obj.scopeFrameId !== undefined && obj.scopeFrameId !== null) {
      if (typeof obj.scopeFrameId !== 'string' || !graph.getNode(obj.scopeFrameId)) {
        protoError('NODE_NOT_FOUND', `no scopeFrameId with id "${String(obj.scopeFrameId)}"`)
      }
      action.scopeFrameId = obj.scopeFrameId
    }
    return action
  }

  if (actionType === 'SET_VARIABLE') {
    const vObj = obj.variable
    if (!vObj || typeof vObj !== 'object' || Array.isArray(vObj)) {
      protoError('INVALID_ACTION', 'SET_VARIABLE requires variable: { variableId, value }')
    }
    const { variableId, value } = vObj as Record<string, unknown>
    if (typeof variableId !== 'string' || !variableId) {
      protoError('INVALID_ACTION', 'SET_VARIABLE requires variable.variableId')
    }
    requireWirableVariable(graph, variableId, keptIds)
    const variable = graph.variables.get(variableId)
    if (variable && !checkVariableValueType(variable.type, value)) {
      protoError(
        'TYPE_MISMATCH',
        `value ${JSON.stringify(value)} does not match variable "${variableId}" type ${variable.type}`,
      )
    }
    action.variable = { variableId, value: value as string | number | boolean }
    return action
  }

  if (actionType === 'CHANGE_TO') {
    if (sourceNodeId) {
      const sourceNode = graph.getNode(sourceNodeId)
      if (!sourceNode || sourceNode.type !== 'INSTANCE') {
        protoError('NOT_AN_INSTANCE', `CHANGE_TO requires an INSTANCE source node (got ${sourceNode?.type ?? 'missing'})`)
      }
    }
    if (typeof obj.componentId !== 'string' || !obj.componentId) {
      protoError('INVALID_DESTINATION', 'CHANGE_TO requires componentId')
    }
    const targetComp = graph.getNode(obj.componentId)
    if (!targetComp || (targetComp.type !== 'COMPONENT' && targetComp.type !== 'COMPONENT_SET')) {
      protoError(
        'INVALID_DESTINATION',
        `componentId "${obj.componentId}" must be a COMPONENT or COMPONENT_SET`,
      )
    }
    action.componentId = targetComp.id
    return action
  }

  if (actionType === 'CONDITIONAL') {
    if (conditionalDepth >= MAX_CONDITIONAL_DEPTH) {
      protoError(
        'CONDITIONAL_TOO_DEEP',
        `CONDITIONAL nesting exceeds maximum depth of ${MAX_CONDITIONAL_DEPTH}`,
      )
    }
    const condObj = obj.condition
    if (!condObj || typeof condObj !== 'object' || Array.isArray(condObj)) {
      protoError('INVALID_ACTION', 'CONDITIONAL requires condition: { variableId, operator, value }')
    }
    const { variableId, operator, value } = condObj as Record<string, unknown>
    if (typeof variableId !== 'string' || !variableId) {
      protoError('INVALID_ACTION', 'CONDITIONAL requires condition.variableId')
    }
    const normOp = normalizeEnumInput(operator)
    if (typeof normOp !== 'string' || !CONDITION_OPERATORS.has(normOp)) {
      protoError(
        'INVALID_INPUT',
        `Invalid operator: expected one of ${CONDITION_OPERATOR_OPTIONS.join(', ')}`,
      )
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      protoError('INVALID_INPUT', 'condition.value must be a string, number, or boolean')
    }
    const rawIf = obj.ifActions
    if (!Array.isArray(rawIf)) {
      protoError('INVALID_ACTION', 'CONDITIONAL requires ifActions array')
    }
    const rawElse = obj.elseActions === undefined ? [] : obj.elseActions
    if (!Array.isArray(rawElse)) {
      protoError('INVALID_ACTION', 'CONDITIONAL elseActions must be an array')
    }
    requireWirableVariable(graph, variableId, keptIds)
    action.condition = {
      variableId,
      operator: normOp as ConditionOperator,
      value,
    }
    action.ifActions = rawIf.map((sub) => validateAction(graph, pageId, sub, sourceNodeId, conditionalDepth + 1, keptIds))
    action.elseActions = rawElse.map((sub) => validateAction(graph, pageId, sub, sourceNodeId, conditionalDepth + 1, keptIds))
    return action
  }

  if (requiresNodeInFrame(actionType)) {
    if (typeof obj.destinationId !== 'string' || !obj.destinationId) {
      protoError('INVALID_ACTION', 'SCROLL_TO requires destinationId')
    }
    const dest = graph.getNode(obj.destinationId)
    if (!dest) {
      protoError('NODE_NOT_FOUND', `no destination with id "${obj.destinationId}" in this document`)
    }
    if (isRootFrame(graph, dest.id)) {
      protoError('SCROLL_TARGET_IS_FRAME', `SCROLL_TO destination "${dest.id}" cannot be a top-level frame`)
    }
    if (sourceNodeId) {
      const owningFrameId = findOwningTopLevelFrameId(graph, pageId, sourceNodeId)
      if (!owningFrameId || !isStrictDescendant(graph, owningFrameId, dest.id)) {
        protoError(
          'SCROLL_TARGET_NOT_IN_FRAME',
          `destination "${dest.id}" is not a strict descendant of owning frame "${owningFrameId ?? 'none'}"`,
          { nodeId: dest.id, frameId: owningFrameId },
        )
      }
      if (readOverflowDirection(graph, owningFrameId) === 'NONE') {
        protoError(
          'SCROLL_REQUIRES_SCROLLING_FRAME',
          `owning frame "${owningFrameId}" has overflowDirection NONE`,
          { frameId: owningFrameId },
        )
      }
    }
    action.destinationId = dest.id
    return action
  }

  if (requiresDestination(actionType)) {
    if (typeof obj.destinationId !== 'string' || !obj.destinationId) {
      protoError('BAD_ACTION', `action "${actionType}" requires destinationId`)
    }
    // Global document lookup; never parse "pageId:nodeId" because Figma IDs may contain ":".
    const dest = graph.getNode(obj.destinationId)
    if (!dest) {
      protoError('NODE_NOT_FOUND', `no destination with id "${obj.destinationId}" in this document`)
    }
    if (obj.destinationPageId !== undefined && obj.destinationPageId !== null) {
      if (typeof obj.destinationPageId !== 'string' || !obj.destinationPageId) {
        protoError('PAGE_MISMATCH', `invalid destinationPageId "${String(obj.destinationPageId)}"`)
      }
      const targetPage = graph.getPages().find((p) => p.id === obj.destinationPageId)
      if (!targetPage || !isNodeInPage(graph, obj.destinationPageId, dest.id)) {
        protoError(
          'PAGE_MISMATCH',
          `destination "${dest.id}" is not a descendant of page "${obj.destinationPageId}"`,
        )
      }
      action.destinationPageId = obj.destinationPageId
    }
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

export function validateAnimationWithIgnored(
  raw: unknown,
  base: PrototypeAnimation = DEFAULT_ANIMATION,
): { animation: PrototypeAnimation; ignoredFields: string[] } {
  const ignoredFields: string[] = []
  if (raw === undefined || raw === null) {
    const out: PrototypeAnimation = {
      type: base.type,
      durationMs: base.durationMs,
      easing: base.easing,
    }
    if (usesDirection(out.type)) {
      out.direction = base.direction ?? 'LEFT'
    }
    return { animation: out, ignoredFields }
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    protoError('BAD_ANIMATION', 'animation must be an object')
  }
  const obj = raw as Record<string, unknown>
  const rawType = obj.type === undefined ? base.type : obj.type
  if (typeof rawType !== 'string') {
    protoError('BAD_ANIMATION', `unknown animation type "${String(rawType)}"; expected one of: ${ANIMATION_LIST.join(', ')}`)
  }
  const type = normalizeEnum(rawType)
  if (!ANIMATION_TYPES.has(type)) {
    protoError('BAD_ANIMATION', `unknown animation type "${rawType}"; expected one of: ${ANIMATION_LIST.join(', ')}`)
  }
  const rawEasing = obj.easing === undefined ? base.easing : obj.easing
  if (typeof rawEasing !== 'string') {
    protoError('BAD_ANIMATION', `unknown animation easing "${String(rawEasing)}"; expected one of: ${EASING_LIST.join(', ')}`)
  }
  const easing = normalizeEnum(rawEasing)
  if (!EASING_TYPES.has(easing)) {
    protoError('BAD_ANIMATION', `unknown animation easing "${rawEasing}"; expected one of: ${EASING_LIST.join(', ')}`)
  }
  const durationMs = obj.durationMs === undefined ? base.durationMs : obj.durationMs
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs)) {
    protoError('BAD_ANIMATION', 'animation.durationMs must be a finite number')
  }
  if (durationMs < 0 || durationMs > MAX_DURATION_MS) {
    protoError('BAD_ANIMATION', `animation.durationMs must be between 0 and ${MAX_DURATION_MS} (got ${durationMs})`)
  }
  const animation: PrototypeAnimation = {
    type: type as AnimationType,
    durationMs,
    easing: easing as EasingType,
  }
  if (usesDirection(animation.type)) {
    const rawDir = obj.direction === undefined ? (base.direction ?? 'LEFT') : obj.direction
    if (typeof rawDir !== 'string') {
      protoError('BAD_ANIMATION', `unknown animation direction "${String(rawDir)}"; expected one of: ${DIRECTION_LIST.join(', ')}`)
    }
    const direction = normalizeEnum(rawDir)
    if (!DIRECTION_TYPES.has(direction)) {
      protoError('BAD_ANIMATION', `unknown animation direction "${rawDir}"; expected one of: ${DIRECTION_LIST.join(', ')}`)
    }
    animation.direction = direction as Direction
  } else if (obj.direction !== undefined) {
    ignoredFields.push('direction')
  }
  return { animation, ignoredFields }
}

export function validateAnimation(raw: unknown, base: PrototypeAnimation = DEFAULT_ANIMATION): PrototypeAnimation {
  return validateAnimationWithIgnored(raw, base).animation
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
