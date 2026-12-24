// Unit tests for where a popover sits inside the Design panel (0.6.2-beta.3, N1). The panel is absolutely
// positioned inside a relative wrapper, so these are the only things keeping it inside the pane in a narrow window.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { placePopover, STATUS_BAR } from '../src/editor/popover-placement.ts'

const box = (left, top, right, bottom) => ({ left, top, right, bottom, width: right - left, height: bottom - top })

test('a popover that fits opens below the button, unshifted', () => {
  const placement = placePopover(
    { panel: box(1000, 0, 1248, 1000), anchor: box(1100, 100, 1240, 120), viewportHeight: 1040 },
    244,
    260,
  )
  assert.equal(placement.above, false)
  // Right-aligned to the button, its left edge is 996 while the panel starts at 1000: it shifts 4px right, which is
  // the whole point. It never moves further than it must.
  assert.equal(placement.offsetX, 4)
  assert.ok(placement.maxHeight >= 260)
})

test('a 230px panel right-aligned to its button is shifted right at the panel edge', () => {
  // QA's 1024x700 case: the panel starts at 776 and the button ends at 1024, so the popover would start at 780
  // before the shift... or at 766 without one, which is what clipped it.
  const placement = placePopover(
    { panel: box(776, 0, 1024, 700), anchor: box(890, 300, 1016, 320), viewportHeight: 700 },
    244,
    260,
  )
  assert.equal(placement.offsetX, 4, 'a 4px shift onto the panel edge')
  // A button near the left edge: the popover would cross it.
  const tight = placePopover(
    { panel: box(776, 0, 1024, 700), anchor: box(780, 300, 800, 320), viewportHeight: 700 },
    244,
    260,
  )
  assert.ok(tight.offsetX > 0, `shifted right by ${tight.offsetX}`)
})

test('the list is capped so the last row clears the status bar', () => {
  const placement = placePopover(
    { panel: box(776, 0, 1024, 700), anchor: box(890, 600, 1016, 620), viewportHeight: 700 },
    244,
    900,
  )
  // Below the button there is 700 - 56 - 620 = 24px, so the panel cannot fit; above there is 600px, which wins.
  assert.equal(placement.above, true)
  assert.ok(placement.maxHeight <= 600)
  assert.ok(placement.maxHeight > 0)
})

test('the cap accounts for the status bar, never the whole pane', () => {
  const placement = placePopover(
    { panel: box(1000, 0, 1248, 1000), anchor: box(1100, 900, 1240, 920), viewportHeight: 1040 },
    244,
    400,
  )
  // Below the button the usable floor is 1000 - STATUS_BAR = 944, so only 24px remain there and the panel flips
  // above, where 900px are free.
  assert.equal(STATUS_BAR, 56)
  assert.ok(placement.above, 'flipped above rather than squeezed below')
  assert.ok(placement.maxHeight >= 400, `maxHeight ${placement.maxHeight}`)
})

test('a tiny window still yields a usable panel rather than nothing', () => {
  const placement = placePopover(
    { panel: box(400, 0, 500, 240), anchor: box(420, 200, 480, 220), viewportHeight: 240 },
    244,
    400,
  )
  assert.ok(placement.maxHeight >= 120, `maxHeight ${placement.maxHeight}`)
})
