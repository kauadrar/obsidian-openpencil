import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { shallowReactive } from 'vue'
import { applyCorePatch, corePath, EDITOR_PATCHES } from '../scripts/core-patches.mjs'

// The SDK's arrangement and the panels' copy of the selection, as the editor build ships them.
registerHooks({
  load(url, context, next) {
    const result = next(url, context)
    const patches = EDITOR_PATCHES.filter((patch) => url.endsWith(corePath(patch)))
    if (patches.length === 0) return result
    return { ...result, source: patches.reduce((code, patch) => applyCorePatch(patch, code), String(result.source)) }
  },
})
const { createEditor, createDefaultEditorState } = await import('@open-pencil/core')
const { createSelectedNodeState } = await import('../node_modules/@open-pencil/vue/dist/editor/selection-state/nodes.js')
const { SceneGraph } = await import('@open-pencil/scene-graph')

for (const layout of ['grid', 'flow']) {
  test(`${layout}: arrange, undo and redo do not copy the selection again for each layer, and is current afterwards`, async () => {
    const graph = new SceneGraph()
    const page = graph.getPages()[0]
    const editor = createEditor({ graph, state: shallowReactive(createDefaultEditorState(page.id)) })
    const ids = Array.from({ length: 30 }, (_, i) => graph.createNode('RECTANGLE', page.id, { x: i, y: i, width: 50, height: 50 }).id)
    editor.select(ids)
    const selection = createSelectedNodeState(editor)
    // A panel that reads the copy on every change, as the constraint and position controls do.
    const off = editor.onEditorEvent('node:updated', () => selection.nodes.value.length)
    selection.nodes.value
    let copies = 0
    const read = editor.getSelectedNodes
    editor.getSelectedNodes = () => (copies++, read())

    await editor.arrangeNodes(ids, { layout })

    const shown = selection.nodes.value.map((node) => [node.x, node.y])
    assert.ok(copies <= 3, `copied ${copies} times for ${ids.length} layers`)
    assert.deepEqual(shown, ids.map((id) => [graph.getNode(id).x, graph.getNode(id).y]))
    assert.equal(Boolean(graph.openpencilArranging), false)

    const shownNow = () => selection.nodes.value.map((node) => [node.x, node.y])
    const placed = () => [...editor.state.selectedIds].map((id) => [graph.getNode(id).x, graph.getNode(id).y])
    for (const step of [editor.undoAction, editor.redoAction]) {
      copies = 0
      step(() => {})
      const after = shownNow()
      assert.ok(copies <= 3, `copied ${copies} times replaying ${ids.length} layers`)
      assert.deepEqual(after, placed())
    }
    off()
    selection.dispose()
  })
}

test('a single edit undone and redone with its layer still selected is what the panel shows', () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const editor = createEditor({ graph, state: shallowReactive(createDefaultEditorState(page.id)) })
  const id = graph.createNode('RECTANGLE', page.id, { x: 1, y: 1, width: 50, height: 50 }).id
  editor.select([id])
  const selection = createSelectedNodeState(editor)
  const off = editor.onEditorEvent('node:updated', () => selection.nodes.value.length)
  editor.updateNodeWithUndo(id, { x: 90 }, 'Move')
  for (const [step, x] of [[editor.undoAction, 1], [editor.redoAction, 90]]) {
    step(() => {})
    assert.deepEqual([...editor.state.selectedIds], [id])
    assert.equal(selection.node.value.x, x)
    assert.equal(graph.getNode(id).x, x)
  }
  off()
  selection.dispose()
})
