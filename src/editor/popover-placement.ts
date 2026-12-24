// Where a popover anchored to a button in the Design panel should sit, so it never leaves the panel or the window
// (0.6.2-beta.3). A popover is absolutely positioned inside a relative wrapper, so its default is "below the button,
// right-aligned"; in a narrow window that pushes it past the panel's left edge, and near the bottom of a scrolling
// panel it runs under the status bar. Pure geometry, so the node test runner can check it without a browser.

/** A rectangle in viewport coordinates, as `getBoundingClientRect` gives it. */
export interface Box {
  top: number
  left: number
  right: number
  bottom: number
  width: number
  height: number
}

/** The width of a scrollbar the panel may be showing, in pixels. */
const SCROLLBAR = 12

/** How much room the status bar takes over the bottom of the pane, as `.op-design` reserves. */
export const STATUS_BAR = 56

/** The space a popover may use inside its anchor: the panel, less the status bar at its foot. */
export interface PopoverBounds {
  /** The panel's own box, which the popover must stay inside. */
  panel: Box
  /** The button's box, which the popover hangs from. */
  anchor: Box
  /** The window's height, for a panel that is taller than the window. */
  viewportHeight: number
}

/** A placement for the popover: `above` flips it, `offsetX`/`offsetY` move it, and `maxHeight` caps its list. */
export interface PopoverPlacement {
  above: boolean
  offsetX: number
  offsetY: number
  maxHeight: number
}

/**
 * Places a popover of `width` x `height` inside the panel. It opens below the button and flips above when it would
 * not fit under it; it is shifted left (a negative offset) when it would cross the panel's left edge, which a
 * 230px panel in a narrow window does; and its list is capped so the last row clears the status bar.
 */
export function placePopover(
  bounds: PopoverBounds,
  width: number,
  height: number,
): PopoverPlacement {
  const { panel, anchor, viewportHeight } = bounds
  const floor = Math.min(panel.bottom, viewportHeight) - STATUS_BAR
  const roomBelow = floor - anchor.bottom
  const roomAbove = anchor.top - Math.max(panel.top, 0)
  // Flip only when above genuinely fits more: a small window has no room either way, and below stays natural.
  const above = height > roomBelow && roomAbove > roomBelow
  const room = Math.max(0, above ? roomAbove : roomBelow)
  // The popover is right-aligned to the button, so its left edge sits at anchor.right - width. Shift it right when
  // that crosses the panel's left edge (the narrow-window case), and left when its right edge would run under the
  // panel's scrollbar. It never moves more than it has to.
  const naturalLeft = anchor.right - width
  const rightLimit = panel.right - SCROLLBAR
  let offsetX = 0
  if (naturalLeft < panel.left) offsetX = panel.left - naturalLeft
  else if (naturalLeft + width > rightLimit) offsetX = rightLimit - (naturalLeft + width)
  return { above, offsetX, offsetY: 0, maxHeight: Math.max(120, room) }
}
