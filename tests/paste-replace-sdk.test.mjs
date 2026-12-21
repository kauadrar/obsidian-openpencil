import { test } from 'node:test'
import assert from 'node:assert/strict'
import { initCodec } from '@open-pencil/kiwi/fig/codec'
import { createDocumentGraph, createEditor } from '@open-pencil/core'

await initCodec()

function setup() {
  const graph = createDocumentGraph('design', 'light')
  const editor = createEditor({ graph })
  const page = graph.getPages()[0]
  const rect = (name, x) => graph.createNode('RECTANGLE', page.id, { name, x, y: 0, width: 50, height: 50 }).id
  return { graph, editor, page, rect }
}

test('paste to replace with two selected layers replaces the first and removes the other (SDK behaviour)', async () => {
  const { graph, editor, page, rect } = setup()
  const source = rect('Source', 0)
  const a = rect('A', 200)
  const b = rect('B', 300)
  editor.select([source])
  const { snapshot } = await editor.prepareCopy()
  editor.select([a, b])
  await editor.pasteSnapshot(snapshot, undefined, { replaceSelection: true })
  const kids = graph.getNode(page.id).childIds.map((id) => graph.getNode(id))
  assert.equal(graph.getNode(a), undefined, 'first target is replaced')
  assert.equal(graph.getNode(b), undefined, 'second target is removed')
  assert.deepEqual(kids.map((n) => [n.name, n.x]).sort(), [['Source', 0], ['Source', 200]])
})

test('paste properties copies the look of one layer to another and reports the count', async () => {
  const { graph, editor, rect } = setup()
  const styled = rect('Styled', 0)
  const plain = rect('Plain', 300)
  graph.updateNode(styled, { fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }] })
  editor.select([styled])
  const { snapshot } = await editor.prepareCopy({ properties: true })
  editor.select([plain])
  const changed = await editor.pastePropertiesFromSnapshot(snapshot)
  assert.equal(changed, 1)
  assert.equal(graph.getNode(plain).x, 300, 'position is not copied')
})
