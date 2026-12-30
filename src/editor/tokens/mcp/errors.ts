// Shared error codes and lookup helpers for Spec 60 token MCP tools.
// No Vue imports so unit tests run directly in Node.
import type { SceneGraph, VariableCollection } from '@open-pencil/scene-graph'
import { lookupCollection, lookupMode } from '@open-pencil/scene-graph/variables'

export type TokenErrorCode =
  | 'NOT_FOUND'
  | 'NODE_NOT_FOUND'
  | 'VARIABLE_NOT_FOUND'
  | 'UNKNOWN_FIELD'
  | 'SCOPE_NOT_ALLOWED'
  | 'SCOPE_MISMATCH'
  | 'SELECTION_ID_NOT_FOUND'
  | 'AMBIGUOUS'
  | 'DUPLICATE_NAME'
  | 'INVALID_NAME'
  | 'TYPE_MISMATCH'
  | 'INVALID_VALUE'
  | 'LAST_MODE'
  | 'DEFAULT_MODE'
  | 'BATCH_REJECTED'
  | 'BATCH_VALIDATION_FAILED'
  | 'LIMIT_EXCEEDED'
  | 'CONFLICT'
  | 'READ_ONLY'
  | 'REMOTE_VARIABLE'
  | 'NOT_LIVE'

export interface TokenErrorResult {
  error: string
  code: TokenErrorCode
}

export function tokenError(code: TokenErrorCode, error: string): TokenErrorResult {
  return { error, code }
}

export function isTokenError(value: unknown): value is TokenErrorResult {
  return (
    value !== null &&
    typeof value === 'object' &&
    'error' in value &&
    typeof (value as { error: unknown }).error === 'string' &&
    'code' in value &&
    typeof (value as { code: unknown }).code === 'string'
  )
}

export function trimName(raw: unknown): string | TokenErrorResult {
  if (typeof raw !== 'string') {
    return tokenError('INVALID_NAME', 'Name must be a non-empty string')
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return tokenError('INVALID_NAME', 'Name cannot be empty')
  }
  return trimmed
}

/** Resolve a collection by ID or exact name, matching core's findCollection messages with error codes. */
export function resolveCollection(
  graph: SceneGraph,
  ref: string,
): VariableCollection | TokenErrorResult {
  const found = lookupCollection(graph, ref)
  if (found.kind === 'found') return found.value
  if (found.kind === 'missing') {
    const names = graph
      .getLiveCollections()
      .map((c) => `"${c.name}"`)
      .join(', ')
    const suffix = names ? `; its collections: ${names}` : ''
    return tokenError('NOT_FOUND', `Collection "${ref}" not found${suffix}`)
  }
  const ids = found.matches.map((c) => c.id).join(', ')
  return tokenError(
    'AMBIGUOUS',
    `Several collections are named "${ref}"; name one by ID: ${ids}`,
  )
}

/** Resolve a mode within `collection` by ID or exact name, matching core's findModeId messages with error codes. */
export function resolveModeId(
  collection: VariableCollection,
  ref: string,
): string | TokenErrorResult {
  const found = lookupMode(collection, ref)
  if (found.kind === 'found') return found.value.modeId
  if (found.kind === 'ambiguous') {
    const modeIds = found.matches.map((m) => m.modeId).join(', ')
    return tokenError(
      'AMBIGUOUS',
      `Collection "${collection.name}" has several modes named "${ref}"; name one by ID: ${modeIds}`,
    )
  }
  const names = collection.modes.map((m) => `"${m.name}"`).join(', ')
  return tokenError(
    'NOT_FOUND',
    `Collection "${collection.name}" has no mode "${ref}"; its modes: ${names}`,
  )
}

export function hasModeName(
  collection: VariableCollection,
  name: string,
  excludeModeId?: string,
): boolean {
  return collection.modes.some((m) => m.modeId !== excludeModeId && m.name === name)
}

export function isMobileReadOnly(ctx?: { mobile?: boolean; readOnly?: boolean }): boolean {
  return Boolean(ctx?.mobile || ctx?.readOnly)
}

export function readOnlyRefusal(): TokenErrorResult {
  return tokenError('READ_ONLY', 'Document is read-only and cannot be modified')
}

export function isNodeLocked(node: { locked?: boolean } | null | undefined): boolean {
  return Boolean(node?.locked)
}
