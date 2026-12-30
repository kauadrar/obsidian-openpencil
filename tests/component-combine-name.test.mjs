import assert from 'node:assert/strict'
import test from 'node:test'
import * as v from 'valibot'
import { SceneGraph } from '@open-pencil/scene-graph'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { executeComponentMcpCommand } from '../src/editor/components/mcp/handle.ts'
import { COMPONENT_MCP_TOOLS } from '../src/editor/components/mcp/tools.ts'

const combineTool = COMPONENT_MCP_TOOLS.find((t) => t.name === 'combine_as_variants')

test('P2-A3: name with surrounding whitespace is trimmed before storing', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)
  const a = graph.createNode('COMPONENT', page.id, { name: 'State=Default', width: 80, height: 32 })
  const b = graph.createNode('COMPONENT', page.id, { name: 'State=Hover', width: 80, height: 32 })

  const res = await executeComponentMcpCommand(graph, figma, 'combine_as_variants', {
    ids: [a.id, b.id],
    name: '  Button  ',
  })
  assert.equal(res.output.name, 'Button')
  assert.equal(graph.getNode(res.output.id)?.name, 'Button')
})

test('P2-A4: whitespace-only name throws INVALID_ARGUMENT and creates no node', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)
  const a = graph.createNode('COMPONENT', page.id, { name: 'State=Default', width: 80, height: 32 })
  const b = graph.createNode('COMPONENT', page.id, { name: 'State=Hover', width: 80, height: 32 })
  const countBefore = graph.getAllNodes().length

  await assert.rejects(
    () => executeComponentMcpCommand(graph, figma, 'combine_as_variants', { ids: [a.id, b.id], name: '   ' }),
    /INVALID_ARGUMENT: name must not be empty or whitespace/,
  )
  assert.equal(graph.getAllNodes().length, countBefore)
})

test('P2-A5: omitting name succeeds and keeps core default name', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)
  const a = graph.createNode('COMPONENT', page.id, { name: 'State=Default', width: 80, height: 32 })
  const b = graph.createNode('COMPONENT', page.id, { name: 'State=Hover', width: 80, height: 32 })

  const parsed = v.safeParse(combineTool.schema, { ids: [a.id, b.id] })
  assert.equal(parsed.success, true)

  const res = await executeComponentMcpCommand(graph, figma, 'combine_as_variants', { ids: [a.id, b.id] })
  assert.equal(res.output.type, 'COMPONENT_SET')
  assert.equal(res.output.name, graph.getNode(res.output.id)?.name)
  assert.ok(res.output.name.length > 0)
})

test('P2-A7: non-string name fails Valibot validation at path name without Invalid key', () => {
  const res = v.safeParse(combineTool.schema, { ids: ['a', 'b'], name: 5 })
  assert.equal(res.success, false)
  const issue = res.issues[0]
  assert.equal(issue.path?.[0]?.key, 'name')
  assert.equal(issue.message.includes('Invalid key'), false)
})

test('P2-A8: name of 101 chars fails at path name; name of 100 chars succeeds', async () => {
  const bad = v.safeParse(combineTool.schema, { ids: ['a', 'b'], name: 'x'.repeat(101) })
  assert.equal(bad.success, false)
  assert.equal(bad.issues[0].path?.[0]?.key, 'name')

  const ok = v.safeParse(combineTool.schema, { ids: ['a', 'b'], name: 'x'.repeat(100) })
  assert.equal(ok.success, true)
})
