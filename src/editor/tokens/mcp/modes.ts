// P0-A & P1-A: Mode CRUD, variable/collection renaming, enhanced create_collection, create_variable, and set_variable.
// Reuses @open-pencil/core 0.19.0 & @open-pencil/scene-graph 0.19.0 APIs directly.
import type { FigmaAPI, FigmaVariableValue } from '@open-pencil/core/figma-api'
import type { ColorProfile, SceneGraph, VariableType } from '@open-pencil/scene-graph'
import { isLibraryCollection, isLibraryVariable } from '@open-pencil/scene-graph'
import { parseColor } from '@open-pencil/scene-graph/color'
import { parseCSSEasing, parseCSSTime } from '@open-pencil/scene-graph/css'
import { parseVariableFormula, VariableFormulaError } from '@open-pencil/scene-graph/variables'
import {
  hasModeName,
  isTokenError,
  resolveCollection,
  resolveModeId,
  tokenError,
  trimName,
  type TokenErrorResult,
} from './errors.ts'

const FIGMA_EASING_TYPES = new Set([
  'EASE_IN',
  'EASE_OUT',
  'EASE_IN_AND_OUT',
  'LINEAR',
  'EASE_IN_BACK',
  'EASE_OUT_BACK',
  'EASE_IN_AND_OUT_BACK',
  'GENTLE',
  'QUICK',
  'BOUNCY',
  'SLOW',
  'HOLD',
])

export function parseVariableValue(
  type: VariableType,
  value: string,
  profile: ColorProfile,
): { value: FigmaVariableValue } | TokenErrorResult {
  if (type === 'COLOR') {
    try {
      return { value: parseColor(value, profile) }
    } catch (err) {
      return tokenError('INVALID_VALUE', err instanceof Error ? err.message : `Invalid color "${value}"`)
    }
  }
  if (type === 'BOOLEAN') {
    if (value !== 'true' && value !== 'false') {
      return tokenError('INVALID_VALUE', `"${value}" is not "true" or "false"`)
    }
    return { value: value === 'true' }
  }
  if (type === 'STRING') return { value }
  if (type === 'FLOAT') {
    const num = Number(value)
    return Number.isFinite(num)
      ? { value: num }
      : tokenError('INVALID_VALUE', `"${value}" is not a number`)
  }
  if (type === 'TIMING') {
    const seconds = parseCSSTime(value)
    return seconds === null
      ? tokenError('INVALID_VALUE', `"${value}" is not a time such as 250ms or 0.25s`)
      : { value: seconds }
  }
  const upper = value.trim().toUpperCase()
  if (FIGMA_EASING_TYPES.has(upper)) {
    return { value: { type: upper } as unknown as FigmaVariableValue }
  }
  const easing = parseCSSEasing(value)
  if (!easing) {
    return tokenError('INVALID_VALUE', `"${value}" is not an easing preset or a CSS cubic-bezier()`)
  }
  return { value: easing as unknown as FigmaVariableValue }
}

function assertLocalCollection(collection: { remote?: boolean } & Record<string, unknown>): TokenErrorResult | null {
  if (isLibraryCollection(collection as never)) {
    return tokenError('REMOTE_VARIABLE', 'Cannot edit a remote collection')
  }
  return null
}

function assertLocalVariable(variable: { remote?: boolean } & Record<string, unknown>): TokenErrorResult | null {
  if (isLibraryVariable(variable as never)) {
    return tokenError('REMOTE_VARIABLE', 'Cannot edit a remote variable')
  }
  return null
}

export function execCreateMode(graph: SceneGraph, args: Record<string, unknown>) {
  const collection = resolveCollection(graph, String(args.collection ?? ''))
  if (isTokenError(collection)) return collection
  const remoteErr = assertLocalCollection(collection as unknown as Record<string, unknown>)
  if (remoteErr) return remoteErr

  const name = trimName(args.name)
  if (isTokenError(name)) return name
  if (hasModeName(collection, name)) {
    return tokenError('DUPLICATE_NAME', `Mode "${name}" already exists in collection "${collection.name}"`)
  }

  let sourceModeId: string | undefined
  if (args.source_mode !== undefined && args.source_mode !== null) {
    const resolved = resolveModeId(collection, String(args.source_mode))
    if (isTokenError(resolved)) return resolved
    sourceModeId = resolved
  }

  const modeId = graph.createMode(collection.id, name, sourceModeId)
  if (!modeId) {
    return tokenError('NOT_FOUND', `Collection "${collection.id}" not found`)
  }
  return {
    collection_id: collection.id,
    mode_id: modeId,
    name,
    is_default: collection.defaultModeId === modeId,
  }
}

