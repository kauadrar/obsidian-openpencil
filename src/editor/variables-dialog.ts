// Pure helpers for the Variables dialog (spec 39). No imports, so the node test runner can load this file directly.

/** The type filter in the variable table: every type, or one. */
export type VariableTypeFilter = 'ALL' | 'COLOR' | 'FLOAT' | 'STRING' | 'BOOLEAN'

export interface NamedVariable {
  name: string
  type: string
}

/** Variables whose name contains the search (case-insensitive) and whose type matches the filter. */
export function filterVariables<V extends NamedVariable>(
  variables: readonly V[],
  search: string,
  type: VariableTypeFilter,
): V[] {
  const query = search.trim().toLowerCase()
  return variables.filter(
    (v) => (type === 'ALL' || v.type === type) && (!query || v.name.toLowerCase().includes(query)),
  )
}

/** Why a variable name cannot be used in its collection, or null when it can. `ownName` is the variable being renamed. */
export function variableNameError(name: string, takenNames: readonly string[], ownName?: string): string | null {
  const trimmed = name.trim()
  if (!trimmed) return 'Name cannot be empty'
  if (trimmed !== ownName && takenNames.includes(trimmed)) return 'Name already used'
  return null
}

/** Why a collection's mode cannot be removed, or null when it can. */
export function modeRemovalError(modeCount: number): string | null {
  return modeCount <= 1 ? 'A collection needs at least one mode' : null
}

/** Whether a read token file held any tokens; a file that held none is not a design token file. */
export function holdsTokens(bundle: { collections: readonly unknown[]; composites: readonly unknown[] }): boolean {
  return bundle.collections.length > 0 || bundle.composites.length > 0
}
