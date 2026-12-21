import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COPY_PROPERTIES_FIRST,
  NO_PROPERTIES_TAKEN,
  pasteAnchor,
  propertiesNotice,
  replaceNotice,
  replaceSelectionFor,
} from '../src/editor/paste-rules.ts'

test('paste to replace with nothing selected is Paste here, not a replace', () => {
  assert.equal(replaceSelectionFor(0), false)
  assert.equal(replaceSelectionFor(1), true)
  assert.equal(replaceSelectionFor(3), true)
})

test('paste properties with no copied look asks for a copy first', () => {
  assert.equal(COPY_PROPERTIES_FIRST, 'Copy properties first')
})

test('paste properties reports how many layers changed', () => {
  assert.equal(propertiesNotice(0), NO_PROPERTIES_TAKEN)
  assert.equal(propertiesNotice(1), 'Pasted properties to 1 layer')
  assert.equal(propertiesNotice(4), 'Pasted properties to 4 layers')
})

test('paste to replace notes that only the first selected layer is replaced', () => {
  assert.equal(replaceNotice(1), null)
  assert.equal(replaceNotice(2), 'Replaced the first selected layer and removed the others')
})

test('paste here uses the last canvas point under the pointer, or the default', () => {
  assert.deepEqual(pasteAnchor({ x: 10, y: 20 }), { x: 10, y: 20 })
  assert.equal(pasteAnchor(null), undefined)
})
