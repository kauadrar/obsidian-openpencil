// Spec 62 Item 7 & Spec 68 R3: Compact `get_node` mode (`compact: true` / `fields`) with
// `strokeWeight` / `stroke_weight` whitelist support.
import { suggestClosestNames } from './args.ts'

export const DERIVED_GEOMETRY_KEYS: ReadonlySet<string> = new Set([
  'fillGeometry',
  'strokeGeometry',
  'derivedTextGlyphs',
  'vectorNetwork',
  'keyframeTracks',
  'textPathData',
  'textPathBox',
])

export const DEFAULT_NODE_VALUES: Readonly<Record<string, unknown>> = {
  opacity: 1,
  visible: true,
  rotation: 0,
  blendMode: 'NORMAL',
  locked: false,
  isMask: false,
}

/** Every key `get_node` can report, so a field the serializer left out on this node is still a known one. */
const KNOWN_NODE_FIELDS: readonly string[] = [
  'id', 'name', 'type', 'parent', 'x', 'y', 'width', 'height', 'fills', 'strokes', 'strokeWeight', 'effects',
  'opacity', 'cornerRadius', 'rotation', 'visible', 'locked', 'characters', 'componentPropertyDefinitions',
  'componentPropertyReferences', 'componentPropertyAssignments', 'fontFamily', 'fontSize', 'fontWeight', 'italic',
  'textAlignHorizontal', 'textAlignVertical', 'textAutoResize', 'textDirection', 'lineHeight', 'letterSpacing',
  'textCase', 'textDecoration', 'maxLines', 'layoutMode', 'layoutDirection', 'itemSpacing', 'boundVariables',
  'explicitVariableModes', 'children', 'childCount', 'constraints', 'scrollBehavior', 'overflowDirection',
]

/** What a key the serializer omits at its default stands for, when `fields` asks for it. */
const OMITTED_VALUES: Readonly<Record<string, unknown>> = {
  fills: [], strokes: [], effects: [], opacity: 1, cornerRadius: 0, rotation: 0, visible: true, locked: false,
}

const ALWAYS_KEEP_KEYS: ReadonlySet<string> = new Set(['id', 'name', 'type', 'parent'])

const NO_STROKE_WEIGHT_TYPES: ReadonlySet<string> = new Set(['GROUP', 'DOCUMENT', 'PAGE'])

const FIELD_ALIASES: Readonly<Record<string, string>> = {
  stroke_weight: 'strokeWeight',
}

export interface CompactNodeOptions {
  compact?: boolean
  fields?: readonly string[]
}

export interface UnknownFieldError {
  ok: false
  code: 'UNKNOWN_FIELD'
  error: string
  field: string
  suggestions: string[]
}

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined || value === '') return true
  if (Array.isArray(value) && value.length === 0) return true
  return false
}

function stripCompact(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(value)) {
    if (ALWAYS_KEEP_KEYS.has(key)) {
      out[key] = val
      continue
    }
    if (DERIVED_GEOMETRY_KEYS.has(key)) continue
    if (isEmptyValue(val)) continue
    if (key in DEFAULT_NODE_VALUES && val === DEFAULT_NODE_VALUES[key]) continue
    if (key === 'children' && Array.isArray(val)) {
      out[key] = val.map((child) =>
        child && typeof child === 'object' && !Array.isArray(child)
          ? stripCompact(child as Record<string, unknown>)
          : child,
      )
      continue
    }
    out[key] = val
  }
  return out
}

function resolveStrokeWeight(node: Record<string, unknown>): number | null {
  if (typeof node.type === 'string' && NO_STROKE_WEIGHT_TYPES.has(node.type)) {
    return null
  }
  if (typeof node.strokeWeight === 'number' && Number.isFinite(node.strokeWeight)) {
    return node.strokeWeight
  }
  return null
}

/**
 * Applies `compact` and/or `fields` filtering to a serialized `get_node` result.
 * When neither option is supplied, returns the original object untouched.
 */
export function compactNodeResult(
  node: Record<string, unknown>,
  options: CompactNodeOptions = {},
): Record<string, unknown> | UnknownFieldError {
  const { compact = false, fields } = options
  if (!compact && (!fields || fields.length === 0)) {
    return node
  }

  const allowedSet = new Set<string>([...KNOWN_NODE_FIELDS, ...Object.keys(node)])
  const allowedKeys = [...allowedSet].sort()

  if (fields && fields.length > 0) {
    for (const rawField of fields) {
      const field = FIELD_ALIASES[rawField] ?? rawField
      if (!allowedSet.has(field)) {
        const suggestions = suggestClosestNames(field, allowedKeys, 2)
        const hint = suggestions.length > 0 ? ` Did you mean '${suggestions[0]}'?` : ''
        // The message is cut at 200 characters, so the one name Spec 68 R3 wants listed goes first.
        const allowedList = ['strokeWeight', ...allowedKeys.filter((key) => key !== 'strokeWeight')].join(', ')
        const full = `Unknown field '${rawField}'.${hint} Allowed: ${allowedList}`
        return {
          ok: false,
          code: 'UNKNOWN_FIELD',
          error: full.length > 200 ? full.slice(0, 197) + '...' : full,
          field: rawField,
          suggestions,
        }
      }
    }
  }

  const base = compact ? stripCompact(node) : node
  if (!fields || fields.length === 0) return base

  // Spec 68 R3: only `id` and what was asked for.
  const out: Record<string, unknown> = { id: node.id }
  for (const rawField of fields) {
    const field = FIELD_ALIASES[rawField] ?? rawField
    if (field === 'strokeWeight') {
      out.strokeWeight = resolveStrokeWeight(node)
    } else if (field in base) {
      out[field] = base[field]
    } else if (!compact) {
      if (field in node) out[field] = node[field]
      else if (field in OMITTED_VALUES) out[field] = OMITTED_VALUES[field]
      else if (field === 'characters' && node.type === 'TEXT') out[field] = ''
    }
  }
  return out
}
