// Phase 1 Prototype model & validation (spec 54).
// Stored in pluginData under key 'openpencil.prototype' (node interactions on nodes,
// page flows & presentation settings on root node keyed by pageId).

export type TriggerType =
  | 'ON_CLICK'
  | 'ON_DRAG'
  | 'WHILE_HOVERING'
  | 'WHILE_PRESSING'
  | 'MOUSE_ENTER'
  | 'MOUSE_LEAVE'
  | 'MOUSE_DOWN'
  | 'MOUSE_UP'
  | 'AFTER_DELAY'
  | 'KEY'
  | 'ON_SCROLL'

export type ActionType =
  | 'NAVIGATE'
  | 'BACK'
  | 'OPEN_OVERLAY'
  | 'SWAP_OVERLAY'
  | 'CLOSE_OVERLAY'
  | 'SCROLL_TO'
  | 'OPEN_LINK'
  | 'SET_VARIABLE_MODE'
  | 'SET_VARIABLE'
  | 'CHANGE_TO'
  | 'CONDITIONAL'

export type ScrollAxis = 'VERTICAL' | 'HORIZONTAL'
export type ConditionOperator = 'EQ' | 'NEQ' | 'GT' | 'GTE' | 'LT' | 'LTE'
export type OverflowDirection = 'NONE' | 'VERTICAL' | 'HORIZONTAL' | 'BOTH'
export type ScrollBehavior = 'SCROLLS' | 'FIXED' | 'STICKY_SCROLLS'
export type PropagateMatchBy = 'NAME' | 'TYPE'

export type AnimationType =
  | 'INSTANT'
  | 'DISSOLVE'
  | 'PUSH'
  | 'SLIDE_IN'
  | 'SLIDE_OUT'
  | 'MOVE_IN'
  | 'MOVE_OUT'
  | 'SMART_ANIMATE'

export type Direction = 'LEFT' | 'RIGHT' | 'TOP' | 'BOTTOM'
export type EasingType = 'LINEAR' | 'EASE_IN' | 'EASE_OUT' | 'EASE_IN_OUT' | 'GENTLE' | 'BOUNCY'
export type OverlayPosition = 'CENTER' | 'TRIGGER' | 'OFFSET'

export interface PrototypeTrigger {
  type: TriggerType
  delayMs?: number // AFTER_DELAY (default 1000, range 0..60000)
  key?: string // KEY (single key)
  scrollAxis?: ScrollAxis // ON_SCROLL (default VERTICAL)
  scrollThresholdPx?: number // ON_SCROLL (default 0, must be >= 0)
}

/** The one trigger type each optional trigger field belongs to. */
export const TRIGGER_FIELD_OWNERS = {
  delayMs: 'AFTER_DELAY',
  key: 'KEY',
  scrollAxis: 'ON_SCROLL',
  scrollThresholdPx: 'ON_SCROLL',
} as const satisfies Record<Exclude<keyof PrototypeTrigger, 'type'>, TriggerType>

/** `trigger` without the fields that belong to another type, as left behind by a type change. */
export function stripTrigger(trigger: PrototypeTrigger): PrototypeTrigger {
  const kept = Object.entries(trigger).filter(
    ([field]) => !Object.hasOwn(TRIGGER_FIELD_OWNERS, field)
      || TRIGGER_FIELD_OWNERS[field as keyof typeof TRIGGER_FIELD_OWNERS] === trigger.type,
  )
  return Object.fromEntries(kept) as unknown as PrototypeTrigger
}

export interface OverlayOptions {
  position: OverlayPosition
  offsetX?: number
  offsetY?: number
  closeOnOutside: boolean
  dimColor: string
  dimOpacity: number // 0..1
}

export interface SetVariablePayload {
  variableId: string
  value: string | number | boolean
}

export interface ConditionPayload {
  variableId: string
  operator: ConditionOperator
  value: string | number | boolean
}

export interface PrototypeAction {
  type: ActionType
  destinationId?: string | null
  destinationPageId?: string
  url?: string
  overlay?: OverlayOptions
  collectionId?: string
  modeId?: string
  scopeFrameId?: string
  variable?: SetVariablePayload
  componentId?: string
  condition?: ConditionPayload
  ifActions?: PrototypeAction[]
  elseActions?: PrototypeAction[]
}

export interface PrototypeAnimation {
  type: AnimationType
  direction?: Direction
  durationMs: number // 0..3000 (default 300)
  easing: EasingType
}

export interface PrototypeInteraction {
  id: string
  trigger: PrototypeTrigger
  action: PrototypeAction
  animation: PrototypeAnimation
}

