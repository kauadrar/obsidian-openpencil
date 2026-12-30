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
  | 'BEHAVIOUR_VALUE_UNKNOWN'
  | 'BEHAVIOUR_SLOT_UNKNOWN'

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
 */
const replacedIdsByDoc = new WeakMap<object, Map<string, string>>()

function getOrCreateMap(docKey: object): Map<string, string> {
  let map = replacedIdsByDoc.get(docKey)
  if (!map) {
    map = new Map<string, string>()
    replacedIdsByDoc.set(docKey, map)
  }
  return map
}

export function recordReplacedIds(docKey: object, replacements: Record<string, string>): void {
  const entries = Object.entries(replacements)
  if (entries.length === 0) return
  const map = getOrCreateMap(docKey)
  for (const [oldId, newId] of entries) {
    map.set(oldId, newId)
  }
}

export function lookupReplacedId(docKey: object, id: string): string | undefined {
  return replacedIdsByDoc.get(docKey)?.get(id)
}

export function clearReplacedIds(docKey: object): void {
  replacedIdsByDoc.delete(docKey)
}

/**
 * Throws `NODE_ID_REPLACED` if any ID in `ids` was replaced by `convert_to_components` in this session.
 * Does not alias/resolve the ID (D3).
 */
export function assertNoReplacedIds(docKey: object, ids: readonly string[]): void {
  const map = replacedIdsByDoc.get(docKey)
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
function fnv1aHex(input: string): string {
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
