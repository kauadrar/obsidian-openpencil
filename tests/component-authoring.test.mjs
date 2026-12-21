import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  COUNT_ERROR,
  NAME_EMPTY_ERROR,
  NAME_TAKEN_ERROR,
  SLOT_LIMITS_ERROR,
  filterBehaviours,
  nameError,
  slotLimitsError,
  statesRows,
} from '../src/editor/component-authoring.ts'

test('slot limits: minimum above maximum is refused with the spec text', () => {
  assert.equal(slotLimitsError(4, 2), SLOT_LIMITS_ERROR)
  assert.equal(SLOT_LIMITS_ERROR, 'Minimum cannot be more than maximum')
})

test('slot limits: minimum 1 and maximum 3 pass, and a missing limit means none', () => {
  assert.equal(slotLimitsError(1, 3), null)
  assert.equal(slotLimitsError(1, undefined), null)
  assert.equal(slotLimitsError(undefined, 0), null)
  assert.equal(slotLimitsError(3, 3), null)
})

test('slot limits: non-integer or negative counts are refused', () => {
  assert.equal(slotLimitsError(1.5, 3), COUNT_ERROR)
  assert.equal(slotLimitsError(-1, 3), COUNT_ERROR)
  assert.equal(slotLimitsError(0, Number.NaN), COUNT_ERROR)
})

test('states table: every shown state is listed in order with its label', () => {
  const rows = statesRows(['rest', 'hover', 'pressed'], { rest: 'Default', hover: 'Hover' }, ['Default', 'Hover', 'Pressed'])
  assert.deepEqual(
    rows.map((r) => [r.state, r.label]),
    [['rest', 'Default'], ['hover', 'Hover'], ['pressed', 'Pressed']],
  )
})

test('states table: a state with no value, or a value the property lost, is Unmapped', () => {
  const rows = statesRows(
    ['rest', 'hover', 'pressed'],
    { rest: 'Default', hover: 'Gone', pressed: '' },
    ['Default', 'Hover', 'Pressed'],
  )
  assert.deepEqual(rows.map((r) => r.unmapped), [false, true, true])
  assert.equal(rows[1].value, null)
  assert.equal(rows[2].value, null)
  assert.equal(rows[0].value, 'Default')
})

test('states table: with no bound property, mapped values are kept as they are', () => {
  const rows = statesRows(['hover'], { hover: 'Anything' }, null)
  assert.deepEqual(rows[0], { state: 'hover', label: 'Hover', value: 'Anything', unmapped: false })
})

test('variant rename: a name another property already has is refused with the spec text', () => {
  assert.equal(nameError('Size', ['Size', 'State'], 'State'), NAME_TAKEN_ERROR)
  assert.equal(NAME_TAKEN_ERROR, 'Name already used')
})

test('variant rename: keeping the current name, or a free name, is allowed', () => {
  assert.equal(nameError('State', ['Size', 'State'], 'State'), null)
  assert.equal(nameError('  Tone  ', ['Size', 'State']), null)
})

test('variant rename: an empty name is refused', () => {
  assert.equal(nameError('   ', ['Size']), NAME_EMPTY_ERROR)
})

test('behaviour search: matches the start of a word, case-insensitively', () => {
  assert.deepEqual(filterBehaviours('').map((c) => c.kind), ['button', 'textField', 'textarea', 'numberField', 'toggle', 'switch'])
  assert.deepEqual(filterBehaviours('field').map((c) => c.kind), ['textField', 'numberField'])
  assert.deepEqual(filterBehaviours('TOG').map((c) => c.kind), ['toggle'])
})

test('variant refusal: a conflict names how many other variants it clashes with', async () => {
  const { mutationRefusal } = await import('../src/editor/component-authoring.ts')
  assert.equal(mutationRefusal({ kind: 'changed' }), null)
  assert.equal(mutationRefusal({ kind: 'unchanged' }), null)
  assert.equal(mutationRefusal({ kind: 'conflict', componentIds: ['a'] }), 'Conflicts with 1 other variant')
  assert.equal(mutationRefusal({ kind: 'conflict', componentIds: ['a', 'b'] }), 'Conflicts with 2 other variants')
  assert.equal(mutationRefusal({ kind: 'invalid' }), 'The editor did not apply this change')
})