export interface PrototypeFlow {
  id: string
  name: string
  startNodeId: string
  device?: string
  width?: number
  height?: number
  backgroundColor?: string
}

export interface PresentationSettings {
  devicePreset?: string
  backgroundColor?: string
  width?: number
  height?: number
}

export interface PagePrototypeData {
  flows: PrototypeFlow[]
  settings: PresentationSettings
}

export const TRIGGER_OPTIONS: readonly { value: TriggerType; label: string }[] = [
  { value: 'ON_CLICK', label: 'On click / tap' },
  { value: 'ON_DRAG', label: 'On drag' },
  { value: 'WHILE_HOVERING', label: 'While hovering' },
  { value: 'WHILE_PRESSING', label: 'While pressing' },
  { value: 'MOUSE_ENTER', label: 'Mouse enter' },
  { value: 'MOUSE_LEAVE', label: 'Mouse leave' },
  { value: 'MOUSE_DOWN', label: 'Mouse down' },
  { value: 'MOUSE_UP', label: 'Mouse up' },
  { value: 'AFTER_DELAY', label: 'After delay' },
  { value: 'KEY', label: 'Key press' },
  { value: 'ON_SCROLL', label: 'On scroll' },
]

export const ACTION_OPTIONS: readonly { value: ActionType; label: string }[] = [
  { value: 'NAVIGATE', label: 'Navigate to' },
  { value: 'BACK', label: 'Back' },
  { value: 'OPEN_OVERLAY', label: 'Open overlay' },
  { value: 'SWAP_OVERLAY', label: 'Swap overlay' },
  { value: 'CLOSE_OVERLAY', label: 'Close overlay' },
  { value: 'SCROLL_TO', label: 'Scroll to' },
  { value: 'OPEN_LINK', label: 'Open link' },
  { value: 'SET_VARIABLE_MODE', label: 'Set variable mode' },
  { value: 'SET_VARIABLE', label: 'Set variable' },
  { value: 'CHANGE_TO', label: 'Change to' },
  { value: 'CONDITIONAL', label: 'Conditional' },
]

export const SCROLL_AXIS_OPTIONS: readonly ScrollAxis[] = ['VERTICAL', 'HORIZONTAL']
export const CONDITION_OPERATOR_OPTIONS: readonly ConditionOperator[] = ['EQ', 'NEQ', 'GT', 'GTE', 'LT', 'LTE']
export const OVERFLOW_DIRECTION_OPTIONS: readonly OverflowDirection[] = ['NONE', 'VERTICAL', 'HORIZONTAL', 'BOTH']
export const SCROLL_BEHAVIOR_OPTIONS: readonly ScrollBehavior[] = ['SCROLLS', 'FIXED', 'STICKY_SCROLLS']
export const PROPAGATE_MATCH_BY_OPTIONS: readonly PropagateMatchBy[] = ['NAME', 'TYPE']

export const ANIMATION_OPTIONS: readonly { value: AnimationType; label: string }[] = [
  { value: 'INSTANT', label: 'Instant' },
  { value: 'DISSOLVE', label: 'Dissolve' },
  { value: 'PUSH', label: 'Push' },
  { value: 'SLIDE_IN', label: 'Slide in' },
  { value: 'SLIDE_OUT', label: 'Slide out' },
  { value: 'MOVE_IN', label: 'Move in' },
  { value: 'MOVE_OUT', label: 'Move out' },
  { value: 'SMART_ANIMATE', label: 'Smart Animate' },
]

export const DIRECTION_OPTIONS: readonly { value: Direction; label: string }[] = [
  { value: 'LEFT', label: 'Left' },
  { value: 'RIGHT', label: 'Right' },
  { value: 'TOP', label: 'Top' },
  { value: 'BOTTOM', label: 'Bottom' },
]

export const EASING_OPTIONS: readonly { value: EasingType; label: string }[] = [
  { value: 'LINEAR', label: 'Linear' },
  { value: 'EASE_IN', label: 'Ease in' },
  { value: 'EASE_OUT', label: 'Ease out' },
  { value: 'EASE_IN_OUT', label: 'Ease in and out' },
  { value: 'GENTLE', label: 'Gentle' },
  { value: 'BOUNCY', label: 'Bouncy' },
]

export const DEVICE_PRESETS: readonly { name: string; width?: number; height?: number }[] = [
  { name: 'Desktop 1440', width: 1440, height: 900 },
  { name: 'iPhone 14', width: 390, height: 844 },
  { name: 'iPhone 15 Pro', width: 393, height: 852 },
  { name: 'iPad Pro 11', width: 834, height: 1194 },
  { name: 'None (fit frame)' },
]