export function execRenameMode(graph: SceneGraph, args: Record<string, unknown>) {
  const collection = resolveCollection(graph, String(args.collection ?? ''))
  if (isTokenError(collection)) return collection
  const remoteErr = assertLocalCollection(collection as unknown as Record<string, unknown>)
  if (remoteErr) return remoteErr

  const modeId = resolveModeId(collection, String(args.mode ?? ''))
  if (isTokenError(modeId)) return modeId

  const name = trimName(args.name)
  if (isTokenError(name)) return name

  const current = collection.modes.find((m) => m.modeId === modeId)
  if (current && current.name === name) {
    return { collection_id: collection.id, mode_id: modeId, name, changed: false }
  }
  if (hasModeName(collection, name, modeId)) {
    return tokenError('DUPLICATE_NAME', `Mode "${name}" already exists in collection "${collection.name}"`)
  }

  graph.renameMode(collection.id, modeId, name)
  return { collection_id: collection.id, mode_id: modeId, name }
}

export function execDeleteMode(graph: SceneGraph, args: Record<string, unknown>) {
  const collection = resolveCollection(graph, String(args.collection ?? ''))
  if (isTokenError(collection)) return collection
  const remoteErr = assertLocalCollection(collection as unknown as Record<string, unknown>)
  if (remoteErr) return remoteErr

  const modeId = resolveModeId(collection, String(args.mode ?? ''))
  if (isTokenError(modeId)) return modeId

  if (collection.modes.length <= 1) {
    return tokenError('LAST_MODE', `Cannot delete the only mode in collection "${collection.name}"`)
  }

  let nextDefaultModeId: string | undefined
  if (collection.defaultModeId === modeId) {
    if (args.set_default_to === undefined || args.set_default_to === null) {
      return tokenError(
        'DEFAULT_MODE',
        `Cannot delete the default mode of collection "${collection.name}" without set_default_to`,
      )
    }
    const target = resolveModeId(collection, String(args.set_default_to))
    if (isTokenError(target)) return target
    if (target === modeId) {
      return tokenError('CONFLICT', 'set_default_to cannot be the mode being deleted')
    }
    nextDefaultModeId = target
  }

  const variablesAffected = collection.variableIds.filter((id) => {
    const v = graph.variables.get(id)
    return v && !v.deleted && modeId in v.valuesByMode
  }).length

  if (args.dry_run === true) {
    return {
      deleted_mode_id: modeId,
      variables_affected: variablesAffected,
      ...(nextDefaultModeId ? { new_default_mode_id: nextDefaultModeId } : {}),
      applied: false,
    }
  }

  if (nextDefaultModeId) {
    graph.setDefaultMode(collection.id, nextDefaultModeId)
  }
  graph.removeMode(collection.id, modeId)
  return {
    deleted_mode_id: modeId,
    variables_affected: variablesAffected,
    ...(nextDefaultModeId ? { new_default_mode_id: nextDefaultModeId } : {}),
    applied: true,
  }
}

export function execSetDefaultMode(graph: SceneGraph, args: Record<string, unknown>) {
  const collection = resolveCollection(graph, String(args.collection ?? ''))
  if (isTokenError(collection)) return collection
  const remoteErr = assertLocalCollection(collection as unknown as Record<string, unknown>)
  if (remoteErr) return remoteErr

  const modeId = resolveModeId(collection, String(args.mode ?? ''))
  if (isTokenError(modeId)) return modeId

  if (collection.defaultModeId === modeId) {
    return { collection_id: collection.id, mode_id: modeId, changed: false }
  }
  graph.setDefaultMode(collection.id, modeId)
  return { collection_id: collection.id, mode_id: modeId }
}

