import test from 'node:test'
import assert from 'node:assert/strict'
import { createDocumentGraph } from '@open-pencil/core'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { setTextMeasurer, getTextMeasurer } from '@open-pencil/core/layout'
import { ALL_TOOLS } from '@open-pencil/core/tools'
import {
  ANALYZE_SPACING_SCHEMA,
  BATCH_UPDATE_SCHEMA,
  executeSpec62Command,
  FIND_NODES_SCHEMA,
  GET_NODE_SCHEMA,
  installSpec62ToolPatches,
  normalizeHexToSolidPaint,
  SPEC62_MCP_TOOLS,
} from '../src/stdio/spec62/index.ts'
import { executeTokensTool } from '../src/editor/tokens/mcp/handle.ts'

// Deterministic fake measurer for R1 unit tests so bounds recompute is exact without system fonts.
function withFakeMeasurer(fn) {
  const prev = getTextMeasurer()
  setTextMeasurer((node, wrapWidth) => {
    const text = node.text ?? ''
    const fontSize = node.fontSize ?? 16
    const charW = fontSize * 0.6
    const lineH = fontSize * 1.2
    const rawLines = text.split('\n')
    const widths = rawLines.map((line) => Math.round(line.length * charW * 100) / 100)
    const maxW = widths.length ? Math.max(...widths) : 0
    if (wrapWidth !== undefined && wrapWidth > 0 && node.textAutoResize === 'HEIGHT') {
      const wrappedLines = rawLines.reduce((sum, line) => {
        const w = line.length * charW
        return sum + Math.max(1, Math.ceil(w / wrapWidth))
      }, 0)
      return { width: wrapWidth, height: Math.round(wrappedLines * lineH * 100) / 100 }
    }
    return { width: maxW, height: Math.round(rawLines.length * lineH * 100) / 100 }
  })
  return Promise.resolve()
    .then(fn)
    .finally(() => setTextMeasurer(prev ?? null))
}

// --- R1: Text bounds recompute ---

test('R1 A1.1-A1.5: update_node and batch_update recompute text bounds by textAutoResize mode', async () => {
  await withFakeMeasurer(async () => {
    installSpec62ToolPatches()
    const graph = createDocumentGraph()
    const page = graph.getPages()[0]
    const figma = new FigmaAPI(graph)
    const updateTool = ALL_TOOLS.find((t) => t.name === 'update_node')
    assert.ok(updateTool)

    // A1.1: WIDTH_AND_HEIGHT grows width on update_node
    const t1 = graph.createNode('TEXT', page.id, {
      name: 'Title',
      text: 'B',
      fontSize: 16,
      width: 56,
      height: 20,
      textAutoResize: 'WIDTH_AND_HEIGHT',
    })
    const res1 = await updateTool.execute(figma, { id: t1.id, text: 'LIVE EDIT 42' })
    assert.ok(res1.width > 56, `expected width > 56, got ${res1.width}`)
    const get1 = await executeSpec62Command(figma, 'get_node', { id: t1.id })
    assert.equal(get1.width, res1.width)
    assert.equal(get1.height, res1.height)

    // A1.2: revert text -> width shrinks back deterministically
    const res1Revert = await updateTool.execute(figma, { id: t1.id, text: 'B' })
    assert.ok(res1Revert.width < res1.width)
    const get1Revert = await executeSpec62Command(figma, 'get_node', { id: t1.id })
    assert.equal(get1Revert.width, res1Revert.width)

    // Empty string edge case: no error, response matches get_node
    const resEmpty = await updateTool.execute(figma, { id: t1.id, text: '' })
    const getEmpty = await executeSpec62Command(figma, 'get_node', { id: t1.id })
    assert.equal(resEmpty.width, getEmpty.width)
    assert.equal(resEmpty.height, getEmpty.height)

    // A1.3: batch_update recomputes text bounds identically
    const t2 = graph.createNode('TEXT', page.id, {
      name: 'BatchTitle',
      text: 'B',
      fontSize: 16,
      width: 56,
      height: 20,
      textAutoResize: 'WIDTH_AND_HEIGHT',
    })
    const batchRes = await executeSpec62Command(figma, 'batch_update', {
      operations: JSON.stringify([{ id: t2.id, props: { text: 'LIVE EDIT 42' } }]),
    })
    assert.equal(batchRes.ok, true)
    assert.equal(batchRes.results[0].width, res1.width)
    const get2 = await executeSpec62Command(figma, 'get_node', { id: t2.id })
    assert.equal(get2.width, batchRes.results[0].width)

    // A1.4: NONE keeps width 56 unchanged
    const tNone = graph.createNode('TEXT', page.id, {
      name: 'Fixed',
      text: 'B',
      fontSize: 16,
      width: 56,
      height: 20,
      textAutoResize: 'NONE',
    })
    const resNone = await updateTool.execute(figma, { id: tNone.id, text: 'LIVE EDIT 42' })
    assert.equal(resNone.width, 56)
    assert.equal(graph.getNode(tNone.id).width, 56)

    // A1.5: HEIGHT keeps width 56, grows height for two-line text
    const tHeight = graph.createNode('TEXT', page.id, {
      name: 'Wrap',
      text: 'B',
      fontSize: 16,
      width: 56,
      height: 20,
      textAutoResize: 'HEIGHT',
    })
    const resHeight = await updateTool.execute(figma, { id: tHeight.id, text: 'Line 1\nLine 2' })
    assert.equal(resHeight.width, 56)
    assert.ok(resHeight.height > 20)
    const getHeight = await executeSpec62Command(figma, 'get_node', { id: tHeight.id })
    assert.equal(getHeight.height, resHeight.height)
  })
})

