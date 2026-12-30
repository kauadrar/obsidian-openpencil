import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneGraph } from '@open-pencil/scene-graph'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { executeComponentMcpCommand } from '../src/editor/components/mcp/handle.ts'

function makeVariantSet(graph, page, name, variants) {
  const figma = new FigmaAPI(graph)
  const nodes = variants.map((vName) =>
    figma.getNodeById(graph.createNode('COMPONENT', page.id, { name: vName, width: 100, height: 40 }).id),
  )
  const set = figma.combineAsVariants(nodes, figma.getNodeById(page.id))
  set.name = name
  return { figma, setNode: graph.getNode(set.id) }
}

test('P3-A1: Rule N binds State axis and reports state axis: name rule', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const { figma, setNode } = makeVariantSet(graph, page, 'Button', [
    'Size=S, State=Default',
    'Size=M, State=Hover',
    'Size=L, State=Disabled',
  ])

  const res = await executeComponentMcpCommand(graph, figma, 'set_behaviour', {
    id: setNode.id,
    behaviour: { kind: 'button' },
    auto_bind: true,
  })
  assert.equal(res.output.states?.property, 'State')
  assert.ok(
    res.output.guessed.some((g) => g.slot === 'state' && g.property === 'State' && g.reason === 'state axis: name rule'),
  )
  assert.deepEqual(res.output.unresolved, [])
})

test('P3-A2: Rule V binds Mode axis when no name matches STATE_AXIS_NAMES', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const { figma, setNode } = makeVariantSet(graph, page, 'Button', [
    'Size=S, Mode=Default',
    'Size=M, Mode=Hover',
    'Size=M, Mode=Pressed',
  ])

  const res = await executeComponentMcpCommand(graph, figma, 'set_behaviour', {
    id: setNode.id,
    behaviour: { kind: 'button' },
    auto_bind: true,
  })
  assert.equal(res.output.states?.property, 'Mode')
  assert.ok(
    res.output.guessed.some((g) => g.slot === 'state' && g.property === 'Mode' && g.reason === 'state axis: value rule'),
  )
  assert.deepEqual(res.output.unresolved, [])
})

test('P3-A3 & P3-A4: name and value rules are trimmed and case-insensitive', async () => {
  const g1 = new SceneGraph()
  const p1 = g1.getPages()[0]
  const s1 = makeVariantSet(g1, p1, 'Btn', ['Size=S,  status =A', 'Size=M,  status =B'])
  const r1 = await executeComponentMcpCommand(g1, s1.figma, 'set_behaviour', {
    id: s1.setNode.id,
    behaviour: { kind: 'button' },
    auto_bind: true,
  })
  assert.ok(r1.output.guessed.some((g) => g.slot === 'state' && g.reason === 'state axis: name rule'))

  const g2 = new SceneGraph()
  const p2 = g2.getPages()[0]
  const s2 = makeVariantSet(g2, p2, 'Btn', ['Mode=HOVER', 'Mode=DEFAULT'])
  const r2 = await executeComponentMcpCommand(g2, s2.figma, 'set_behaviour', {
    id: s2.setNode.id,
    behaviour: { kind: 'button' },
    auto_bind: true,
  })
  assert.ok(r2.output.guessed.some((g) => g.slot === 'state' && g.reason === 'state axis: value rule'))
})

test('P3-A5: no matching axis creates behaviour with NO_STATE_AXIS in unresolved', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const { figma, setNode } = makeVariantSet(graph, page, 'Card', [
    'Size=S, Tone=Light',
    'Size=M, Tone=Dark',
  ])

  const res = await executeComponentMcpCommand(graph, figma, 'set_behaviour', {
    id: setNode.id,
    behaviour: { kind: 'button' },
    auto_bind: true,
  })
  assert.equal(res.output.states, undefined)
  assert.ok(res.output.unresolved.some((u) => u.slot === 'state' && u.reason === 'NO_STATE_AXIS'))
})

test('P3-A6: multiple Rule N axes throw BEHAVIOUR_STATE_AMBIGUOUS and leave graph unchanged', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const { figma, setNode } = makeVariantSet(graph, page, 'Ambiguous', [
    'State=A, Status=On',
    'State=B, Status=Off',
  ])
  const before = JSON.stringify(graph.getNode(setNode.id)?.pluginData ?? [])

  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'set_behaviour', {
        id: setNode.id,
        behaviour: { kind: 'button' },
        auto_bind: true,
      }),
    /BEHAVIOUR_STATE_AMBIGUOUS:.*Multiple State axes match/,
  )
  assert.equal(JSON.stringify(graph.getNode(setNode.id)?.pluginData ?? []), before)
})

