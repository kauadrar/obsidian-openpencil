// Spec 46 and 47: the clipboard and rename entries of the canvas and Layers context menus.
import test from 'node:test'
import assert from 'node:assert/strict'
import { clipboardMenuEntries, renameMenuEntries } from '../src/editor/clipboard-menu.ts'

const calls = []
const actions = {
  copy: () => calls.push('copy'),
  cut: () => calls.push('cut'),
  copySVG: () => calls.push('svg'),
  copyPNG: () => calls.push('png'),
  pasteHere: () => calls.push('paste-here'),
  pasteToReplace: () => calls.push('replace'),
  copyProperties: () => calls.push('copy-props'),
  pasteProperties: () => calls.push('paste-props'),
}
const format = (keys) => keys

function menu(hasSelection) {
  return clipboardMenuEntries({ hasSelection, format, actions })
}

const labels = (entries) => entries.filter((e) => !e.separator).map((e) => e.label)

test('the menu lists Paste here, Paste to replace, Copy properties and Paste properties, in groups', () => {
  const entries = menu(true)
  assert.deepEqual(labels(entries), [
    'Copy',
    'Cut',
    'Copy as',
    'Paste here',
    'Paste to replace',
    'Copy properties',
    'Paste properties',
  ])
  // Each group is closed by a separator: Copy group | Paste group | Properties group.
  assert.equal(entries.filter((e) => e.separator).length, 3)
  assert.equal(entries.at(-1).separator, true)
})

test('shortcuts shown on the items are the bound keys', () => {
  const byLabel = Object.fromEntries(menu(true).filter((e) => !e.separator).map((e) => [e.label, e.shortcut]))
  assert.equal(byLabel['Paste here'], 'Mod+V')
  assert.equal(byLabel['Paste to replace'], 'Mod+Shift+R')
  assert.equal(byLabel['Copy properties'], 'Mod+Alt+C')
  assert.equal(byLabel['Paste properties'], 'Mod+Alt+V')
})

test('with nothing selected, copy, cut, copy as, paste to replace and the properties items are disabled', () => {
  const byLabel = Object.fromEntries(menu(false).filter((e) => !e.separator).map((e) => [e.label, e]))
  for (const label of ['Copy', 'Cut', 'Paste to replace', 'Copy properties', 'Paste properties']) {
    assert.equal(byLabel[label].disabled, true, label)
  }
  assert.deepEqual(byLabel['Copy as'].sub.map((e) => e.disabled), [true, true])
})

test('paste here stays enabled with nothing selected: it pastes at the pointer', () => {
  const byLabel = Object.fromEntries(menu(false).filter((e) => !e.separator).map((e) => [e.label, e]))
  assert.equal(byLabel['Paste here'].disabled, undefined)
  // Paste to replace needs a selection, as OpenPencil's menu shows it.
  assert.equal(byLabel['Paste to replace'].disabled, true)
})

test('each item runs its own action', () => {
  const entries = menu(true).filter((e) => !e.separator)
  const find = (label) => entries.find((e) => e.label === label)
  calls.length = 0
  find('Paste here').action()
  find('Paste to replace').action()
  find('Copy properties').action()
  find('Paste properties').action()
  assert.deepEqual(calls, ['paste-here', 'replace', 'copy-props', 'paste-props'])
})

test('rename entry: two or more selected layers open the dialog with their count', () => {
  let opened = 0
  const entries = renameMenuEntries(3, () => opened++)
  assert.equal(entries[0].label, 'Rename 3 layers')
  assert.equal(entries[1].separator, true)
  entries[0].action()
  assert.equal(opened, 1)
})

test('rename entry is hidden for one layer, with no selection, or when the dialog cannot open', () => {
  assert.deepEqual(renameMenuEntries(1, () => {}), [])
  assert.deepEqual(renameMenuEntries(0, () => {}), [])
  assert.deepEqual(renameMenuEntries(4, null), [])
})