// --- R2: batch_update unification ---

test('R2 A2.1-A2.5: hex fill normalization and validation', async () => {
  const red = normalizeHexToSolidPaint('#FF0000')
  assert.deepEqual(red, {
    type: 'SOLID',
    visible: true,
    opacity: 1,
    blendMode: 'NORMAL',
    color: { r: 1, g: 0, b: 0, a: 1 },
  })
  const greenAlpha = normalizeHexToSolidPaint('#00FF0080')
  assert.equal(greenAlpha.color.g, 1)
  assert.equal(greenAlpha.color.a, 128 / 255)

  const frame = { id: '1:1', type: 'FRAME', fills: [] }
  const figma = { getNodeById: (id) => (id === '1:1' ? frame : null) }

  // A2.1
  const r1 = await executeSpec62Command(figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:1', props: { fills: '#FF0000' } }]),
  })
  assert.equal(r1.ok, true)
  assert.deepEqual(frame.fills, [red])

  // A2.3
  const r3 = await executeSpec62Command(figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:1', props: { fills: [] } }]),
  })
  assert.equal(r3.ok, true)
  assert.deepEqual(frame.fills, [])

  // A2.4
  const r4 = await executeSpec62Command(figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:1', props: { fills: ['#FFF'] } }]),
  })
  assert.equal(r4.ok, true)
  assert.deepEqual(frame.fills[0].color, { r: 1, g: 1, b: 1, a: 1 })

  // A2.5: invalid hex
  const r5 = await executeSpec62Command(figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:1', props: { fills: '#GG0000' } }]),
  })
  assert.equal(r5.ok, false)
  assert.equal(r5.code, 'INVALID_ARGUMENT')
  assert.equal(r5.applied, 0)
  assert.match(r5.error, /op 0.*fills/i)
})