test('P3-A7: explicit states spec wins and skips auto detection', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const { figma, setNode } = makeVariantSet(graph, page, 'Button', [
    'Size=S, State=Default',
    'Size=M, State=Hover',
  ])

  const res = await executeComponentMcpCommand(graph, figma, 'set_behaviour', {
    id: setNode.id,
    behaviour: { kind: 'button', states: 'Size' },
    auto_bind: true,
  })
  assert.equal(res.output.states?.property, 'Size')
  assert.equal(res.output.guessed.some((g) => g.slot === 'state'), false)
})

test('P3-A8 & P3-A10: missing required slots are scaffolded once and idempotent on second call', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const { figma, setNode } = makeVariantSet(graph, page, 'Popover', [
    'State=Default',
    'State=Hover',
  ])

  const first = await executeComponentMcpCommand(graph, figma, 'set_behaviour', {
    id: setNode.id,
    behaviour: { kind: 'popover' },
    auto_bind: true,
  })
  assert.deepEqual(first.output.scaffolded, [
    { part: 'trigger', property: 'trigger' },
    { part: 'content', property: 'content' },
  ])
  assert.equal(first.output.parts.trigger, 'trigger')
  assert.equal(first.output.parts.content, 'content')

  const slotDefs = graph.getNode(setNode.id).componentPropertyDefinitions.filter((p) => p.type === 'SLOT')
  assert.deepEqual(slotDefs.map((d) => d.name).sort(), ['content', 'trigger'])

  // P3-A10: second call is idempotent
  const second = await executeComponentMcpCommand(graph, figma, 'set_behaviour', {
    id: setNode.id,
    behaviour: { kind: 'popover' },
    auto_bind: true,
  })
  assert.deepEqual(second.output.scaffolded, [])
  assert.equal(second.output.parts.content, 'content')
})

test('P3-A9: existing slot matching part id case-insensitively is reused without scaffolding', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const comp = graph.createNode('COMPONENT', page.id, { name: 'Popover', width: 200, height: 120 })
  const contentFrame = graph.createNode('FRAME', comp.id, { name: 'Content', width: 100, height: 40 })
  const triggerFrame = graph.createNode('FRAME', comp.id, { name: 'Trigger', width: 80, height: 32 })
  const figma = new FigmaAPI(graph)
  const { OpenPencilAPI } = await import('@open-pencil/core/openpencil-api')
  const op = new OpenPencilAPI(figma)
  op.createSlot(contentFrame.id)
  op.createSlot(triggerFrame.id)

  const res = await executeComponentMcpCommand(graph, figma, 'set_behaviour', {
    id: comp.id,
    behaviour: { kind: 'popover' },
    auto_bind: true,
  })
  assert.deepEqual(res.output.scaffolded, [])
  assert.equal(res.output.parts.content, 'Content')
  assert.equal(res.output.parts.trigger, 'Trigger')
})

test('P3-A11: auto_bind false creates no slot and returns empty guessed, unresolved, scaffolded', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const { figma, setNode } = makeVariantSet(graph, page, 'Popover', [
    'State=Default',
    'State=Hover',
  ])

  const res = await executeComponentMcpCommand(graph, figma, 'set_behaviour', {
    id: setNode.id,
    behaviour: { kind: 'popover' },
    auto_bind: false,
  })
  assert.deepEqual(res.output.guessed, [])
  assert.deepEqual(res.output.unresolved, [])
  assert.deepEqual(res.output.scaffolded, [])
  const slotDefs = graph.getNode(setNode.id).componentPropertyDefinitions.filter((p) => p.type === 'SLOT')
  assert.equal(slotDefs.length, 0)
})

test('P3-A12: unknown explicit part throws BEHAVIOUR_SLOT_UNKNOWN with existing message format', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const comp = graph.createNode('COMPONENT', page.id, { name: 'Popover', width: 100, height: 40 })
  const figma = new FigmaAPI(graph)

  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'set_behaviour', {
        id: comp.id,
        behaviour: { kind: 'popover', parts: { nope: 'x' } },
      }),
    /BEHAVIOUR_SLOT_UNKNOWN:.*no part "nope"/,
  )
})