export function execRenameVariable(graph: SceneGraph, args: Record<string, unknown>) {
  const id = String(args.id ?? '')
  const variable = graph.variables.get(id)
  if (!variable || variable.deleted) {
    return tokenError('NOT_FOUND', `Variable "${id}" not found`)
  }
  const remoteErr = assertLocalVariable(variable as unknown as Record<string, unknown>)
  if (remoteErr) return remoteErr

  const name = trimName(args.name)
  if (isTokenError(name)) return name
  if (/[.{}]/.test(name)) {
    return tokenError('INVALID_NAME', `Invalid variable name "${name}": cannot contain ".", "{", or "}"`)
  }
  if (variable.name === name) {
    return { id, name, changed: false }
  }

  graph.willChangeVariable(id)
  variable.name = name
  return { id, name }
}

export function execRenameCollection(graph: SceneGraph, args: Record<string, unknown>) {
  const collection = resolveCollection(graph, String(args.id ?? ''))
  if (isTokenError(collection)) return collection
  const remoteErr = assertLocalCollection(collection as unknown as Record<string, unknown>)
  if (remoteErr) return remoteErr

  const name = trimName(args.name)
  if (isTokenError(name)) return name
  if (collection.name === name) {
    return { id: collection.id, name, changed: false }
  }

  graph.willChangeCollection(collection.id)
  collection.name = name
  return { id: collection.id, name }
}

export function execCreateCollection(graph: SceneGraph, figma: FigmaAPI, args: Record<string, unknown>) {
  const name = trimName(args.name)
  if (isTokenError(name)) return name

  const rawModes = args.modes
  let modeNames: string[] | undefined
  if (rawModes !== undefined) {
    if (!Array.isArray(rawModes) || rawModes.length === 0) {
      return tokenError('INVALID_NAME', 'modes must be a non-empty array of mode names')
    }
    modeNames = []
    const seen = new Set<string>()
    for (const entry of rawModes) {
      const mName = trimName(entry)
      if (isTokenError(mName)) return mName
      if (seen.has(mName)) {
        return tokenError('DUPLICATE_NAME', `Duplicate mode name "${mName}" in modes`)
      }
      seen.add(mName)
      modeNames.push(mName)
    }
  }

  let defaultModeName: string | undefined
  if (args.default_mode !== undefined) {
    const defName = trimName(args.default_mode)
    if (isTokenError(defName)) return defName
    if (modeNames && !modeNames.includes(defName)) {
      return tokenError(
        'NOT_FOUND',
        `default_mode "${defName}" is not in modes: ${modeNames.map((m) => `"${m}"`).join(', ')}`,
      )
    }
    defaultModeName = defName
  }

  const created = figma.variables.createVariableCollection(name)
  const collection = graph.variableCollections.get(created.id)
  if (!collection) return tokenError('NOT_FOUND', `Collection "${created.id}" could not be read`)

  if (modeNames) {
    const firstModeId = collection.defaultModeId
    graph.renameMode(collection.id, firstModeId, modeNames[0])
    const modeIdByName = new Map<string, string>([[modeNames[0], firstModeId]])
    for (let i = 1; i < modeNames.length; i++) {
      const modeId = graph.createMode(collection.id, modeNames[i])
      if (modeId) modeIdByName.set(modeNames[i], modeId)
    }
    if (defaultModeName && modeIdByName.has(defaultModeName)) {
      const targetId = modeIdByName.get(defaultModeName)!
      if (targetId !== collection.defaultModeId) {
        graph.setDefaultMode(collection.id, targetId)
      }
    }
  }

  return graph.variableCollections.get(collection.id)
}

