// Pure rules for the Design panel extras (spec 45): the shape counts, the star ratio, the optical size
// choice, the truncation line count, the list choices and the OpenType features. No imports, so the node
// test runner can load this.

/** The fewest and most points a polygon or star may have (spec 45, SEL-9). */
export const POINT_COUNT_MIN = 3
export const POINT_COUNT_MAX = 60

/** Parses a point count typed into a field. Only a whole number in range is written. */
export function parsePointCount(text: string): { value: number } | { error: string } {
  const trimmed = text.trim()
  const value = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN
  if (Number.isInteger(value) && value >= POINT_COUNT_MIN && value <= POINT_COUNT_MAX) return { value }
  return { error: `Enter a whole number from ${POINT_COUNT_MIN} to ${POINT_COUNT_MAX}` }
}

/**
 * The star's ratio as a percentage, mapped to `starInnerRadius`: the inner points sit at this fraction of
 * the outer radius, so 100% is no inner cut (a polygon) and 0% a bare spike. The renderer draws it so.
 */
export function starRatioToInnerRadius(percent: number): number {
  return Math.min(1, Math.max(0, percent / 100))
}

/** The ratio shown for a star's `starInnerRadius`, as a whole percentage. */
export function innerRadiusToStarRatio(innerRadius: number): number {
  return Math.round(Math.min(1, Math.max(0, innerRadius)) * 100)
}

/** Parses a star ratio typed as a percentage. Only 0 to 100 is written. */
export function parseStarRatio(text: string): { value: number } | { error: string } {
  const n = parseFloat(text.trim().replace(',', '.'))
  if (Number.isFinite(n) && n >= 0 && n <= 100) return { value: n }
  return { error: 'Enter a percentage from 0 to 100' }
}

/** The two optical size choices of a variable font. */
export type OpticalSizeChoice = 'AUTO' | 'FIXED'

/**
 * Maps the Auto / Fixed choice to the text field it writes: Auto lets the optical size follow the font size
 * (`opticalSizeAuto` true), Fixed holds it at the size drawn now (false).
 */
export function opticalSizeAutoFor(choice: OpticalSizeChoice): boolean {
  return choice === 'AUTO'
}

/** The choice a selection shows: `null` when its layers differ (Mixed). */
export function opticalSizeChoiceOf(auto: boolean | symbol): OpticalSizeChoice | null {
  if (typeof auto !== 'boolean') return null
  return auto ? 'AUTO' : 'FIXED'
}

/** Parses the Maximum lines typed for an ending ellipsis. Zero is refused; the text is not written. */
export function parseMaxLines(text: string): { value: number } | { error: string } {
  const trimmed = text.trim()
  const n = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN
  if (Number.isInteger(n) && n >= 1) return { value: n }
  return { error: 'Enter 1 or more' }
}

/** The OpenType features the panel offers, by their tag (spec 45, P3). Each maps to one `fontFeatures` entry. */
export const OPENTYPE_FEATURES = [
  { tag: 'liga', label: 'Standard ligatures' },
  { tag: 'calt', label: 'Contextual alternates' },
  { tag: 'kern', label: 'Kerning' },
] as const

/** The directions a text can take; Auto follows the text's own script. */
export const TEXT_DIRECTIONS = [
  { value: 'AUTO', label: 'Auto' },
  { value: 'LTR', label: 'Left to right' },
  { value: 'RTL', label: 'Right to left' },
] as const

/** Corner smoothing: a 0–100 percentage stored as 0–1. */
export function cornerSmoothingToStored(percent: number): number {
  return Math.min(1, Math.max(0, percent / 100))
}

/**
 * Whether the corner smoothing detail row shows: when it is open, or when smoothing is set above 0,
 * so a layer at the default 0 shows no extra row.
 */
export function showSmoothingRow(open: boolean, percent: number | symbol): boolean {
  return open || (typeof percent === 'number' && percent > 0)
}
