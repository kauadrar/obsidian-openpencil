import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneGraph } from '@open-pencil/scene-graph'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { executeComponentMcpCommand } from '../src/editor/components/mcp/handle.ts'
import { clearReplacedIds } from '../src/editor/components/mcp/errors.ts'

function createTestGraph() {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  return { graph, page, figma: new FigmaAPI(graph) }
}

test('convert_to_components reports replacedIds for FRAME/GROUP and replaced: false for RECTANGLE', async () => {
  const { graph, page, figma } = createTestGraph()
  const frameA = graph.createNode('FRAME', page.id, { name: 'Chip A', width: 80, height: 32 })
  const frameB = graph.createNode('FRAME', page.id, { name: 'Chip B', width: 80, height: 32 })
  const rect = graph.createNode('RECTANGLE', page.id, { name: 'Box', width: 40, height: 40 })

  const res = await executeComponentMcpCommand(graph, figma, 'convert_to_components', {
    ids: [frameA.id, frameB.id, rect.id],
  })
  assert.equal(res.handled, true)
  assert.equal(res.mutates, true)

  const out = res.output
  assert.equal(out.converted.length, 3)
  assert.equal(out.skipped.length, 0)

  const convA = out.converted.find((c) => c.originalId === frameA.id)
  const convB = out.converted.find((c) => c.originalId === frameB.id)
  const convR = out.converted.find((c) => c.originalId === rect.id)

  assert.equal(convA.replaced, true)
  assert.equal(convB.replaced, true)
  assert.equal(convR.replaced, false)
  assert.equal(out.replacedIds[frameA.id], convA.id)
  assert.equal(out.replacedIds[frameB.id], convB.id)
  assert.equal(out.replacedIds[rect.id], undefined)
  assert.equal(graph.getNode(frameA.id), undefined)
  assert.ok(graph.getNode(rect.id))
})

test('convert_to_components lists unknown IDs in skipped and strict mode changes nothing', async () => {
  const { graph, page, figma } = createTestGraph()
  const frame = graph.createNode('FRAME', page.id, { name: 'Valid', width: 50, height: 50 })

  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'convert_to_components', {
        ids: [frame.id, '999:1'],
        strict: true,
      }),
    /NODE_NOT_FOUND.*999:1/,
  )
  // Frame was not converted in strict mode.
  assert.equal(graph.getNode(frame.id)?.type, 'FRAME')

  const nonStrict = await executeComponentMcpCommand(graph, figma, 'convert_to_components', {
    ids: [frame.id, '999:1'],
    strict: false,
  })
  assert.equal(nonStrict.output.converted.length, 1)
  assert.deepEqual(nonStrict.output.skipped, [{ id: '999:1', code: 'NODE_NOT_FOUND' }])
})

test('stale-ID map rejects replaced IDs with NODE_ID_REPLACED, isolates per doc, and clears on close', async () => {
  const doc1 = createTestGraph()
  const doc2 = createTestGraph()
  const frame1 = doc1.graph.createNode('FRAME', doc1.page.id, { name: 'A', width: 40, height: 40 })
  const frame2 = doc1.graph.createNode('FRAME', doc1.page.id, { name: 'B', width: 40, height: 40 })
  // Create same-ish node in doc2 to confirm isolation.
  const otherFrame = doc2.graph.createNode('FRAME', doc2.page.id, { name: 'Other', width: 40, height: 40 })

  const converted = await executeComponentMcpCommand(doc1.graph, doc1.figma, 'convert_to_components', {
    ids: [frame1.id, frame2.id],
  })
  const newId1 = converted.output.replacedIds[frame1.id]

  // combine_as_variants with stale ID errors with NODE_ID_REPLACED naming the new ID.
  await assert.rejects(
    () =>
      executeComponentMcpCommand(doc1.graph, doc1.figma, 'combine_as_variants', {
        ids: [frame1.id, frame2.id],
      }),
    new RegExp(`NODE_ID_REPLACED:.*${frame1.id}.*${newId1}`),
  )

  // create_instance, get_behaviour, and set_behaviour also guard stale IDs.
  await assert.rejects(
    () => executeComponentMcpCommand(doc1.graph, doc1.figma, 'create_instance', { component_id: frame1.id }),
    /NODE_ID_REPLACED/,
  )
  await assert.rejects(
    () => executeComponentMcpCommand(doc1.graph, doc1.figma, 'get_behaviour', { id: frame1.id }),
    /NODE_ID_REPLACED/,
  )

  // doc2 is isolated from doc1's stale map.
  assert.ok(doc2.graph.getNode(otherFrame.id))
  const doc2Res = await executeComponentMcpCommand(doc2.graph, doc2.figma, 'combine_as_variants', {
    ids: ['missing:1', 'missing:2'],
  }).catch((e) => e)
  assert.match(doc2Res.message, /^NODE_NOT_FOUND: missing:1, missing:2/)

  // Clearing on close forgets replaced IDs -> NODE_NOT_FOUND afterward.
  clearReplacedIds(doc1.graph)
  await assert.rejects(
    () =>
      executeComponentMcpCommand(doc1.graph, doc1.figma, 'combine_as_variants', {
        ids: [frame1.id, frame2.id],
      }),
    new RegExp(`NODE_NOT_FOUND:.*${frame1.id}`),
  )
})
