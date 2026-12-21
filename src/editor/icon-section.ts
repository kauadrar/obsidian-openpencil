// Icon section rules (spec 44): the preview URL, the swap confirmation, and when the controls are off. Pure, so the
// unit tests run without the editor.

/** An icon's SVG text as a data URL, so the markup is shown as an image and never inserted into the page. */
export function iconPreviewUrl(svg: string | null | undefined): string | null {
  return svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : null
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
