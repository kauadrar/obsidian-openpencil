import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COPY_PROPERTIES_FIRST,
  NO_PROPERTIES_TAKEN,
  REPLACE_IN_INSTANCE_NOTE,
  pasteAnchor,
  propertiesNotice,
  replaceNotice,
  replaceRefusal,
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

test('paste to replace explains why a layer inside an instance cannot be replaced', () => {
  // The SDK refuses a layer whose parent does not accept children, without a word (0.6.2-beta.3, N3).
  assert.equal(replaceRefusal([true]), null)
  assert.equal(replaceRefusal([true, true]), null)
  assert.equal(replaceRefusal([false]), REPLACE_IN_INSTANCE_NOTE)
  assert.equal(replaceRefusal([true, false]), REPLACE_IN_INSTANCE_NOTE)
  assert.match(REPLACE_IN_INSTANCE_NOTE, /inside a component instance/)
})
