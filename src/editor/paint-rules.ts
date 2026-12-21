// Paint rules (spec 42): the per-fill blend mode and the cap on Selection colors rows. Pure, so the unit tests
// run without the editor.
import type { BlendMode, Fill } from '@open-pencil/scene-graph'

/** The blend a fill draws with; a fill with no blend mode is Normal. */
export function fillBlendMode(fill: Pick<Fill, 'blendMode'>): BlendMode {
  return fill.blendMode ?? 'NORMAL'
}

/** The fill with its blend mode set; the rest of the fill is unchanged. */
export function withFillBlend<F extends Fill>(fill: F, blendMode: BlendMode): F {
  return { ...fill, blendMode }
}

/** How many Selection colors rows show before "Show all". */
export const SELECTION_COLOR_LIMIT = 40

/** The rows to show, and how many are hidden behind "Show all". */
export function selectionColorRows<T>(colors: readonly T[], showAll: boolean): { rows: T[]; hidden: number } {
  if (showAll || colors.length <= SELECTION_COLOR_LIMIT) return { rows: [...colors], hidden: 0 }
  return { rows: colors.slice(0, SELECTION_COLOR_LIMIT), hidden: colors.length - SELECTION_COLOR_LIMIT }
}
