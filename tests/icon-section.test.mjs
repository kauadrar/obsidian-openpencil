import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideSwap, iconControlsDisabled, iconPreviewUrl, iconUnavailableNote } from '../src/editor/icon-section.ts'

test('swap: an unmodified icon swaps without asking', () => {
  let asked = false
  assert.equal(decideSwap(false, () => ((asked = true), false)), true)
  assert.equal(asked, false)
})

test('swap: a modified icon asks, and Cancel changes nothing', () => {
  assert.equal(decideSwap(true, () => false), false)
})

test('swap: a modified icon swaps when the person chooses Replace', () => {
  let asked = 0
  assert.equal(decideSwap(true, () => ((asked += 1), true)), true)
  assert.equal(asked, 1)
})

test('preview: SVG text becomes an image data URL, and nothing stays nothing', () => {
  const url = iconPreviewUrl('<svg><path d="M0 0"/></svg>')
  assert.ok(url.startsWith('data:image/svg+xml;charset=utf-8,'))
  assert.ok(!url.includes('<svg'))
  assert.equal(iconPreviewUrl(null), null)
  assert.equal(iconPreviewUrl(''), null)
})

test('controls: off when the icon data is not available here, or the layer is locked', () => {
  assert.equal(iconControlsDisabled(null, false), false)
  assert.equal(iconControlsDisabled('host', false), true)
  assert.equal(iconControlsDisabled('system', false), true)
  assert.equal(iconControlsDisabled(null, true), true)
})

test('unavailable: the note says the data is not available here, and only then', () => {
  assert.equal(iconUnavailableNote('host'), 'Icon data is not available here')
  assert.equal(iconUnavailableNote('system'), 'Icon data is not available here')
  assert.equal(iconUnavailableNote(null), null)
})
