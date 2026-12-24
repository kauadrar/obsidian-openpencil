import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  decideSwap,
  iconControlsDisabled,
  iconPreviewUrl,
  iconSearchStatus,
  iconUnavailableNote,
  withIconColor,
} from '../src/editor/icon-section.ts'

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

test('preview: the panel colour is set on the SVG, so currentColor is not black', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="currentColor" d="M0 0"/></svg>'
  const url = iconPreviewUrl(svg, 'rgb(232, 232, 232)')
  const decoded = decodeURIComponent(url.split(',')[1])
  assert.match(decoded, /color="rgb\(232, 232, 232\)"/)
  // The path keeps currentColor: it is the root colour that decides what that resolves to.
  assert.match(decoded, /fill="currentColor"/)
  // Without a colour the SVG is unchanged, for a caller that has none.
  assert.equal(decodeURIComponent(iconPreviewUrl(svg).split(',')[1]), svg)
})

test('preview: an existing root colour is replaced, not duplicated', () => {
  const out = withIconColor('<svg color="rgb(1, 2, 3)"><path/></svg>', 'red')
  assert.equal(out, '<svg color="red"><path/></svg>')
  assert.equal((out.match(/color=/g) ?? []).length, 1)
})

test('preview: an SVG with no root tag is left alone', () => {
  assert.equal(withIconColor('not svg', 'red'), 'not svg')
})

test('search status: an empty query prompts, it never claims nothing matched', () => {
  // The 0.6.2-beta.2 report: an empty field showed `No icons match ""`.
  assert.equal(iconSearchStatus({ failed: false, loading: false, query: '', found: 0 }), 'prompt')
  assert.equal(iconSearchStatus({ failed: false, loading: false, query: '   ', found: 0 }), 'prompt')
  // A real query with no hits is the only state that says nothing matched.
  assert.equal(iconSearchStatus({ failed: false, loading: false, query: 'zzzz', found: 0 }), 'no-match')
  // Hits, and the states that come first.
  assert.equal(iconSearchStatus({ failed: false, loading: false, query: 'heart', found: 64 }), 'results')
  assert.equal(iconSearchStatus({ failed: false, loading: true, query: 'heart', found: 0 }), 'loading')
  assert.equal(iconSearchStatus({ failed: true, loading: false, query: 'heart', found: 0 }), 'failed')
})
