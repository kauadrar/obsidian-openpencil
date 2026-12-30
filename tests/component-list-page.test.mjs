import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneGraph } from '@open-pencil/scene-graph'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { executeComponentMcpCommand } from '../src/editor/components/mcp/handle.ts'

test('list_components filters by page_id and case-insensitive page name and labels owning page accurately', async () => {
  const graph = new SceneGraph()
  const screensPage = graph.getPages()[0]
  graph.updateNode(screensPage.id, { name: 'Screens' })
  const componentsPage = graph.addPage('Components')

  const screenComp = graph.createNode('COMPONENT', screensPage.id, { name: 'Screen Header' })
  const chipComp = graph.createNode('COMPONENT', componentsPage.id, { name: 'Chip' })
  const nestedFrame = graph.createNode('FRAME', componentsPage.id, { name: 'Section' })
  const buttonComp = graph.createNode('COMPONENT', nestedFrame.id, { name: 'Button' })

  const figma = new FigmaAPI(graph)

  // Unscoped: every component reports its true owning page and page_id.
  const all = await executeComponentMcpCommand(graph, figma, 'list_components', {})
  assert.equal(all.output.count, 3)
  const byId = new Map(all.output.components.map((c) => [c.id, c]))
  assert.equal(byId.get(screenComp.id).page, 'Screens')
  assert.equal(byId.get(screenComp.id).page_id, screensPage.id)
  assert.equal(byId.get(chipComp.id).page, 'Components')
  assert.equal(byId.get(chipComp.id).page_id, componentsPage.id)
  assert.equal(byId.get(buttonComp.id).page, 'Components')
  assert.equal(byId.get(buttonComp.id).page_id, componentsPage.id)

  // Scoped by page_id.
  const byPageId = await executeComponentMcpCommand(graph, figma, 'list_components', {
    page_id: componentsPage.id,
  })
  assert.equal(byPageId.output.count, 2)
  assert.ok(byPageId.output.components.every((c) => c.page === 'Components' && c.page_id === componentsPage.id))

  // Scoped by case-insensitive page name.
  const byName = await executeComponentMcpCommand(graph, figma, 'list_components', {
    page: 'components',
  })
  assert.equal(byName.output.count, 2)
  assert.deepEqual(
    byName.output.components.map((c) => c.id).sort(),
    [chipComp.id, buttonComp.id].sort(),
  )

  // Non-page ID fails with PAGE_NOT_FOUND.
  await assert.rejects(
    () => executeComponentMcpCommand(graph, figma, 'list_components', { page_id: chipComp.id }),
    /PAGE_NOT_FOUND/,
  )
  await assert.rejects(
    () => executeComponentMcpCommand(graph, figma, 'list_components', { page: 'DoesNotExist' }),
    /PAGE_NOT_FOUND/,
  )
})
