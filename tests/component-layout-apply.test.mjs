import assert from 'node:assert/strict'
import test from 'node:test'
import { SceneGraph } from '@open-pencil/scene-graph'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { executeComponentMcpCommand } from '../src/editor/components/mcp/handle.ts'

async function makeSet(graph, figma, page, name, x, y, w, h) {
  const c1 = graph.createNode('COMPONENT', page.id, { name: 'State=A', x, y, width: w, height: h })
  const c2 = graph.createNode('COMPONENT', page.id, { name: 'State=B', x: x + w + 10, y, width: w, height: h })
  const res = await executeComponentMcpCommand(graph, figma, 'combine_as_variants', {
    ids: [c1.id, c2.id],
    name,
  })
  return res.output.id
}

function snapshotNodes(graph) {
  return [...graph.getAllNodes()]
    .map((n) => ({
      id: n.id,
      type: n.type,
      name: n.name,
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
      parentId: n.parentId,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

function rectOverlap(a, b) {
  const xOverlap = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const yOverlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return xOverlap > 0 && yOverlap > 0 ? xOverlap * yOverlap : 0
}

function assertLayoutInvariants(graph, placed, { titleMode = 'name', sortMode = 'name', gapX = 0, gapY = 0 }) {
  // L4: placed x/y equal stored x/y
  for (const p of placed) {
    const n = graph.getNode(p.id)
    assert.ok(n)
    assert.equal(n.x, p.x)
    assert.equal(n.y, p.y)
  }

  // L1: no overlap between any two rects (sets + titles when titleMode === 'name')
  const rects = []
  for (const p of placed) {
    rects.push({ label: `set:${p.name}`, x: p.x, y: p.y, width: p.width, height: p.height })
    if (titleMode === 'name') {
      rects.push({
        label: `title:${p.name}`,
        x: p.x,
        y: p.y - 28,
        width: Math.max(120, p.width),
        height: 20,
      })
    }
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const area = rectOverlap(rects[i], rects[j])
      assert.equal(area, 0, `${rects[i].label} overlaps ${rects[j].label} (area=${area})`)
    }
  }

  // L2: x increases with col within each row; y increases with row within each col
  const byRow = new Map()
  const byCol = new Map()
  for (const p of placed) {
    if (!byRow.has(p.row)) byRow.set(p.row, [])
    byRow.get(p.row).push(p)
    if (!byCol.has(p.col)) byCol.set(p.col, [])
    byCol.get(p.col).push(p)
  }
  for (const rowItems of byRow.values()) {
    rowItems.sort((a, b) => a.col - b.col)
    for (let i = 1; i < rowItems.length; i++) {
      const prev = rowItems[i - 1]
      const curr = rowItems[i]
      assert.ok(curr.x > prev.x)
      const prevW = titleMode === 'name' ? Math.max(120, prev.width) : prev.width
      assert.ok(curr.x - (prev.x + prevW) >= gapX)
    }
  }
  for (const colItems of byCol.values()) {
    colItems.sort((a, b) => a.row - b.row)
    for (let i = 1; i < colItems.length; i++) {
      const prev = colItems[i - 1]
      const curr = colItems[i]
      assert.ok(curr.y > prev.y)
      const topGap = titleMode === 'name' ? 32 : 0
      assert.ok(curr.y - topGap - (prev.y + prev.height) >= gapY)
    }
  }

  // L3: sort order check for name sort
  if (sortMode === 'name') {
    const names = placed.map((p) => p.name)
    const sorted = [...names].sort((a, b) => a.localeCompare(b, 'en'))
    assert.deepEqual(names, sorted)
  }
}

test('T1, T2, T3, T4, T5, T11: apply matches dry run, preserves unrelated nodes, creates titles, idempotent', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)

  const bystander = graph.createNode('RECTANGLE', page.id, { name: 'Bystander', x: 900, y: 900, width: 50, height: 50 })
  const s1 = await makeSet(graph, figma, page, 'Alpha', 0, 0, 120, 60)
  const s2 = await makeSet(graph, figma, page, 'Beta', 0, 0, 300, 80)
  const s3 = await makeSet(graph, figma, page, 'Gamma', 0, 0, 100, 50)
  const setIds = new Set([s1, s2, s3])
  const childCountBefore = new Map([...setIds].map((id) => [id, graph.getNode(id).childIds.length]))
  const bystanderBefore = snapshotNodes(graph).find((n) => n.id === bystander.id)

  const dry = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
    page_id: page.id,
    columns: 2,
    gap_x: 80,
    gap_y: 100,
  })
  assert.equal(dry.output.applied, false)

  const apply = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
    page_id: page.id,
    columns: 2,
    gap_x: 80,
    gap_y: 100,
    dry_run: false,
    plan_token: dry.output.planToken,
  })
  assert.equal(apply.output.applied, true)

  // T11: apply vs dry run parity
  assert.equal(apply.output.page_id, dry.output.page_id)
  assert.equal(apply.output.columns, dry.output.columns)
  assert.equal(apply.output.rows, dry.output.rows)
  assert.deepEqual(apply.output.placed, dry.output.placed)

  // T1, T2, L1-L4
  assertLayoutInvariants(graph, apply.output.placed, { titleMode: 'name', sortMode: 'name', gapX: 80, gapY: 100 })

  // T3: bystander & child counts unchanged
  const bystanderAfter = snapshotNodes(graph).find((n) => n.id === bystander.id)
  assert.deepEqual(bystanderAfter, bystanderBefore)
  for (const id of setIds) {
    assert.equal(graph.getNode(id).childIds.length, childCountBefore.get(id))
  }

  // T4: title TEXT nodes created at exact positions
  for (const p of apply.output.placed) {
    const titles = graph.getChildren(page.id).filter((n) => n.type === 'TEXT' && n.name === `${p.name} / title`)
    assert.equal(titles.length, 1)
    assert.equal(titles[0].text, p.name)
    assert.equal(titles[0].x, p.x)
    assert.equal(titles[0].y, p.y - 28)
  }

  // T5: idempotent re-run creates no duplicate titles
  const dry2 = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
    page_id: page.id,
    columns: 2,
    gap_x: 80,
    gap_y: 100,
  })
  const apply2 = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
    page_id: page.id,
    columns: 2,
    gap_x: 80,
    gap_y: 100,
    dry_run: false,
    plan_token: dry2.output.planToken,
  })
  assert.deepEqual(apply2.output.placed, apply.output.placed)
  const allTitles = graph.getChildren(page.id).filter((n) => n.type === 'TEXT' && n.name.endsWith(' / title'))
  assert.equal(allTitles.length, 3)
  assertLayoutInvariants(graph, apply2.output.placed, { titleMode: 'name', sortMode: 'name', gapX: 80, gapY: 100 })
})

