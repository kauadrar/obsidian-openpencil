import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  cornerSmoothingToStored,
  innerRadiusToStarRatio,
  OPENTYPE_FEATURES,
  opticalSizeAutoFor,
  opticalSizeChoiceOf,
  parseMaxLines,
  parsePointCount,
  parseStarRatio,
  POINT_COUNT_MAX,
  POINT_COUNT_MIN,
  showSmoothingRow,
  starRatioToInnerRadius,
} from '../src/editor/design-extras.ts'

test('count: a whole number from 3 to 60 is written', () => {
  assert.equal(POINT_COUNT_MIN, 3)
  assert.equal(POINT_COUNT_MAX, 60)
  assert.deepEqual(parsePointCount('3'), { value: 3 })
  assert.deepEqual(parsePointCount(' 6 '), { value: 6 })
  assert.deepEqual(parsePointCount('60'), { value: 60 })
})

test('count: outside 3–60, fractions and text show the range and write nothing', () => {
  for (const text of ['2', '0', '61', '6.5', '-4', '', 'six']) {
    const result = parsePointCount(text)
    assert.equal('value' in result, false, `"${text}" must not parse`)
    assert.equal(result.error, 'Enter a whole number from 3 to 60')
  }
})

test('ratio: 100% maps to no inner cut, 40% to 0.4, and back again', () => {
  assert.equal(starRatioToInnerRadius(100), 1)
  assert.equal(starRatioToInnerRadius(40), 0.4)
  assert.equal(starRatioToInnerRadius(0), 0)
  assert.equal(innerRadiusToStarRatio(0.4), 40)
  assert.equal(innerRadiusToStarRatio(1), 100)
})

test('ratio: values outside 0–100 are clamped when mapped, and refused when typed', () => {
  assert.equal(starRatioToInnerRadius(150), 1)
  assert.equal(starRatioToInnerRadius(-5), 0)
  assert.deepEqual(parseStarRatio('40'), { value: 40 })
  assert.deepEqual(parseStarRatio('40,5'), { value: 40.5 })
  assert.equal(parseStarRatio('101').error, 'Enter a percentage from 0 to 100')
})

test('optical size: Auto writes opticalSizeAuto true, Fixed writes false', () => {
  assert.equal(opticalSizeAutoFor('AUTO'), true)
  assert.equal(opticalSizeAutoFor('FIXED'), false)
})

test('optical size: a selection shows Auto or Fixed, and Mixed when the layers differ', () => {
  assert.equal(opticalSizeChoiceOf(true), 'AUTO')
  assert.equal(opticalSizeChoiceOf(false), 'FIXED')
  assert.equal(opticalSizeChoiceOf(Symbol('mixed')), null)
})

test('truncation: Maximum lines of 1 or more is written; 0 is refused', () => {
  assert.deepEqual(parseMaxLines('1'), { value: 1 })
  assert.deepEqual(parseMaxLines('12'), { value: 12 })
  assert.deepEqual(parseMaxLines('0'), { error: 'Enter 1 or more' })
  assert.equal('value' in parseMaxLines('-1'), false)
  assert.equal('value' in parseMaxLines('two'), false)
})

test('OpenType: the built features are the tags the font features take', () => {
  assert.deepEqual(
    OPENTYPE_FEATURES.map((f) => f.tag),
    ['liga', 'calt', 'kern'],
  )
})

test('corner smoothing: a percentage is stored as 0–1 and clamped', () => {
  assert.equal(cornerSmoothingToStored(60), 0.6)
  assert.equal(cornerSmoothingToStored(0), 0)
  assert.equal(cornerSmoothingToStored(140), 1)
})

test('corner smoothing: the row hides at 0 unless revealed', () => {
  assert.equal(showSmoothingRow(false, 0), false)
  assert.equal(showSmoothingRow(true, 0), true)
  assert.equal(showSmoothingRow(false, 60), true)
  assert.equal(showSmoothingRow(false, Symbol('mixed')), false)
})