export function execCreateVariable(graph: SceneGraph, figma: FigmaAPI, args: Record<string, unknown>) {
  const name = trimName(args.name)
  if (isTokenError(name)) return name
  const type = args.type as VariableType
  const collection = resolveCollection(graph, String(args.collection_id ?? ''))
  if (isTokenError(collection)) return collection
  const remoteErr = assertLocalCollection(collection as unknown as Record<string, unknown>)
  if (remoteErr) return remoteErr

  // Parse default `value` first so nothing is created on error.
  const parsedDefault =
    args.value === undefined
      ? undefined
      : parseVariableValue(type, String(args.value), graph.documentColorSpace)
  if (parsedDefault && isTokenError(parsedDefault)) return parsedDefault

  // Resolve and parse all per-mode `values` before creating anything.
  const modeValues = new Map<string, FigmaVariableValue>()
  if (args.values !== undefined) {
    if (!args.values || typeof args.values !== 'object' || Array.isArray(args.values)) {
      return tokenError('INVALID_VALUE', 'values must be an object mapping mode ID or name to value string')
    }
    for (const [modeRef, rawVal] of Object.entries(args.values as Record<string, unknown>)) {
      const modeId = resolveModeId(collection, modeRef)
      if (isTokenError(modeId)) return modeId
      if (modeValues.has(modeId)) {
        return tokenError('CONFLICT', `Multiple keys in values resolve to the same mode "${modeId}"`)
      }
      const parsed = parseVariableValue(type, String(rawVal), graph.documentColorSpace)
      if (isTokenError(parsed)) return parsed
      modeValues.set(modeId, parsed.value)
    }
  }

  const variable = figma.variables.createVariable(name, collection.id, type)
  for (const modeId of Object.keys(variable.valuesByMode)) {
    if (modeValues.has(modeId)) {
      variable.setValueForMode(modeId, modeValues.get(modeId)!)
    } else if (parsedDefault) {
      variable.setValueForMode(modeId, parsedDefault.value)
    }
  }

  return graph.variables.get(variable.id)
}

export function execSetVariable(
  graph: SceneGraph,
  figma: FigmaAPI,
  args: Record<string, unknown>,
  coreSetVariable: (figma: FigmaAPI, args: Record<string, unknown>) => unknown,
) {
  const given = [args.value, args.formula, args.css].filter((p) => p !== undefined)
  if (given.length !== 1) {
    return tokenError('INVALID_VALUE', 'Give exactly one of value, formula, or css')
  }

  const id = String(args.id ?? '')
  const rawVariable = graph.variables.get(id)
  if (!rawVariable || rawVariable.deleted) {
    return tokenError('NOT_FOUND', `Variable "${id}" not found`)
  }
  const remoteErr = assertLocalVariable(rawVariable as unknown as Record<string, unknown>)
  if (remoteErr) return remoteErr

  const collection = graph.variableCollections.get(rawVariable.collectionId)
  if (!collection || collection.deleted) {
    return tokenError('NOT_FOUND', `Collection "${rawVariable.collectionId}" not found`)
  }

  const modeId = resolveModeId(collection, String(args.mode ?? ''))
  if (isTokenError(modeId)) return modeId

  if (args.formula !== undefined) {
    try {
      const { value, resolved } = parseVariableFormula(graph, id, modeId, String(args.formula))
      graph.willChangeVariable(id)
      rawVariable.valuesByMode[modeId] = structuredClone(value)
      return { id, mode: modeId, value: resolved }
    } catch (err) {
      if (err instanceof VariableFormulaError) {
        return tokenError('INVALID_VALUE', err.message)
      }
      throw err
    }
  }

  if (args.css !== undefined) {
    // Delegate CSS formula/expression handling to core tool with resolved modeId.
    const res = coreSetVariable(figma, { ...args, mode: modeId })
    if (res && typeof res === 'object' && 'error' in res && !('code' in res)) {
      return tokenError('INVALID_VALUE', String((res as { error: unknown }).error))
    }
    return res
  }

  const parsed = parseVariableValue(
    rawVariable.type,
    String(args.value ?? ''),
    graph.documentColorSpace,
  )
  if (isTokenError(parsed)) return parsed

  const apiVar = figma.variables.getVariableById(id)
  if (!apiVar) return tokenError('NOT_FOUND', `Variable "${id}" not found`)
  apiVar.setValueForMode(modeId, parsed.value)
  return { id, mode: modeId, value: parsed.value }
}
