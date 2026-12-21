// Unit tests for the grid track and layout guide rules (spec 41).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  alignmentChoices,
  countFor,
  effectiveAlignment,
  expandedAfterAdd,
  expandedAfterRemove,
  guideCountError,
  gridTrackSummary,
  guideSummary,
  newGuide,
  pluralCount,
  trackAddError,
  trackRemovalError,
} from '../src/editor/layout-grid.ts'

const AUTO = 2147483647
const MAX_LINES = 10000

test('trackRemovalError refuses to remove the last track', () => {
  assert.equal(trackRemovalError(1), 'A grid needs at least one track')
  assert.equal(trackRemovalError(2), null)
  assert.equal(trackRemovalError(0), 'A grid needs at least one track')
})

test('trackAddError refuses a track past the grid track limit', () => {
  assert.equal(trackAddError(0), null)
  assert.equal(trackAddError(999), null)
  assert.match(trackAddError(1000) ?? '', /at most 1000 tracks/)
})

test('Auto count is always allowed and stores the SDK sentinel', () => {
  assert.equal(countFor('auto'), AUTO)
  assert.equal(guideCountError(AUTO), null)
})

test('a number count must be a whole number from 1 up to the line limit', () => {
  assert.equal(countFor(12), 12)
  assert.equal(guideCountError(12), null)
  assert.equal(guideCountError(MAX_LINES), null)
  assert.equal(guideCountError(MAX_LINES + 1), 'Too many lines')
  assert.equal(guideCountError(0), 'Enter a whole number, 1 or more')
  assert.equal(guideCountError(2.5), 'Enter a whole number, 1 or more')
})

test('a new guide is a 10 px grid in the default red at 10%', () => {
  const g = newGuide()
  assert.equal(g.pattern, 'GRID')
  assert.equal(g.sectionSize, 10)
  assert.equal(g.visible, true)
  assert.deepEqual(g.color, { r: 1, g: 0, b: 0, a: 0.1 })
  assert.equal(guideSummary(g), '10 px grid')
})

test('the summary reads "12 columns", "Auto" for an Auto count, and rows for rows', () => {
  assert.equal(guideSummary({ pattern: 'COLUMNS', count: 12, sectionSize: 20 }), '12 columns')
  assert.equal(guideSummary({ pattern: 'COLUMNS', count: AUTO, sectionSize: 20 }), 'Auto')
  assert.equal(guideSummary({ pattern: 'ROWS', count: 3, sectionSize: 20 }), '3 rows')
})

test('a guide with no alignment shows Stretch, and its alignment keeps the labels for its direction', () => {
  assert.equal(effectiveAlignment({ pattern: 'COLUMNS', count: 4 }), 'STRETCH')
  assert.equal(effectiveAlignment({ pattern: 'COLUMNS', count: 4, alignment: 'CENTER' }), 'CENTER')
  assert.deepEqual(
    alignmentChoices('COLUMNS').map((c) => c.label),
    ['Left', 'Center', 'Right', 'Stretch'],
  )
  assert.deepEqual(
    alignmentChoices('ROWS').map((c) => c.label),
    ['Top', 'Center', 'Bottom', 'Stretch'],
  )
})

test('expanded settings rows stay on their guides when one is added or removed', () => {
  // Rows 0 and 2 are open; adding a guide puts a new row first, so the open rows move down.
  assert.deepEqual(expandedAfterAdd([0, 2]), [1, 3])
  // Removing row 1 closes it and moves the rows after it up.
  assert.deepEqual(expandedAfterRemove([0, 1, 3], 1), [0, 2])
})

test('pluralCount writes the noun in the right number', () => {
  assert.equal(pluralCount(1, 'column'), '1 column')
  assert.equal(pluralCount(3, 'column'), '3 columns')
  assert.equal(pluralCount(0, 'column'), '0 columns')
  assert.equal(pluralCount(1, 'row'), '1 row')
  assert.equal(pluralCount(2, 'row'), '2 rows')
})

test('gridTrackSummary pluralises both halves, so "1 rows" never appears', () => {
  // The SDK's default for a frame with no children is 2 columns and 1 row, which read "2 columns, 1 rows".
  assert.equal(gridTrackSummary(2, 1), '2 columns, 1 row')
  assert.equal(gridTrackSummary(1, 1), '1 column, 1 row')
  assert.equal(gridTrackSummary(3, 2), '3 columns, 2 rows')
  assert.equal(gridTrackSummary(0, 0), '0 columns, 0 rows')
})
