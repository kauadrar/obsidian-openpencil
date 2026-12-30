// Spec 66 R5: get_variable and list_variables wrappers exposing scopes and metadata.
// No Vue imports so unit tests run directly in Node.
import { timingToCSS } from '@open-pencil/dom-css/export'
import type { SceneGraph, Variable } from '@open-pencil/scene-graph'
import { colorToHex } from '@open-pencil/scene-graph/color'
import { easingText, formatVariableFormula, isEasing } from '@open-pencil/scene-graph/variables'
import { tokenError } from './errors.ts'

export interface VariableMetadata {
  description: string
  code_syntax: Record<string, string> | null
}

export interface FormattedVariable {
  id: string
  name: string
  collection_id: string
  resolved_type: string
  scopes: string[]
  metadata: VariableMetadata
}

export interface ListedVariableItem extends FormattedVariable {
  value: string
}

function variableValueText(variable: Variable, graph: SceneGraph): string {
  const modeId = graph.variableCollections.get(variable.collectionId)?.defaultModeId ?? ''
  const raw = variable.valuesByMode[modeId]

  if (raw === undefined || raw === null) return String(raw)
  if (typeof raw === 'object' && 'aliasId' in raw) {
    const alias = graph.variables.get(raw.aliasId)
    return alias ? `→ ${alias.name}` : `→ ${raw.aliasId}`
  }
  if (typeof raw === 'object' && 'r' in raw) return colorToHex(raw).toLowerCase()
  if (isEasing(raw)) return easingText(raw)
  if (variable.type === 'TIMING' && typeof raw === 'number') return timingToCSS(raw)
  if (typeof raw === 'object' && 'expression' in raw) {
    const resolved = graph.resolveVariable(variable.id, modeId)
    let result = '—'
    if (resolved && typeof resolved === 'object' && 'r' in resolved) {
      result = colorToHex(resolved).toLowerCase()
    } else if (isEasing(resolved)) {
      result = easingText(resolved)
    } else if (resolved !== undefined) {
      result = String(resolved)
    }
    return raw.expression === 'FORMULA'
      ? `${formatVariableFormula(graph, raw)} = ${result}`
      : result
  }
  return String(raw)
}

export function formatVariableRecord(variable: Variable): FormattedVariable {
  return {
    id: variable.id,
    name: variable.name,
    collection_id: variable.collectionId,
    resolved_type: variable.type,
    scopes: Array.isArray(variable.scopes) ? [...variable.scopes] : [],
    metadata: {
      description: typeof variable.description === 'string' ? variable.description : '',
      code_syntax:
        variable.codeSyntax && typeof variable.codeSyntax === 'object'
          ? { ...(variable.codeSyntax as Record<string, string>) }
          : null,
    },
  }
}

export function execGetVariable(graph: SceneGraph, args: Record<string, unknown>) {
  const id = typeof args.id === 'string' ? args.id : ''
  const variable = graph.variables.get(id)
  if (!variable) {
    return tokenError('NOT_FOUND', `Variable "${id}" not found`)
  }
  return formatVariableRecord(variable)
}

export function execListVariables(graph: SceneGraph, args: Record<string, unknown>) {
  const query = typeof args.query === 'string' ? args.query.toLowerCase() : undefined
  const collectionQuery = typeof args.collection === 'string' ? args.collection.toLowerCase() : undefined
  const typeFilter = typeof args.type === 'string' ? args.type : undefined

  const collections = graph
    .getLiveCollections()
    .filter((collection) => !collectionQuery || collection.name.toLowerCase().includes(collectionQuery))
  const collectionIds = new Set(collections.map((collection) => collection.id))

  const variables: ListedVariableItem[] = graph
    .getLiveVariables()
    .filter((variable) => !collectionQuery || collectionIds.has(variable.collectionId))
    .filter((variable) => typeFilter === undefined || variable.type === typeFilter)
    .filter((variable) => !query || variable.name.toLowerCase().includes(query))
    .map((variable) => ({
      ...formatVariableRecord(variable),
      value: variableValueText(variable, graph),
    }))

  const usedIds = new Set(variables.map((variable) => variable.collection_id))
  return {
    count: variables.length,
    collections: collections
      .filter((collection) => usedIds.has(collection.id))
      .map((collection) => ({
        id: collection.id,
        name: collection.name,
        modes: collection.modes.map((mode) => mode.name),
      })),
    variables,
  }
}
