// Component authoring rules (spec 40): the checks the Design panel makes before it asks the SDK to change a
// component. Pure functions with type-only imports, so the unit tests run without the editor.
import type { InteractionState } from '@open-pencil/scene-graph/behaviours'

export const NAME_EMPTY_ERROR = 'Name cannot be empty'
export const NAME_TAKEN_ERROR = 'Name already used'
export const SLOT_LIMITS_ERROR = 'Minimum cannot be more than maximum'
export const COUNT_ERROR = 'Enter a whole number, 0 or more'

/** Why a name cannot be used, or null. `own` is the item's current name, which it may keep. */
export function nameError(name: string, taken: readonly string[], own?: string): string | null {
  const next = name.trim()
  if (next === '') return NAME_EMPTY_ERROR
  if (next !== own && taken.includes(next)) return NAME_TAKEN_ERROR
  return null
}

/** Why a slot's minimum and maximum layers cannot be set, or null. An undefined limit means none. */
export function slotLimitsError(min: number | undefined, max: number | undefined): string | null {
  for (const v of [min, max]) {
    if (v !== undefined && (!Number.isInteger(v) || v < 0)) return COUNT_ERROR
  }
  if (min !== undefined && max !== undefined && min > max) return SLOT_LIMITS_ERROR
  return null
}

/**
 * Why the SDK refused a variant change, or null when it was applied. The SDK gives a kind, not a reason text, so a
 * refused conflict names how many other variants it clashes with and anything else gets the generic line.
 */
export function mutationRefusal(result: { kind: string; componentIds?: readonly string[] }): string | null {
  switch (result.kind) {
    case 'changed':
    case 'unchanged':
      return null
    case 'conflict': {
      const n = result.componentIds?.length ?? 0
      return `Conflicts with ${n} other variant${n === 1 ? '' : 's'}`
    }
    default:
      return 'The editor did not apply this change'
  }
}

/** The name a person sees for each interaction state. */
export const STATE_LABELS: Record<InteractionState, string> = {
  rest: 'Default',
  hover: 'Hover',
  pressed: 'Pressed',
  focus: 'Focus',
  disabled: 'Disabled',
  invalid: 'Invalid',
}

/** The behaviour kinds the "+" list offers, with the names people see. OpenPencil lists the same eight. */
export const BEHAVIOUR_CHOICES = [
  { kind: 'button', label: 'Button' },
  { kind: 'textField', label: 'Text field' },
  { kind: 'textarea', label: 'Textarea' },
  { kind: 'numberField', label: 'Number field' },
  { kind: 'toggle', label: 'Toggle' },
  { kind: 'switch', label: 'Switch' },
  { kind: 'checkbox', label: 'Checkbox' },
  { kind: 'radio', label: 'Radio' },
] as const

/** The behaviour list filtered by a search: a choice matches when one of its words starts with the query. */
export function filterBehaviours(search: string): readonly (typeof BEHAVIOUR_CHOICES)[number][] {
  const q = search.trim().toLowerCase()
  if (q === '') return BEHAVIOUR_CHOICES
  return BEHAVIOUR_CHOICES.filter((c) => c.label.toLowerCase().split(' ').some((w) => w.startsWith(q)))
}

/**
 * A variant property's values, as the panel lists them. The SDK's `collectVariantOptions` only returns values a
 * variant on the canvas already uses, so a value added with `addVariantValue` (which writes the definition's
 * `variantOptions`) disappeared from the panel until a variant used it. Merging the declared values in keeps a new
 * value visible, in declaration order, with any used-but-undeclared value appended.
 */
export function variantValues(declared: readonly string[] | undefined, used: readonly string[]): string[] {
  const out: string[] = []
  for (const value of [...(declared ?? []), ...used]) {
    if (value !== '' && !out.includes(value)) out.push(value)
  }
  return out
}

export interface StateRow {
  state: InteractionState
  label: string
  /** The variant value the state maps to, or null when it is unmapped. */
  value: string | null
  unmapped: boolean
}

/**
 * The states table: one row per state the control shows. A state is "Unmapped" when no value is set for it, or
 * when its value is no longer one of the bound property's values (the property lost or renamed it).
 * `propertyValues` is null when no property is bound; then every mapped value is kept as it is.
 */
export function statesRows(
  available: readonly InteractionState[],
  values: Partial<Record<InteractionState, string>>,
  propertyValues: readonly string[] | null,
): StateRow[] {
  return available.map((state) => {
    const value = values[state] ?? null
    const unmapped = value === null || value === '' || (propertyValues !== null && !propertyValues.includes(value))
    return { state, label: STATE_LABELS[state], value: unmapped ? null : value, unmapped }
  })
}