test('T6: moving a set after dry run causes apply to fail with PLAN_STALE and no write', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)
  const s1 = await makeSet(graph, figma, page, 'Alpha', 0, 0, 120, 60)
  await makeSet(graph, figma, page, 'Beta', 200, 0, 120, 60)

  const dry = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', { page_id: page.id })
  graph.updateNode(s1, { x: 42 })
  const before = snapshotNodes(graph)

  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
        page_id: page.id,
        dry_run: false,
        plan_token: dry.output.planToken,
      }),
    /PLAN_STALE/,
  )
  assert.deepEqual(snapshotNodes(graph), before)
})

test('T7: title none creates no TEXT nodes and places row 0 at startY', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)
  await makeSet(graph, figma, page, 'Alpha', 10, 20, 120, 60)
  await makeSet(graph, figma, page, 'Beta', 30, 50, 120, 60)

  const applied = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
    page_id: page.id,
    columns: 2,
    gap_x: 40,
    gap_y: 40,
    title: 'none',
    dry_run: false,
  })
  const titles = graph.getChildren(page.id).filter((n) => n.type === 'TEXT')
  assert.equal(titles.length, 0)
  assert.equal(applied.output.placed[0].y, 20)
  assert.equal(applied.output.placed[1].y, 20)
  assertLayoutInvariants(graph, applied.output.placed, { titleMode: 'none', sortMode: 'name', gapX: 40, gapY: 40 })
})

test('T8: column-width regression with narrow set (40px) next to wide set (300px) and gap_x 0', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)
  const narrow = await makeSet(graph, figma, page, 'Alpha', 0, 0, 40, 40)
  const wide = await makeSet(graph, figma, page, 'Beta', 0, 0, 300, 80)

  const applied = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
    page_id: page.id,
    columns: 2,
    gap_x: 0,
    gap_y: 0,
    title: 'name',
    dry_run: false,
  })
  const p0 = applied.output.placed.find((p) => p.id === narrow)
  const p1 = applied.output.placed.find((p) => p.id === wide)
  // On base 7d147b1, p1.x - p0.x is 40 (overlap with 120px title). With the fix, it must be >= 120.
  assert.ok(p1.x - p0.x >= 120, `expected col 0 width >= 120, got ${p1.x - p0.x}`)
  assertLayoutInvariants(graph, applied.output.placed, { titleMode: 'name', sortMode: 'name', gapX: 0, gapY: 0 })
})

test('T9: ids spanning two pages throws INVALID_ARGUMENT with no write', async () => {
  const graph = new SceneGraph()
  const p1 = graph.getPages()[0]
  const p2 = graph.addPage('Page 2')
  const figma = new FigmaAPI(graph)
  const s1 = await makeSet(graph, figma, p1, 'Alpha', 0, 0, 120, 60)
  const s2 = await makeSet(graph, figma, p2, 'Beta', 0, 0, 120, 60)
  const before = snapshotNodes(graph)

  await assert.rejects(
    () =>
      executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
        ids: [s1, s2],
        dry_run: false,
      }),
    /INVALID_ARGUMENT: layout_component_sets ids must be on one page/,
  )
  assert.deepEqual(snapshotNodes(graph), before)
})

test('T10: zero COMPONENT_SETs returns applied false, rows 0, placed []', async () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)

  const res = await executeComponentMcpCommand(graph, figma, 'layout_component_sets', {
    page_id: page.id,
    dry_run: false,
  })
  assert.equal(res.output.applied, false)
  assert.equal(res.output.rows, 0)
  assert.deepEqual(res.output.placed, [])
  assert.equal(res.mutates, false)
})