export const DEFAULT_OVERLAY_OPTIONS: OverlayOptions = {
  position: 'CENTER',
  closeOnOutside: true,
  dimColor: '#000000',
  dimOpacity: 0.3,
}

export const OVERLAY_POSITION_OPTIONS: readonly OverlayPosition[] = ['CENTER', 'TRIGGER', 'OFFSET']

/** Present trigger compatibility matrix (Spec 58 section 6.10). */
export const TRIGGER_COMPATIBILITY_MATRIX: Readonly<Record<TriggerType, { web: string; mobile: string; notes: string }>> = {
  ON_CLICK: { web: 'yes', mobile: 'yes', notes: 'Click/tap on hotspot; all matching interactions run in array order.' },
  ON_DRAG: { web: 'no', mobile: 'no', notes: 'Not implemented in Present; stored only.' },
  WHILE_HOVERING: { web: 'no', mobile: 'no', notes: 'P2 Web-only hover state; no hover on mobile.' },
  WHILE_PRESSING: { web: 'no', mobile: 'no', notes: 'P2 Web-only press state; no hover/press hold on mobile.' },
  MOUSE_ENTER: { web: 'yes', mobile: 'no', notes: 'Pointer enter event.' },
  MOUSE_LEAVE: { web: 'yes', mobile: 'no', notes: 'Pointer leave event.' },
  MOUSE_DOWN: { web: 'yes', mobile: 'no', notes: 'Pointer down event.' },
  MOUSE_UP: { web: 'yes', mobile: 'no', notes: 'Pointer up event.' },
  AFTER_DELAY: { web: 'yes', mobile: 'yes', notes: 'delayMs default 1000, max 60000; starts on frame enter.' },
  KEY: { web: 'yes', mobile: 'keyboard', notes: 'Single key, case-insensitive, no modifiers.' },
  ON_SCROLL: { web: 'yes', mobile: 'yes', notes: 'Fires once per threshold crossing on scrollAxis; resets below threshold.' },
}

export const DEFAULT_ANIMATION: PrototypeAnimation = {
  type: 'INSTANT',
  durationMs: 300,
  easing: 'EASE_OUT',
}

export const FRAME_DEST_TYPES = new Set(['FRAME', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE'])

export function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
}

export function createDefaultInteraction(destinationId?: string | null): PrototypeInteraction {
  return {
    id: makeId('ix'),
    trigger: { type: 'ON_CLICK' },
    action: { type: 'NAVIGATE', destinationId: destinationId ?? null },
    animation: { ...DEFAULT_ANIMATION },
  }
}

export function clampDuration(ms: number): number {
  if (!Number.isFinite(ms)) return 300
  return Math.max(0, Math.min(3000, Math.round(ms)))
}

export function isSafeLinkUrl(raw: string | undefined | null): boolean {
  if (!raw) return false
  try {
    const parsed = new URL(raw.trim())
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

export function requiresDestination(action: ActionType): boolean {
  return action === 'NAVIGATE' || action === 'OPEN_OVERLAY' || action === 'SWAP_OVERLAY' || action === 'SCROLL_TO'
}

export function requiresFrameDestination(action: ActionType): boolean {
  return action === 'NAVIGATE' || action === 'OPEN_OVERLAY' || action === 'SWAP_OVERLAY'
}

export function requiresNodeInFrame(action: ActionType): boolean {
  return action === 'SCROLL_TO'
}

/**
 * Shared case-insensitive enum normalizer (Spec 64 §4).
 * Strings are trimmed, whitespace/hyphens collapsed to `_`, and uppercased.
 * Non-strings pass through unchanged so validation reports a type error.
 */
export function normalizeEnumInput(value: unknown): unknown {
  if (typeof value !== 'string') return value
  return value.trim().replace(/[\s-]+/g, '_').toUpperCase()
}

/** Normalizes scrollBehavior and maps alias `STICKY` -> `STICKY_SCROLLS` (Spec 64 §4/§5). */
export function normalizeScrollBehaviorInput(value: unknown): unknown {
  const normalized = normalizeEnumInput(value)
  if (normalized === 'STICKY') return 'STICKY_SCROLLS'
  return normalized
}

export function nextFlowName(flows: readonly PrototypeFlow[]): string {
  const used = new Set(flows.map((f) => f.name))
  for (let i = 1; i < 1000; i++) {
    const candidate = `Flow ${i}`
    if (!used.has(candidate)) return candidate
  }
  return `Flow ${flows.length + 1}`
}

export function usesDirection(type: AnimationType): boolean {
  return type === 'PUSH' || type === 'SLIDE_IN' || type === 'SLIDE_OUT' || type === 'MOVE_IN' || type === 'MOVE_OUT'
}
