import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneGraph } from '@open-pencil/scene-graph'
import { BEHAVIOUR_KINDS, behaviourContract } from '@open-pencil/scene-graph/behaviours'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { executeComponentMcpCommand } from '../src/editor/components/mcp/handle.ts'

test('combine_as_variants supports optional name, default regression, blank name error, and parent mismatch', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const page2 = graph.addPage('Other')
  const figma = new FigmaAPI(graph)

  const a = graph.createNode('COMPONENT', page.id, { name: 'Variant=Primary, State=Default', width: 80, height: 32 })
  const b = graph.createNode('COMPONENT', page.id, { name: 'Variant=Secondary, State=Default', width: 80, height: 32 })
  const c = graph.createNode('COMPONENT', page2.id, { name: 'Other', width: 80, height: 32 })

  await assert.rejects(
    () => executeComponentMcpCommand(graph, figma, 'combine_as_variants', { ids: [a.id, b.id], name: '   ' }),
    /INVALID_ARGUMENT/,
  )
  await assert.rejects(
    () => executeComponentMcpCommand(graph, figma, 'combine_as_variants', { ids: [a.id, c.id] }),
    /WRONG_NODE_TYPE.*share a parent/,
  )

  const combined = await executeComponentMcpCommand(graph, figma, 'combine_as_variants', {
    ids: [a.id, b.id],
    name: 'Button',
  })
  assert.equal(combined.output.name, 'Button')
  assert.equal(graph.getNode(combined.output.id)?.name, 'Button')
  assert.ok(combined.output.variantAxes.Variant)
})

test('replace_matching_with_instance dry run, plan token check, swap preserves IDs, atomic precheck, limit, create mode refusal', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)

  const oldBar = graph.createNode('COMPONENT', page.id, { name: 'TopBar Old', width: 320, height: 56 })
  const newBar = graph.createNode('COMPONENT', page.id, { name: 'TopBar New', width: 320, height: 56 })
  const inst1 = graph.createInstance(oldBar.id, page.id, { x: 0, y: 0 })
  const inst2 = graph.createInstance(oldBar.id, page.id, { x: 0, y: 80 })
  const rawFrame = graph.createNode('FRAME', page.id, { name: 'Raw Frame', width: 320, height: 56 })

  // create mode refused cleanly pending Spec 58
  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'replace_matching_with_instance', {
        component_id: newBar.id,
        match_ids: [rawFrame.id],
        mode: 'create',
      }),
    /INVALID_ARGUMENT.*Spec 58/,
  )

  // limit > 500 refused
  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'replace_matching_with_instance', {
        component_id: newBar.id,
        match_ids: [inst1.id],
        limit: 501,
      }),
    /INVALID_ARGUMENT/,
  )

  // atomic precheck refuses mixed INSTANCE + FRAME
  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'replace_matching_with_instance', {
        component_id: newBar.id,
        match_ids: [inst1.id, rawFrame.id],
        dry_run: false,
      }),
    /PARTIAL_BLOCKED/,
  )
  assert.equal(graph.getNode(inst1.id)?.componentId, oldBar.id)

  // limit truncation reports totalMatched, truncated, and limit (GAP-3)
  const limited = await executeComponentMcpCommand(graph, figma, 'replace_matching_with_instance', {
    component_id: newBar.id,
    match_component_id: oldBar.id,
    limit: 1,
  })
  assert.equal(limited.output.matchedCount, 1)
  assert.equal(limited.output.totalMatched, 2)
  assert.equal(limited.output.truncated, true)
  assert.equal(limited.output.limit, 1)

  // dry run returns planToken and changes nothing
  const dry = await executeComponentMcpCommand(graph, figma, 'replace_matching_with_instance', {
    component_id: newBar.id,
    match_component_id: oldBar.id,
  })
  assert.equal(dry.mutates, false)
  assert.equal(dry.output.matchedCount, 2)
  assert.equal(dry.output.totalMatched, 2)
  assert.equal(dry.output.truncated, false)
  assert.equal(dry.output.limit, 500)
  assert.deepEqual(dry.output.wireRemaps, [])
  assert.equal(graph.getNode(inst1.id)?.componentId, oldBar.id)

  // apply with stale token fails
  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'replace_matching_with_instance', {
        component_id: newBar.id,
        match_component_id: oldBar.id,
        dry_run: false,
        plan_token: 'bad-token',
      }),
    /PLAN_STALE/,
  )

  // apply with valid token keeps exact instance IDs
  const applied = await executeComponentMcpCommand(graph, figma, 'replace_matching_with_instance', {
    component_id: newBar.id,
    match_component_id: oldBar.id,
    dry_run: false,
    plan_token: dry.output.planToken,
  })
  assert.equal(applied.mutates, true)
  assert.equal(applied.output.replacedCount, 2)
  assert.equal(graph.getNode(inst1.id)?.componentId, newBar.id)
  assert.equal(graph.getNode(inst2.id)?.componentId, newBar.id)
})