test('R2 A2.6-A2.13: font validation, optional family, unknown props, native array rejection, and alias parity', async () => {
  const makeFigma = () => {
    const text = {
      id: '1:2',
      type: 'TEXT',
      characters: 'Hi',
      fontName: { family: 'Roboto', style: 'Medium' },
      fontSize: 12,
      fontWeight: 400,
    }
    const frame = { id: '1:1', type: 'FRAME', fills: [], layoutSizingHorizontal: 'FIXED' }
    const map = new Map([
      ['1:1', frame],
      ['1:2', text],
    ])
    return {
      text,
      frame,
      figma: {
        getNodeById: (id) => map.get(id) ?? null,
        loadFontAsync: async (font) => {
          if (font.family === 'MissingFont') throw new Error('not installed')
        },
      },
    }
  }

  // A2.6: font without family keeps existing fontName
  const env6 = makeFigma()
  const r6 = await executeSpec62Command(env6.figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:2', props: { font: { size: 20, weight: 700 } } }]),
  })
  assert.equal(r6.ok, true)
  assert.equal(env6.text.fontSize, 20)
  assert.equal(env6.text.fontWeight, 700)
  assert.deepEqual(env6.text.fontName, { family: 'Roboto', style: 'Medium' })

  // A2.7: family only defaults style to Regular
  const env7 = makeFigma()
  const r7 = await executeSpec62Command(env7.figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:2', props: { font: { family: 'Inter' } } }]),
  })
  assert.equal(r7.ok, true)
  assert.deepEqual(env7.text.fontName, { family: 'Inter', style: 'Regular' })

  // A2.8: empty font {}
  const r8 = await executeSpec62Command(makeFigma().figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:2', props: { font: {} } }]),
  })
  assert.equal(r8.ok, false)
  assert.equal(r8.code, 'INVALID_ARGUMENT')

  // A2.9: size out of range
  const r9 = await executeSpec62Command(makeFigma().figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:2', props: { font: { size: 0 } } }]),
  })
  assert.equal(r9.ok, false)
  assert.equal(r9.code, 'INVALID_ARGUMENT')

  // A2.10: invalid weight 450
  const r10 = await executeSpec62Command(makeFigma().figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:2', props: { font: { weight: 450 } } }]),
  })
  assert.equal(r10.ok, false)
  assert.equal(r10.code, 'INVALID_ARGUMENT')

  // A2.11: font on FRAME
  const r11 = await executeSpec62Command(makeFigma().figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:1', props: { font: { size: 14 } } }]),
  })
  assert.equal(r11.ok, false)
  assert.equal(r11.code, 'INVALID_ARGUMENT')

  // UNKNOWN_PROP
  const rUnk = await executeSpec62Command(makeFigma().figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:1', props: { bogus_prop: 1 } }]),
  })
  assert.equal(rUnk.ok, false)
  assert.equal(rUnk.code, 'UNKNOWN_PROP')

  // Native array rejected at operations
  const rArr = await executeSpec62Command(makeFigma().figma, 'batch_update', {
    operations: [{ id: '1:1', props: {} }],
  })
  assert.equal(rArr.ok, false)
  assert.equal(rArr.code, 'INVALID_ARGUMENT')
  assert.equal(rArr.field, 'operations')

  // FONT_LOAD_FAILED
  const envFont = makeFigma()
  const rFontFail = await executeSpec62Command(envFont.figma, 'batch_update', {
    operations: JSON.stringify([{ id: '1:2', props: { font: { family: 'MissingFont' } } }]),
  })
  assert.equal(rFontFail.ok, false)
  assert.equal(rFontFail.code, 'FONT_LOAD_FAILED')
  assert.deepEqual(envFont.text.fontName, { family: 'Roboto', style: 'Medium' })

  // A2.12 + A2.13: combined op & byte-identical alias
  const args = { operations: JSON.stringify([{ id: '1:2', props: { sizing_horizontal: 'FILL', fills: '#FF0000', font: { size: 14 } } }]) }
  const primary = await executeSpec62Command(makeFigma().figma, 'batch_update', args)
  const alias = await executeSpec62Command(makeFigma().figma, 'spec62_batch_update', args)
  assert.deepEqual(primary, alias)
})

// --- R3: get_node strokeWeight ---

test('R3 A3.1-A3.6: get_node and spec62_get_node accept strokeWeight and stroke_weight', async () => {
  const rect = { id: '1:1', name: 'R', type: 'RECTANGLE', strokeWeight: 3, parent: null }
  const group = { id: '1:2', name: 'G', type: 'GROUP', parent: null }
  const map = new Map([
    ['1:1', rect],
    ['1:2', group],
  ])
  const figma = { getNodeById: (id) => map.get(id) ?? null }

  const r1 = await executeSpec62Command(figma, 'get_node', { id: '1:1', fields: ['strokeWeight'] })
  const r2 = await executeSpec62Command(figma, 'get_node', { id: '1:1', fields: ['stroke_weight'] })
  const r3 = await executeSpec62Command(figma, 'get_node', { id: '1:1', fields: ['strokeWeight', 'stroke_weight'] })
  const rAlias = await executeSpec62Command(figma, 'spec62_get_node', { id: '1:1', fields: ['strokeWeight'] })
  assert.equal(r1.strokeWeight, 3)
  assert.deepEqual(r1, r2)
  assert.deepEqual(r1, r3)
  assert.deepEqual(r1, rAlias)

  const r4 = await executeSpec62Command(figma, 'get_node', { id: '1:2', fields: ['strokeWeight'] })
  assert.equal(r4.strokeWeight, null)

  const r5 = await executeSpec62Command(figma, 'get_node', { id: '1:1', fields: ['nope'] })
  assert.equal(r5.ok, false)
  assert.equal(r5.code, 'UNKNOWN_FIELD')
  assert.match(r5.error, /strokeWeight/)
})

// --- R4: find_nodes unification ---

