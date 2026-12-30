import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  clampStartNumber,
  expandTemplate,
  INVALID_PATTERN_TEXT,
  NO_MATCH_TEXT,
  previewBatchRename,
  sameSelection,
} from '../src/editor/batch-rename.ts'

const boxes = [
  { id: 'a', name: 'Box', locked: false },
  { id: 'b', name: 'Box', locked: false },
  { id: 'c', name: 'Box', locked: false },
]

test('tokens: {name}, {n} count up and {N} counts down from the start number', () => {
  assert.equal(expandTemplate('Card {n}', 'Box', 0, 3, 1), 'Card 1')
  assert.equal(expandTemplate('Card {n}', 'Box', 2, 3, 1), 'Card 3')
  assert.equal(expandTemplate('{N} of {n}', 'Box', 0, 3, 1), '3 of 1')
  assert.equal(expandTemplate('{name}-{n}', 'Box', 1, 3, 10), 'Box-11')
})

test('tokens: a start number past the largest safe integer is capped', () => {
  assert.equal(clampStartNumber(Number.MAX_SAFE_INTEGER * 10), Number.MAX_SAFE_INTEGER)
  assert.equal(clampStartNumber(Number.NaN), 1)
  assert.equal(clampStartNumber(3.9), 3)
  assert.equal(expandTemplate('{n}', 'x', 1, 2, Number.MAX_SAFE_INTEGER), String(Number.MAX_SAFE_INTEGER))
})

test('preview: "Card {n}" from 1 names three boxes Card 1, Card 2, Card 3', () => {
  const preview = previewBatchRename(boxes, { match: '', template: 'Card {n}', startNumber: 1 })
  assert.equal(preview.error, null)
  assert.deepEqual(
    preview.rows.map((r) => r.to),
    ['Card 1', 'Card 2', 'Card 3'],
  )
  assert.equal(preview.rows.some((r) => r.duplicate), false)
})

test('preview: a match replaces only the matched text and keeps {name} as the whole current name', () => {
  const nodes = [{ id: 'x', name: 'Icon old', locked: false }]
  const preview = previewBatchRename(nodes, { match: 'old', template: '{name} new', startNumber: 1 })
  assert.equal(preview.rows[0].to, 'Icon Icon old new')
})

test('preview: an invalid pattern is refused with no rows', () => {
  const preview = previewBatchRename(boxes, { match: '(', template: 'x', startNumber: 1 })
  assert.equal(preview.error, 'invalid-pattern')
  assert.equal(preview.rows.length, 0)
  assert.equal(INVALID_PATTERN_TEXT, 'Invalid pattern')
})

test('preview: a match with no hits leaves names unchanged and reports no match', () => {
  const preview = previewBatchRename(boxes, { match: 'zzz', template: 'Card', startNumber: 1 })
  assert.equal(preview.matched, false)
  assert.deepEqual(
    preview.rows.map((r) => r.to),
    ['Box', 'Box', 'Box'],
  )
  assert.equal(NO_MATCH_TEXT, 'No layers match')
})

test('preview: duplicate result names are allowed and marked', () => {
  const preview = previewBatchRename(boxes, { match: '', template: 'Same', startNumber: 1 })
  assert.equal(preview.rows.every((r) => r.duplicate), true)
})

test('preview: locked layers are skipped and counted', () => {
  const nodes = [...boxes, { id: 'd', name: 'Box', locked: true }]
  const preview = previewBatchRename(nodes, { match: '', template: 'Card {n}', startNumber: 1 })
  assert.equal(preview.skipped, 1)
  assert.equal(preview.rows.length, 3)
})

test('preview: an empty result keeps the layer name', () => {
  const preview = previewBatchRename([{ id: 'a', name: 'Box', locked: false }], {
    match: 'Box',
    template: '   ',
    startNumber: 1,
  })
  assert.equal(preview.rows[0].to, 'Box')
})

test('sameSelection compares the layers, not their order', () => {
  assert.equal(sameSelection(['a', 'b'], ['b', 'a']), true)
  assert.equal(sameSelection(['a', 'b'], ['a']), false)
  assert.equal(sameSelection(['a', 'b'], ['a', 'c']), false)
})

test('apply: renames the changed rows in one undo step that restores the old names', async () => {
  const { applyBatchRename } = await import('../src/editor/batch-rename.ts')
  const names = new Map([['a', 'Box'], ['b', 'Box'], ['c', 'Other']])
  const entries = []
  const editor = {
    graph: {
      getNode: (id) => (names.has(id) ? { id } : undefined),
      updateNode: (id, patch) => names.set(id, patch.name),
    },
    recordEdit: (options, run) => {
      const before = new Map(names)
      run()
      entries.push({ label: options.label, selection: options.selection, before })
    },
  }
  const rows = [
    { id: 'a', from: 'Box', to: 'Card 1', duplicate: false },
    { id: 'b', from: 'Box', to: 'Card 2', duplicate: false },
    { id: 'c', from: 'Other', to: 'Other', duplicate: false },
  ]
  assert.equal(applyBatchRename(editor, rows), 2)
  assert.deepEqual([...names.values()], ['Card 1', 'Card 2', 'Other'])
  assert.equal(entries.length, 1)
  assert.equal(entries[0].label, 'Rename layers')
  assert.equal(entries[0].selection, 'keep')
  assert.deepEqual([...entries[0].before.values()], ['Box', 'Box', 'Other'])
})