test('get_behaviour kind descriptions match behaviourContract and set_behaviour suggests unknown IDs', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)

  const kindsRes = await executeComponentMcpCommand(graph, figma, 'get_behaviour', {})
  assert.equal(kindsRes.output.kinds.length, BEHAVIOUR_KINDS.length)
  for (const entry of kindsRes.output.kinds) {
    const contract = behaviourContract(entry.kind)
    assert.deepEqual(
      entry.values.map((v) => v.id),
      contract.values.map((v) => v.id),
    )
    assert.deepEqual(
      entry.parts.map((p) => p.id),
      contract.parts.map((p) => p.id),
    )
  }

  const toggle = graph.createNode('COMPONENT', page.id, { name: 'Toggle' })
  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'set_behaviour', {
        id: toggle.id,
        behaviour: { kind: 'toggle', values: { val: 'Active' } },
      }),
    /BEHAVIOUR_VALUE_UNKNOWN.*did you mean "value"/,
  )
  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'set_behaviour', {
        id: toggle.id,
        behaviour: { kind: 'toggle', parts: { thumb: 'Thumb' } },
      }),
    /BEHAVIOUR_SLOT_UNKNOWN/,
  )
})

test('add_variant, rename_variant, and set_variant_properties work on component sets and instances', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)

  const v1 = graph.createNode('COMPONENT', page.id, { name: 'Size=Small, State=Default', width: 60, height: 28 })
  const v2 = graph.createNode('COMPONENT', page.id, { name: 'Size=Large, State=Default', width: 100, height: 40 })
  const combined = await executeComponentMcpCommand(graph, figma, 'combine_as_variants', {
    ids: [v1.id, v2.id],
    name: 'Tag',
  })
  const setId = combined.output.id

  // Duplicate returns alreadyExists: true
  const dup = await executeComponentMcpCommand(graph, figma, 'add_variant', {
    set_id: setId,
    values: { Size: 'Small', State: 'Default' },
  })
  assert.equal(dup.output.alreadyExists, true)
  assert.equal(dup.output.id, v1.id)

  // New combination adds variant
  const added = await executeComponentMcpCommand(graph, figma, 'add_variant', {
    set_id: setId,
    values: { Size: 'Small', State: 'Hover' },
  })
  assert.equal(added.output.alreadyExists, false)
  assert.equal(graph.getNode(setId)?.childIds.length, 3)

  // Invalid rename (missing axis) refused
  await assert.rejects(
    () => executeComponentMcpCommand(graph, figma, 'rename_variant', { id: added.output.id, name: 'OnlySmall' }),
    /INVALID_ARGUMENT/,
  )

  // Valid rename updates values
  const renamed = await executeComponentMcpCommand(graph, figma, 'rename_variant', {
    id: added.output.id,
    name: 'Size=Medium, State=Hover',
  })
  assert.equal(renamed.output.values.Size, 'Medium')

  // Instance variant switch
  const inst = graph.createInstance(v1.id, page.id)
  const switched = await executeComponentMcpCommand(graph, figma, 'set_variant_properties', {
    id: inst.id,
    values: { Size: 'Large' },
  })
  assert.equal(switched.output.componentId, v2.id)
})

test('layout_component_sets places sets in disjoint grid with title text nodes and preserves IDs', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)

  const makeSet = (name, x, y, w, h) => {
    const c1 = graph.createNode('COMPONENT', page.id, { name: 'State=A', x, y, width: w, height: h })
    const c2 = graph.createNode('COMPONENT', page.id, { name: 'State=B', x: x + w + 10, y, width: w, height: h })
    return executeComponentMcpCommand(graph, figma, 'combine_as_variants', { ids: [c1.id, c2.id], name })
  }

  const s1 = (await makeSet('Alpha', 0, 0, 120, 60)).output.id
  const s2 = (await makeSet('Beta', 0, 0, 300, 80)).output.id
  const s3 = (await makeSet('Gamma', 0, 0, 100, 50)).output.id

  const dry = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
    page_id: page.id,
    columns: 2,
    gap_x: 80,
    gap_y: 100,
  })
  assert.equal(dry.mutates, false)
  assert.equal(dry.output.rows, 2)

  const applied = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
    page_id: page.id,
    columns: 2,
    gap_x: 80,
    gap_y: 100,
    dry_run: false,
    plan_token: dry.output.planToken,
  })
  assert.equal(applied.mutates, true)
  const boxes = [s1, s2, s3].map((id) => {
    const n = graph.getNode(id)
    assert.ok(n)
    return { x1: n.x, y1: n.y, x2: n.x + n.width, y2: n.y + n.height }
  })
  // Pairwise non-overlapping
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]
      const b = boxes[j]
      const overlaps = a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1
      assert.equal(overlaps, false, `sets ${i} and ${j} overlap`)
    }
  }
  // Title nodes created
  const titles = graph.getChildren(page.id).filter((n) => n.type === 'TEXT' && n.name.endsWith(' / title'))
  assert.equal(titles.length, 3)
})
