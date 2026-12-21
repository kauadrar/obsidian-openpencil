import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dedupeSettings, exportButtonLabel, uniqueName, zipFileName } from '../src/editor/export-plan.ts'

test('button label: one layer, several layers, and a page', () => {
  assert.equal(exportButtonLabel('node', 'Card', 1), 'Export Card')
  assert.equal(exportButtonLabel('selection', 'Card', 3), 'Export 3 layers')
  assert.equal(exportButtonLabel('selection', 'Card', 1), 'Export Card')
  assert.equal(exportButtonLabel('page', 'Icons', 0), 'Export Icons')
  assert.equal(exportButtonLabel('page', '', 0), 'Export page')
})

test('zip name: the button label without its "Export " prefix', () => {
  assert.equal(zipFileName('Export 3 layers'), '3 layers.zip')
  assert.equal(zipFileName('Export Card'), 'Card.zip')
})

test('duplicate rows: the same format and scale is exported once, and the drop is counted', () => {
  const rows = [
    { format: 'png', scale: 2 },
    { format: 'png', scale: 1 },
    { format: 'png', scale: 2 },
    { format: 'svg', scale: 2 },
  ]
  const out = dedupeSettings(rows)
  assert.deepEqual(out.settings, [
    { format: 'png', scale: 2 },
    { format: 'png', scale: 1 },
    { format: 'svg', scale: 2 },
  ])
  assert.equal(out.duplicates, 1)
})

test('clashing names: a number is added before the extension', () => {
  assert.equal(uniqueName('Card.png', new Set(['Other.png'])), 'Card.png')
  assert.equal(uniqueName('Card.png', new Set(['Card.png'])), 'Card-2.png')
  assert.equal(uniqueName('Card.png', new Set(['Card.png', 'Card-2.png'])), 'Card-3.png')
  assert.equal(uniqueName('Card', new Set(['Card'])), 'Card-2')
})
