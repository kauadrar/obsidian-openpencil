// Spec 62 Item 7: Compact `get_node` mode (`compact: true` / `fields`).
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

const ALWAYS_KEEP_KEYS: ReadonlySet<string> = new Set(['id', 'name', 'type', 'parent'])

export interface CompactNodeOptions {
  compact?: boolean
  fields?: readonly string[]
}

export interface UnknownFieldError {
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

  // Validate requested field names against the full node keys before compacting removes defaults.
  if (fields && fields.length > 0) {
    const knownKeys = Object.keys(node)
    const knownSet = new Set(knownKeys)
    for (const field of fields) {
      if (!knownSet.has(field)) {
        const suggestions = suggestClosestNames(field, knownKeys, 2)
        const hint = suggestions.length > 0 ? ` Did you mean '${suggestions[0]}'?` : ''
        return {
          code: 'UNKNOWN_FIELD',
          error: `Unknown field '${field}'.${hint}`,
          field,
          suggestions,
        }
      }
    }
  }

  const base = compact ? stripCompact(node) : node
  if (!fields || fields.length === 0) return base

  const out: Record<string, unknown> = {}
  for (const key of ALWAYS_KEEP_KEYS) {
    if (key in base) out[key] = base[key]
    else if (key in node) out[key] = node[key]
  }
  for (const field of fields) {
    if (field in base) out[field] = base[field]
    else if (field in node && !compact) out[field] = node[field]
  }
  return out
}
