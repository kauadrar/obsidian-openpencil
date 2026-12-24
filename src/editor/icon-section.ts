// Icon section rules (spec 44): the preview URL, the swap confirmation, and when the controls are off. Pure, so the
// unit tests run without the editor.

/**
 * An icon's SVG text as a data URL, so the markup is shown as an image and never inserted into the page.
 *
 * An SVG loaded as an image cannot inherit the page's colour: `currentColor` resolves against the SVG's own
 * `color`, which defaults to black, so every preview drew black on the dark panel. Setting `color` on the root
 * makes Iconify's `currentColor` fills and strokes follow the panel's text colour.
 */
export function iconPreviewUrl(svg: string | null | undefined, color?: string): string | null {
  if (!svg) return null
  const painted = color ? withIconColor(svg, color) : svg
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(painted)}`
}

/** The SVG with its root `color` set, replacing one already there. */
export function withIconColor(svg: string, color: string): string {
  const root = svg.match(/<svg\b[^>]*>/i)?.[0]
  if (!root) return svg
  const painted = /\scolor="/i.test(root)
    ? root.replace(/\scolor="[^"]*"/i, ` color="${color}"`)
    : root.replace(/>$/, ` color="${color}">`)
  return svg.replace(root, painted)
}

/**
 * Whether a swap goes ahead. A modified icon asks first ("Replace your edits?"); Cancel changes nothing. `confirm`
 * is only called when the icon has edits.
 */
export function decideSwap(modified: boolean, confirm: () => boolean): boolean {
  return modified ? confirm() : true
}

/** The controls are off when the host or system does not provide the icon data, or the layer is locked. */
export function iconControlsDisabled(unavailable: 'host' | 'system' | null, locked: boolean): boolean {
  return unavailable !== null || locked
}

/** The note shown when the icon data cannot be read here; it is not an error. */
export function iconUnavailableNote(unavailable: 'host' | 'system' | null): string | null {
  return unavailable ? 'Icon data is not available here' : null
}

/** What the swap search shows under its field. */
export type IconSearchStatus = 'failed' | 'loading' | 'no-match' | 'prompt' | 'results'

/**
 * The state of the swap search: its failure, its loading, a query with no hits, a prompt while the field is empty,
 * or the results. An empty field searches for nothing, so it prompts rather than claiming that nothing matched "".
 */
export function iconSearchStatus(state: {
  failed: boolean
  loading: boolean
  query: string
  found: number
}): IconSearchStatus {
  if (state.failed) return 'failed'
  if (state.loading) return 'loading'
  if (state.query.trim().length === 0) return 'prompt'
  return state.found === 0 ? 'no-match' : 'results'
}
