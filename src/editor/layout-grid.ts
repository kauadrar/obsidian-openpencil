// Grid tracks and layout guides (spec 41): the rules the Design panel applies before it writes to the document.
// Pure functions, so the unit tests can run them without Obsidian or the editor.
import {
  AUTO_LAYOUT_GRID_COUNT,
  DEFAULT_LAYOUT_GRID_COLOR,
  MAX_GRID_TRACKS,
  MAX_LAYOUT_GUIDE_LINES,
  hasLayoutGridAlignment,
  isAutoGridCount,
  layoutGridAlignment,
  layoutGridCount,
  layoutGridPattern,
} from '@open-pencil/scene-graph/layout'
import type { LayoutGrid } from '@open-pencil/scene-graph'

export type GridTrackProp = 'gridTemplateColumns' | 'gridTemplateRows'
export type GuidePattern = 'GRID' | 'COLUMNS' | 'ROWS'
export type GuideAlignment = 'MIN' | 'CENTER' | 'MAX' | 'STRETCH'

export const TRACK_REMOVAL_ERROR = 'A grid needs at least one track'
export const TRACK_LIMIT_ERROR = `A grid can have at most ${MAX_GRID_TRACKS} tracks`
export const TOO_MANY_LINES_ERROR = 'Too many lines'

/** Why a track cannot be removed, or null when it can. A grid keeps at least one track in each direction it has. */
export function trackRemovalError(trackCount: number): string | null {
  return trackCount > 1 ? null : TRACK_REMOVAL_ERROR
}

/** Why a track cannot be added, or null when there is room for one more. */
export function trackAddError(trackCount: number): string | null {
  return trackCount < MAX_GRID_TRACKS ? null : TRACK_LIMIT_ERROR
}

/**
 * Why a guide's count cannot be set, or null when it can. Auto is always allowed; a number must be a whole
 * number of 1 or more, and at most `MAX_LAYOUT_GUIDE_LINES` lines.
 */
export function guideCountError(count: number): string | null {
  if (isAutoGridCount(count)) return null
  if (!Number.isInteger(count) || count < 1) return 'Enter a whole number, 1 or more'
  if (count > MAX_LAYOUT_GUIDE_LINES) return TOO_MANY_LINES_ERROR
  return null
}

/** The count to store for the Auto choice or a typed number. */
export function countFor(choice: 'auto' | number): number {
  return choice === 'auto' ? AUTO_LAYOUT_GRID_COUNT : choice
}

/** A new guide: a 10 px grid in Figma's new-guide red at 10%. */
export function newGuide(): LayoutGrid {
  return {
    pattern: 'GRID',
    visible: true,
    color: { ...DEFAULT_LAYOUT_GRID_COLOR },
    sectionSize: 10,
    offset: 0,
    gutterSize: 0,
    alignment: 'MIN',
    count: AUTO_LAYOUT_GRID_COUNT,
  }
}

/** The summary line of a guide row: "12 columns", "Auto", or "10 px grid". */
export function guideSummary(grid: LayoutGrid): string {
  const pattern = layoutGridPattern(grid)
  if (pattern === 'GRID') return `${grid.sectionSize ?? 10} px grid`
  const count = layoutGridCount(grid)
  if (isAutoGridCount(count)) return 'Auto'
  return pattern === 'COLUMNS' ? `${count} columns` : `${count} rows`
}

/** The alignment a guide draws with. A guide the file gave no alignment to falls back to Stretch in the UI only. */
export function effectiveAlignment(grid: LayoutGrid): GuideAlignment {
  return hasLayoutGridAlignment(grid) ? layoutGridAlignment(grid) : 'STRETCH'
}

/** The Type choices for a pattern: Left/Right for columns, Top/Bottom for rows. */
export function alignmentChoices(pattern: GuidePattern): { value: GuideAlignment; label: string }[] {
  const columns = pattern !== 'ROWS'
  return [
    { value: 'MIN', label: columns ? 'Left' : 'Top' },
    { value: 'CENTER', label: 'Center' },
    { value: 'MAX', label: columns ? 'Right' : 'Bottom' },
    { value: 'STRETCH', label: 'Stretch' },
  ]
}

/** Keeps the expanded settings rows on the same guides after a guide is added (it goes first). */
export function expandedAfterAdd(expanded: readonly number[]): number[] {
  return expanded.map((i) => i + 1)
}

/** Keeps the expanded settings rows on the same guides after one is removed. */
export function expandedAfterRemove(expanded: readonly number[], removed: number): number[] {
  return expanded.filter((i) => i !== removed).map((i) => (i > removed ? i - 1 : i))
}

/** A count with its noun in the right number: "1 column", "3 columns", "1 row", "2 rows". */
export function pluralCount(count: number, singular: 'column' | 'row'): string {
  return `${count} ${singular}${count === 1 ? '' : 's'}`
}

/** The grid track summary under the track lists: "3 columns, 2 rows". */
export function gridTrackSummary(columns: number, rows: number): string {
  return `${pluralCount(columns, 'column')}, ${pluralCount(rows, 'row')}`
}
