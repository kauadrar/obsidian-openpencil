import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_NEW_EXPORT_SCALE, EXPORT_SCALE_MAX, exportScaleLabel, nextExportScale, parseExportScale } from '../src/editor/export-scale.ts'

test('a typed scale parses with or without the x, and with a decimal comma', () => {
  assert.equal(parseExportScale('1.5x'), 1.5)
  assert.equal(parseExportScale('2'), 2)
  assert.equal(parseExportScale(' 3 X '), 3)
  assert.equal(parseExportScale('1,5'), 1.5)
  assert.equal(parseExportScale('.75'), 0.75)
})

test('out-of-range scales clamp to 0.01–1024', () => {
  assert.equal(parseExportScale('0'), 0.01)
  assert.equal(parseExportScale('0.0'), 0.01)
  assert.equal(parseExportScale('0.001'), 0.01)
  assert.equal(parseExportScale('5000x'), 1024)
})

test('text that is not a scale reverts (null)', () => {
  assert.equal(parseExportScale(''), null)
  assert.equal(parseExportScale('abc'), null)
  assert.equal(parseExportScale('0'), 0.01)
  assert.equal(parseExportScale('-2'), null)
  assert.equal(parseExportScale('1.5px'), null)
})

test('labels read as 1.5x', () => {
  assert.equal(exportScaleLabel(1.5), '1.5x')
})

test('a new export row starts at 2x PNG, as OpenPencil does', () => {
  // The first row of a layer with no settings: the SDK doubled from 1 and gave 4x on the second row only.
  assert.equal(nextExportScale(undefined), 2)
  assert.equal(nextExportScale(1), 2)
  assert.equal(DEFAULT_NEW_EXPORT_SCALE, 2)
})

test('a new row past 2x doubles the last scale, as the SDK does', () => {
  assert.equal(nextExportScale(2), 4)
  assert.equal(nextExportScale(4), 8)
  assert.equal(nextExportScale(0.5), 1)
  // Never past the export range.
  assert.equal(nextExportScale(EXPORT_SCALE_MAX), EXPORT_SCALE_MAX)
  assert.equal(nextExportScale(EXPORT_SCALE_MAX / 2), EXPORT_SCALE_MAX)
})
