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

/**
 * An HTML attribute a stylesheet can select on unescaped. The same expression the SDK uses as
 * `MODE_ATTRIBUTE_PATTERN`, repeated here so this file stays import-free and testable.
 */
const MODE_ATTRIBUTE = /^[A-Za-z_][\w-]*$/

/** Why a collection's switch attribute cannot be used, or null when it can. Empty clears it. */
export function modeAttributeError(name: string): string | null {
  const trimmed = name.trim()
  if (!trimmed) return null
  return MODE_ATTRIBUTE.test(trimmed) ? null : 'Use letters, digits, hyphens and underscores, starting with a letter'
}

/** How a mode applies in CSS: always on, or behind a selector or at-rule it is written with. */
export type ModeConditionKind = 'manual' | 'custom'

/** A mode with no condition of its own is switched manually; one with a condition applies automatically. */
export function modeConditionKind(condition: string | undefined): ModeConditionKind {
  return condition && condition.trim() ? 'custom' : 'manual'
}

/** The empty-state line of the variable table, which covers both an empty collection and a search with no hits. */
export const NO_VARIABLES_TEXT = 'No variables in this collection'