test('R4 A4.1-A4.12: find_nodes matches spec62_find_nodes with glob, paging, clamping, and type check', async () => {
  const page = { id: '0:0', name: 'Page 1', type: 'PAGE', parent: null, children: [] }
  const n1 = { id: '1:1', name: 'Top bar', type: 'FRAME', parent: page, children: [] }
  const n2 = { id: '1:2', name: 'Main Top bar 2', type: 'TEXT', parent: n1, children: [] }
  const n3 = { id: '1:3', name: 'top BAR', type: 'FRAME', parent: page, children: [] }
  const n4 = { id: '1:4', name: 'Topbar', type: 'FRAME', parent: page, children: [] }
  const n5 = { id: '1:5', name: 'Top bar X', type: 'RECTANGLE', parent: page, children: [] }
  const n6 = { id: '1:6', name: 'Top bar Y', type: 'RECTANGLE', parent: page, children: [] }
  n1.children = [n2]
  page.children = [n1, n3, n4, n5, n6]
  const map = new Map([page, n1, n2, n3, n4, n5, n6].map((n) => [n.id, n]))
  const figma = { currentPage: page, getNodeById: (id) => map.get(id) ?? null }

  const p = await executeSpec62Command(figma, 'find_nodes', { name: '*Top bar*' })
  const a = await executeSpec62Command(figma, 'spec62_find_nodes', { name: '*Top bar*' })
  assert.deepEqual(p, a)
  assert.equal(p.total, 5)
  assert.equal(p.count, 5)
  assert.equal(p.matches.length, 5)
  assert.equal(p.matches.some((m) => m.name === 'Topbar'), false)

  const page1 = await executeSpec62Command(figma, 'find_nodes', { name: '*Top bar*', limit: 2, offset: 0 })
  assert.equal(page1.returned, 2)
  assert.equal(page1.truncated, true)
  assert.equal(page1.nextOffset, 2)

  const page3 = await executeSpec62Command(figma, 'find_nodes', { name: '*Top bar*', limit: 2, offset: 4 })
  assert.equal(page3.returned, 1)
  assert.equal(page3.truncated, false)
  assert.equal(page3.nextOffset, null)

  const oob = await executeSpec62Command(figma, 'find_nodes', { name: '*Top bar*', offset: 99 })
  assert.equal(oob.returned, 0)
  assert.equal(oob.nextOffset, null)
  assert.equal(oob.total, 5)

  // Clamping limit 0 -> 1
  const clamped = await executeSpec62Command(figma, 'find_nodes', { name: '*Top bar*', limit: 0 })
  assert.equal(clamped.returned, 1)

  // Exact & ? glob
  const exact = await executeSpec62Command(figma, 'find_nodes', { name: 'top bar', name_match: 'exact' })
  assert.equal(exact.total, 2)
  const qmark = await executeSpec62Command(figma, 'find_nodes', { name: 'Top?bar' })
  assert.equal(qmark.total, 2)

  // Invalid type
  const badType = await executeSpec62Command(figma, 'find_nodes', { type: 'NOT_A_TYPE' })
  assert.equal(badType.ok, false)
  assert.equal(badType.code, 'INVALID_ARGUMENT')

  // Conflict & missing root
  const conflict = await executeSpec62Command(figma, 'find_nodes', { root_id: '1:1', parent_id: '1:1' })
  assert.equal(conflict.code, 'CONFLICTING_ARGUMENTS')
  const missing = await executeSpec62Command(figma, 'find_nodes', { root_id: '9:9' })
  assert.equal(missing.code, 'NODE_NOT_FOUND')
})

// --- R5: analyze_spacing unification ---

