// Spec 39: the Variables dialog's pure helpers (filter, names, file names, mode removal, token check).
import test from 'node:test'
import assert from 'node:assert/strict'
import { filterVariables, holdsTokens, modeAttributeError, modeConditionKind, modeRemovalError, variableNameError } from '../src/editor/variables-dialog.ts'

const VARS = [
  { id: '1', name: 'Brand/Primary', type: 'COLOR' },
  { id: '2', name: 'Spacing/Small', type: 'FLOAT' },
  { id: '3', name: 'brand/Logo name', type: 'STRING' },
  { id: '4', name: 'Dark mode', type: 'BOOLEAN' },
]

test('filterVariables matches the name case-insensitively and keeps order', () => {
  assert.deepEqual(filterVariables(VARS, 'BRAND', 'ALL').map((v) => v.id), ['1', '3'])
  assert.deepEqual(filterVariables(VARS, '  small  ', 'ALL').map((v) => v.id), ['2'])
})

test('filterVariables applies the type filter with or without a search', () => {
  assert.deepEqual(filterVariables(VARS, '', 'COLOR').map((v) => v.id), ['1'])
  assert.deepEqual(filterVariables(VARS, 'brand', 'STRING').map((v) => v.id), ['3'])
  assert.deepEqual(filterVariables(VARS, 'nothing matches', 'ALL'), [])
})

test('variableNameError refuses an empty name and a name another variable uses', () => {
  assert.equal(variableNameError('  ', []), 'Name cannot be empty')
  assert.equal(variableNameError('Brand/Primary', ['Brand/Primary', 'Other']), 'Name already used')
  assert.equal(variableNameError('Brand/Primary', ['Brand/Primary'], 'Brand/Primary'), null, 'a variable keeps its own name')
  assert.equal(variableNameError('New', ['Brand/Primary']), null)
})

test('modeRemovalError refuses to remove the last mode', () => {
  assert.equal(modeRemovalError(1), 'A collection needs at least one mode')
  assert.equal(modeRemovalError(0), 'A collection needs at least one mode')
  assert.equal(modeRemovalError(2), null)
})

test('holdsTokens is false for a file with no collections or composites', () => {
  assert.equal(holdsTokens({ collections: [], composites: [] }), false)
  assert.equal(holdsTokens({ collections: [{}], composites: [] }), true)
  assert.equal(holdsTokens({ collections: [], composites: [{}] }), true)
})

test('modeAttributeError accepts an HTML attribute name and refuses anything a selector would need escaped', () => {
  assert.equal(modeAttributeError(''), null, 'empty clears the attribute')
  assert.equal(modeAttributeError('   '), null)
  assert.equal(modeAttributeError('data-theme'), null)
  assert.equal(modeAttributeError('theme'), null)
  assert.equal(modeAttributeError('_private'), null)
  assert.equal(modeAttributeError('data-theme-2'), null)
  assert.match(modeAttributeError('1bad') ?? '', /starting with a letter/)
  assert.match(modeAttributeError('data theme') ?? '', /starting with a letter/)
  assert.match(modeAttributeError('[data-theme]') ?? '', /starting with a letter/)
})

test('modeConditionKind reads a mode with no condition as switched manually', () => {
  assert.equal(modeConditionKind(undefined), 'manual')
  assert.equal(modeConditionKind(''), 'manual')
  assert.equal(modeConditionKind('   '), 'manual')
  assert.equal(modeConditionKind('[data-theme="dark"]'), 'custom')
  assert.equal(modeConditionKind('@media (max-width: 640px)'), 'custom')
})
