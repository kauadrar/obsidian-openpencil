import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SELECTION_COLOR_LIMIT, fillBlendMode, selectionColorRows, withFillBlend } from '../src/editor/paint-rules.ts'

test('fill blend: a fill with no blend mode reads as Normal', () => {
  assert.equal(fillBlendMode({}), 'NORMAL')
  assert.equal(fillBlendMode({ blendMode: 'MULTIPLY' }), 'MULTIPLY')
})

test('fill blend: setting a mode changes only that fill, and keeps the rest', () => {
  const fill = { type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 0.5, visible: true }
  const next = withFillBlend(fill, 'MULTIPLY')
  assert.equal(next.blendMode, 'MULTIPLY')
  assert.equal(next.opacity, 0.5)
  assert.equal(fill.blendMode, undefined)
})

test('selection colors: 40 or fewer rows are all shown and none hidden', () => {
  const colors = Array.from({ length: 40 }, (_, i) => i)
  assert.deepEqual(selectionColorRows(colors, false), { rows: colors, hidden: 0 })
})

test('selection colors: more than 40 show the first 40 with the rest counted', () => {
  const colors = Array.from({ length: 43 }, (_, i) => i)
  const shown = selectionColorRows(colors, false)
  assert.equal(shown.rows.length, SELECTION_COLOR_LIMIT)
  assert.equal(shown.hidden, 3)
  assert.equal(shown.rows[39], 39)
})

test('selection colors: Show all lists every row', () => {
  const colors = Array.from({ length: 43 }, (_, i) => i)
  assert.deepEqual(selectionColorRows(colors, true), { rows: colors, hidden: 0 })
})