test('R5 A5.1-A5.8: analyze_spacing uses id=single node, root_id=subtree, Spec 66 R3 shape, and alias parity', async () => {
  const graph = createDocumentGraph()
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)
  const col = figma.variables.createVariableCollection('Tokens')
  const spaceVar = figma.variables.createVariable('space/16', col, 'FLOAT')
  spaceVar.setValueForMode(col.defaultModeId, 16)
  const root = graph.createNode('FRAME', page.id, {
    name: 'Root',
    layoutMode: 'VERTICAL',
    itemSpacing: 16,
    cornerRadius: 8,
  })
  const child = graph.createNode('FRAME', root.id, {
    name: 'Child',
    layoutMode: 'HORIZONTAL',
    itemSpacing: 12,
    cornerRadius: 4,
  })
  const sibling = graph.createNode('FRAME', page.id, {
    name: 'Sibling',
    layoutMode: 'VERTICAL',
    itemSpacing: 24,
  })
  figma.getNodeById(root.id).setBoundVariable('itemSpacing', spaceVar)

  // A5.1 + A5.2: root_id covers subtree
  const subPrimary = await executeSpec62Command(figma, 'analyze_spacing', { root_id: root.id })
  const subAlias = await executeSpec62Command(figma, 'spec62_analyze_spacing', { root_id: root.id })
  assert.deepEqual(subPrimary, subAlias)
  assert.equal(subPrimary.scope.id, root.id)
  assert.deepEqual(subPrimary.spacing.values, [12, 16])
  assert.equal(subPrimary.spacing.bound, 1)
  assert.equal(subPrimary.spacing.unbound, 1)
  assert.equal(subPrimary.spacing.coverage_pct, 50)
  assert.deepEqual(subPrimary.radii.values, [4, 8])
  assert.equal(subPrimary.radii.coverage_pct, 0)
  assert.equal(subPrimary.numeric_variable_binding.bound, 1)

  // A5.3: id covers single node only
  const single = await executeSpec62Command(figma, 'analyze_spacing', { id: root.id })
  assert.equal(single.totalNodes, 1)
  assert.deepEqual(single.spacing.values, [16])

  // A5.4: id inside root_id succeeds
  const nested = await executeSpec62Command(figma, 'analyze_spacing', { id: child.id, root_id: root.id })
  assert.equal(nested.totalNodes, 1)
  assert.deepEqual(nested.spacing.values, [12])

  // A5.5: sibling outside root_id -> SCOPE_MISMATCH
  const mismatch = await executeSpec62Command(figma, 'analyze_spacing', { id: sibling.id, root_id: root.id })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.code, 'SCOPE_MISMATCH')

  // A5.6: grid vs gridSize
  const sameGrid = await executeSpec62Command(figma, 'analyze_spacing', { grid: 4, gridSize: 4 })
  assert.equal(sameGrid.grid, 4)
  const diffGrid = await executeSpec62Command(figma, 'analyze_spacing', { grid: 4, gridSize: 8 })
  assert.equal(diffGrid.ok, false)
  assert.equal(diffGrid.code, 'INVALID_ARGUMENT')

  // A5.8: unknown id
  const missing = await executeSpec62Command(figma, 'analyze_spacing', { id: 'does-not-exist' })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'NODE_NOT_FOUND')
})

// --- R6: Alias policy ---

test('R6: spec62_* aliases share exact schema object references and deprecated prefix', () => {
  const expected = {
    spec62_batch_update: ['batch_update', BATCH_UPDATE_SCHEMA],
    spec62_find_nodes: ['find_nodes', FIND_NODES_SCHEMA],
    spec62_get_node: ['get_node', GET_NODE_SCHEMA],
    spec62_analyze_spacing: ['analyze_spacing', ANALYZE_SPACING_SCHEMA],
  }
  for (const [aliasName, [primaryName, schemaRef]] of Object.entries(expected)) {
    const def = SPEC62_MCP_TOOLS.find((t) => t.name === aliasName)
    assert.ok(def, `missing alias ${aliasName}`)
    assert.equal(def.schema, schemaRef, `${aliasName} must share exact schema object`)
    assert.ok(
      def.description.startsWith(`Deprecated alias of ${primaryName}. Identical behavior.`),
      `${aliasName} description must start with deprecation prefix`,
    )
  }
})

test('R5: fractional spacing and radii are rounded to 2 decimals on the primary and alias routes', async () => {
  const graph = createDocumentGraph('design', 'light')
  const page = graph.getPages()[0]
  graph.createNode('FRAME', page.id, {
    layoutMode: 'HORIZONTAL',
    layoutWrap: 'WRAP',
    itemSpacing: 3.5999999046325684,
    counterAxisSpacing: 7.123456,
    paddingTop: 10.006,
    paddingLeft: 10.0099,
    cornerRadius: 4.4444,
  })
  const figma = new FigmaAPI(graph)

  const primary = await executeTokensTool(graph, figma, 'analyze_spacing', {}, { pageId: page.id })
  const alias = await executeSpec62Command(figma, 'spec62_analyze_spacing', {}, { graph })

  for (const result of [primary, alias]) {
    assert.deepEqual(result.gaps.map((g) => g.value).sort(), [3.6, 7.12])
    assert.deepEqual(result.paddings.map((p) => [p.value, p.count]), [[10.01, 2]])
    assert.deepEqual(result.spacing.values, [3.6, 7.12, 10.01])
    assert.deepEqual(result.radii.values, [4.44])
  }
})
