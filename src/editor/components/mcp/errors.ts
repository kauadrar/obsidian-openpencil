// Shared error codes, stale-ID session tracking, and plan tokens for Spec 61 component/library MCP tools.
import type { SceneGraph } from '@open-pencil/scene-graph'

export type ComponentMcpErrorCode =
  | 'NODE_NOT_FOUND'
  | 'NODE_ID_REPLACED'
  | 'WRONG_NODE_TYPE'
  | 'PAGE_NOT_FOUND'
  | 'INVALID_ARGUMENT'
  | 'PLAN_STALE'
  | 'PARTIAL_BLOCKED'
  | 'LIBRARY_NOT_FOUND'
  | 'LIBRARY_NOT_ENABLED'
  | 'LIBRARY_REVISION_NOT_FOUND'
  | 'LIBRARY_REVISION_CONFLICT'
  | 'LIBRARY_INTEGRITY_ERROR'
  | 'LIBRARY_ASSET_MISSING'
  | 'LIBRARY_NO_ASSETS'
  | 'BEHAVIOUR_VALUE_UNKNOWN'
  | 'BEHAVIOUR_SLOT_UNKNOWN'
  | 'BEHAVIOUR_STATE_AMBIGUOUS'
  | 'BEHAVIOUR_SCAFFOLD_FAILED'

export interface ComponentMcpErrorOptions {
  retryable?: boolean
  mayHaveApplied?: boolean
}

export class ComponentMcpError extends Error {
  readonly code: ComponentMcpErrorCode
  readonly retryable: boolean
  readonly mayHaveApplied: boolean

  constructor(code: ComponentMcpErrorCode, message: string, options: ComponentMcpErrorOptions = {}) {
    super(`${code}: ${message}`)
    this.name = 'ComponentMcpError'
    this.code = code
    this.retryable = options.retryable ?? false
    this.mayHaveApplied = options.mayHaveApplied ?? false
  }
}

export function componentError(
  code: ComponentMcpErrorCode,
  message: string,
  options?: ComponentMcpErrorOptions,
): never {
  throw new ComponentMcpError(code, message, options)
}

/**
 * Per-document session map of node IDs replaced by `convert_to_components` (R2, E9).
 * Never persisted to the document; cleared when the document closes.
 * Accepts either an object key (live Editor/SceneGraph) or a normalized file path string (headless stdio).
 */
export type ReplacedIdDocKey = object | string

const replacedIdsByObj = new WeakMap<object, Map<string, string>>()
const replacedIdsByPath = new Map<string, Map<string, string>>()

function normalizeDocPath(key: string): string {
  return key.replace(/\\/g, '/')
}

function getExistingMap(docKey: ReplacedIdDocKey): Map<string, string> | undefined {
  return typeof docKey === 'string'
    ? replacedIdsByPath.get(normalizeDocPath(docKey))
    : replacedIdsByObj.get(docKey)
}

function getOrCreateMap(docKey: ReplacedIdDocKey): Map<string, string> {
  if (typeof docKey === 'string') {
    const norm = normalizeDocPath(docKey)
    let map = replacedIdsByPath.get(norm)
    if (!map) {
      map = new Map<string, string>()
      replacedIdsByPath.set(norm, map)
    }
    return map
  }
  let map = replacedIdsByObj.get(docKey)
  if (!map) {
    map = new Map<string, string>()
    replacedIdsByObj.set(docKey, map)
  }
  return map
}

export function recordReplacedIds(docKey: ReplacedIdDocKey, replacements: Record<string, string>): void {
  const entries = Object.entries(replacements)
  if (entries.length === 0) return
  const map = getOrCreateMap(docKey)
  for (const [oldId, newId] of entries) {
    map.set(oldId, newId)
  }
}

export function lookupReplacedId(docKey: ReplacedIdDocKey, id: string): string | undefined {
  return getExistingMap(docKey)?.get(id)
}

/**
 * Checks common node-ID argument fields (`id`, `node_id`, `ids`) against the session's replaced-ID map.
 * Returns the first matching replacement so core tools (`get_node`, `set_text`, etc.) can emit `NODE_ID_REPLACED`.
 */
export function findReplacedIdInArgs(
  docKey: ReplacedIdDocKey,
  args: Record<string, unknown>,
): { oldId: string; newId: string } | null {
  const candidates: string[] = []
  if (typeof args.id === 'string' && args.id.trim()) candidates.push(args.id.trim())
  if (typeof args.node_id === 'string' && args.node_id.trim()) candidates.push(args.node_id.trim())
  if (Array.isArray(args.ids)) {
    for (const item of args.ids) {
      if (typeof item === 'string' && item.trim()) candidates.push(item.trim())
    }
  }
  for (const oldId of candidates) {
    const newId = lookupReplacedId(docKey, oldId)
    if (newId) return { oldId, newId }
  }
  return null
}

export function clearReplacedIds(docKey: ReplacedIdDocKey): void {
  if (typeof docKey === 'string') {
    replacedIdsByPath.delete(normalizeDocPath(docKey))
  } else {
    replacedIdsByObj.delete(docKey)
  }
}

/**
 * Throws `NODE_ID_REPLACED` if any ID in `ids` was replaced by `convert_to_components` in this session.
 * Does not alias/resolve the ID (D3).
 */
export function assertNoReplacedIds(docKey: ReplacedIdDocKey, ids: readonly string[]): void {
  const map = getExistingMap(docKey)
  if (!map || map.size === 0) return
  for (const id of ids) {
    const newId = map.get(id)
    if (newId !== undefined) {
      componentError('NODE_ID_REPLACED', `${id} was replaced by ${newId} when converted; use ${newId}`)
    }
  }
}

/**
 * FNV-1a 32-bit digest for deterministic plan tokens (Node & browser safe, no node:crypto import).
 */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Computes a lightweight plan token representing the current relevant state of a document and plan payload.
 */
export function computePlanToken(graph: SceneGraph, scope: string, payload: unknown): string {
  const nodes = [...graph.getAllNodes()]
  const nodeSig = nodes
    .map((n) => `${n.id}:${n.type}:${n.name}:${n.parentId ?? ''}:${n.componentId ?? ''}:${n.x},${n.y},${n.width},${n.height}`)
    .sort()
    .join('|')
  const root = graph.getNode(graph.rootId)
  const rootPluginSig = JSON.stringify(root?.pluginData ?? [])
  const payloadSig = JSON.stringify(payload ?? null)
  return `${scope}-${fnv1aHex(`${nodeSig}#${rootPluginSig}#${payloadSig}`)}`
}

export function assertPlanTokenMatches(expected: string, provided: string | undefined, scope: string): void {
  if (!provided) {
    componentError('PLAN_STALE', `Missing plan_token for ${scope}; re-run with dry_run: true first`)
  }
  if (provided !== expected) {
    componentError('PLAN_STALE', `plan_token for ${scope} no longer matches the document; re-run with dry_run: true`)
  }
}
