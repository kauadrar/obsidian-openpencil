import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appliedStyleName, pickerVisible, styleAction, styleMatches } from '../src/editor/style-picker.ts'

const styles = [
  { id: 's1', name: 'Heading / Large' },
  { id: 's2', name: 'Body' },
  { id: 's3', name: 'Caption' },
]

test('style picker: search matches part of a name, ignoring case', () => {
  assert.deepEqual(styleMatches(styles, 'HEAD').map((s) => s.id), ['s1'])
  assert.deepEqual(styleMatches(styles, '  ').map((s) => s.id), ['s1', 's2', 's3'])
})

test('style picker: shown only when the file has styles of the kind or one is applied', () => {
  assert.equal(pickerVisible(0, false), false)
  assert.equal(pickerVisible(2, false), true)
  assert.equal(pickerVisible(0, true), true)
})

test('style picker: a choice of None unbinds; a style binds by its id', () => {
  assert.deepEqual(styleAction(''), { kind: 'unbind' })
  assert.deepEqual(styleAction('s2'), { kind: 'bind', id: 's2' })
})

test('style picker: a deleted style shows no name; an applied one shows its name', () => {
  assert.equal(appliedStyleName(styles, 's3'), 'Caption')
  assert.equal(appliedStyleName(styles, 'gone'), null)
  assert.equal(appliedStyleName(styles, null), null)
})
