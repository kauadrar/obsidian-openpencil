import test from 'node:test'
import assert from 'node:assert/strict'
import { createDocumentGraph } from '@open-pencil/core'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import { allowedVariableTypesForField } from '../src/editor/tokens/mcp/bind.ts'
import { executeTokensTool } from '../src/editor/tokens/mcp/handle.ts'
import { TOKENS_MCP_TOOLS, ENHANCED_CORE_TOKEN_TOOLS } from '../src/editor/tokens/mcp/tools.ts'
import {
  ENHANCED_SELECTION_TOOLS,
  MAX_SELECTION_IDS,
  SELECTION_MCP_TOOLS,
  selectionResponse,
  validateSelectionIds,
} from '../src/editor/tokens/mcp/selection.ts'
import { executeSpec62Command, SPEC62_MCP_TOOLS } from '../src/stdio/spec62/tools.ts'

function makeEnv() {
  const graph = createDocumentGraph('spec66', 'light')
  const page = graph.getPages()[0]
  const figma = new FigmaAPI(graph)
  const run = (cmd, args = {}, ctx = {}) =>
    executeTokensTool(graph, figma, cmd, args, { pageId: page.id, ...ctx })
  return { graph, page, figma, run }
}

// ── R1: batch_bind_variables structured rejection ───────────────────────────

test('AC-66-01/03/04: batch_bind_variables rejects atomically with exact error shape', async () => {
  const { run, graph, page } = makeEnv()
  const col = await run('create_collection', { name: 'Tokens', modes: ['Default'] })
  const radVar = await run('create_variable', { name: 'r/8', type: 'FLOAT', collection_id: col.id, value: '8' })
  const n1 = graph.createNode('RECTANGLE', page.id, { name: 'A', width: 20, height: 20 })
  const n2 = graph.createNode('RECTANGLE', page.id, { name: 'B', width: 20, height: 20 })

  const res = await run('batch_bind_variables', {
    operations: [
      { node_id: n1.id, field: 'cornerRadius', variable_id: radVar.id },
      { node_id: n2.id, field: 'bogusField', variable_id: radVar.id },
    ],
  })

  assert.equal(res.ok, false)
  assert.equal(res.code, 'BATCH_VALIDATION_FAILED')
  assert.equal(res.message, 'Batch rejected: 1 of 2 operations failed validation; nothing was written')
  assert.equal(res.applied, 0)
  assert.equal(res.errors.length, 1)
  assert.deepEqual(Object.keys(res.errors[0]).sort(), ['code', 'field', 'index', 'node_id', 'reason'])
  assert.equal(res.errors[0].index, 1)
  assert.equal(res.errors[0].node_id, n2.id)
  assert.equal(res.errors[0].field, 'bogusField')
  assert.equal(res.errors[0].code, 'UNKNOWN_FIELD')
  assert.ok(res.errors[0].reason.length > 0 && res.errors[0].reason.length <= 200)
  // Atomicity: nothing written
  assert.equal(graph.getNode(n1.id).boundVariables.cornerRadius, undefined)
  assert.equal(graph.getNode(n2.id).boundVariables.bogusField, undefined)
})

test('AC-66-02/03: batch_bind_variables reports all failing ops sorted by index and field', async () => {
  const { run, graph, page } = makeEnv()
  const col = await run('create_collection', { name: 'Tokens', modes: ['Default'] })
  const numVar = await run('create_variable', { name: 'n/1', type: 'FLOAT', collection_id: col.id, value: '12' })
  const n0 = graph.createNode('RECTANGLE', page.id, { name: 'N0', width: 10, height: 10 })
  const n1 = graph.createNode('RECTANGLE', page.id, { name: 'N1', width: 10, height: 10 })
  const n2 = graph.createNode('RECTANGLE', page.id, { name: 'N2', width: 10, height: 10 })

  const res = await run('batch_bind_variables', {
    operations: [
      { node_id: n0.id, field: 'cornerRadius', variable_id: 'VariableID:999:999' },
      { node_id: n1.id, field: 'cornerRadius', variable_id: numVar.id },
      { node_id: 'missing:node', field: 'cornerRadius', variable_id: numVar.id },
    ],
  })

  assert.equal(res.ok, false)
  assert.equal(res.code, 'BATCH_VALIDATION_FAILED')
  assert.equal(res.message, 'Batch rejected: 2 of 3 operations failed validation; nothing was written')
  assert.equal(res.applied, 0)
  assert.equal(res.errors.length, 2)
  assert.equal(res.errors[0].index, 0)
  assert.equal(res.errors[0].node_id, n0.id)
  assert.equal(res.errors[0].code, 'VARIABLE_NOT_FOUND')
  assert.equal(res.errors[1].index, 2)
  assert.equal(res.errors[1].node_id, 'missing:node')
  assert.equal(res.errors[1].code, 'NODE_NOT_FOUND')
  // Nothing written to valid op 1 either
  assert.equal(graph.getNode(n1.id).boundVariables.cornerRadius, undefined)
})

test('R1 edge cases: empty batch and SCOPE_NOT_ALLOWED', async () => {
  const { run, graph, page } = makeEnv()
  const empty = await run('batch_bind_variables', { operations: [] })
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'INVALID_VALUE')
  assert.equal(empty.applied, 0)
  assert.equal(empty.errors[0].field, 'operations')
  assert.equal(empty.errors[0].reason, 'operations must contain at least one entry')

  const col = await run('create_collection', { name: 'Scoped', modes: ['Default'] })
  const gapOnly = await run('create_variable', { name: 'gap/only', type: 'FLOAT', collection_id: col.id, value: '8' })
  graph.variables.get(gapOnly.id).scopes = ['GAP']
  const rect = graph.createNode('RECTANGLE', page.id, { name: 'R', width: 20, height: 20 })

  const denied = await run('batch_bind_variables', {
    operations: [{ node_id: rect.id, field: 'cornerRadius', variable_id: gapOnly.id }],
  })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'BATCH_VALIDATION_FAILED')
  assert.equal(denied.errors[0].code, 'SCOPE_NOT_ALLOWED')
})

// ── R2: Selection sync contract ─────────────────────────────────────────────

test('AC-66-05/07/08/10: selection validation dedupes, rejects atomically, enforces active page, caps 5000', () => {
  const { graph, page } = makeEnv()
  const page2 = graph.addPage('Page Two')
  const a = graph.createNode('RECTANGLE', page.id, { name: 'A' })
  const b = graph.createNode('RECTANGLE', page.id, { name: 'B' })
  const onP2 = graph.createNode('RECTANGLE', page2.id, { name: 'Other' })

  const ok = validateSelectionIds(graph, page.id, [b.id, a.id, b.id])
  assert.equal(ok.ok, true)
  assert.deepEqual(selectionResponse(ok.ids), { selection: [b.id, a.id], total: 2 })

  const empty = validateSelectionIds(graph, page.id, [])
  assert.equal(empty.ok, true)
  assert.deepEqual(selectionResponse(empty.ids), { selection: [], total: 0 })

  const missing = validateSelectionIds(graph, page.id, [a.id, '999:999'])
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'SELECTION_ID_NOT_FOUND')

  const crossPage = validateSelectionIds(graph, page.id, [onP2.id])
  assert.equal(crossPage.ok, false)
  assert.equal(crossPage.code, 'SELECTION_ID_NOT_FOUND')
  assert.equal(crossPage.reason, 'node is on page Page Two; switch page first')

  const tooMany = validateSelectionIds(graph, page.id, Array.from({ length: MAX_SELECTION_IDS + 1 }, () => a.id))
  assert.equal(tooMany.ok, false)
  assert.equal(tooMany.code, 'INVALID_VALUE')
  assert.equal(tooMany.field, 'ids')
  assert.equal(tooMany.reason, 'max 5000 ids per call')
})

test('AC-66-06/08: tokenize_selection reports selection_count, total, and skipped', async () => {
  const { run, graph, page } = makeEnv()
  const col = await run('create_collection', { name: 'Sel', modes: ['Default'] })
  await run('create_variable', { name: 'blue', type: 'COLOR', collection_id: col.id, value: '#3b82f6' })

  const matchNode = graph.createNode('RECTANGLE', page.id, {
    name: 'Match',
    fills: [{ type: 'SOLID', color: { r: 0x3b / 255, g: 0x82 / 255, b: 0xf6 / 255, a: 1 }, opacity: 1, visible: true }],
  })
  const plainNode = graph.createNode('RECTANGLE', page.id, {
    name: 'Plain',
    fills: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }],
  })

  const empty = await run('tokenize_selection', {}, { selectedIds: [] })
  assert.equal(empty.total, 0)
  assert.equal(empty.selection_count, 0)

  const partial = await run('tokenize_selection', { dry_run: false }, { selectedIds: [matchNode.id, plainNode.id] })
  assert.equal(partial.selection_count, 2)
  assert.equal(partial.total, 1)
  assert.equal(partial.skipped.length, 1)
  assert.equal(partial.skipped[0].node_id, plainNode.id)
})

// ── R3: Spacing analysis coverage & scoping ─────────────────────────────────

test('AC-66-11/12/13/14: analyze_spacing and spec62_analyze_spacing match identically and scope properly', async () => {
  const { run, graph, figma, page } = makeEnv()
  const col = await run('create_collection', { name: 'S', modes: ['Default'] })
  const gapVar = await run('create_variable', { name: 's/16', type: 'FLOAT', collection_id: col.id, value: '16' })
  const radVar = await run('create_variable', { name: 'r/8', type: 'FLOAT', collection_id: col.id, value: '8' })

  const root = graph.createNode('FRAME', page.id, { name: 'Root', layoutMode: 'VERTICAL', itemSpacing: 16, cornerRadius: 8 })
  const child = graph.createNode('FRAME', root.id, { name: 'Child', layoutMode: 'HORIZONTAL', itemSpacing: 8 })
  const outside = graph.createNode('RECTANGLE', page.id, { name: 'Outside', width: 10, height: 10 })

  await run('batch_bind_variables', {
    operations: [
      { node_id: root.id, field: 'itemSpacing', variable_id: gapVar.id },
      { node_id: root.id, field: 'cornerRadius', variable_id: radVar.id },
    ],
  })

  const a1 = await run('analyze_spacing', { root_id: root.id })
  const a2 = await executeSpec62Command(figma, 'spec62_analyze_spacing', { root_id: root.id }, { graph, pageId: page.id })

  assert.deepEqual(a1.spacing, a2.spacing)
  assert.deepEqual(a1.radii, a2.radii)
  assert.deepEqual(a1.numeric_variable_binding, a2.numeric_variable_binding)
  assert.deepEqual(a1.spacing, { values: [8, 16], bound: 1, unbound: 1, coverage_pct: 50 })
  assert.deepEqual(a1.radii, { values: [8], bound: 1, unbound: 0, coverage_pct: 100 })
  assert.deepEqual(a1.numeric_variable_binding, { bound: 2, unbound: 1, coverage_pct: 66.7 })

  // AC-66-14: no radii set -> coverage_pct is null
  const noRadii = await run('analyze_spacing', { id: child.id })
  assert.equal(noRadii.radii.coverage_pct, null)
  assert.equal(noRadii.radii.bound, 0)
  assert.equal(noRadii.radii.unbound, 0)

  // id === root_id is valid
  const sameScope = await run('analyze_spacing', { id: root.id, root_id: root.id })
  assert.equal(sameScope.totalNodes, 1)

  // AC-66-12: id outside root_id -> SCOPE_MISMATCH
  const mismatch1 = await run('analyze_spacing', { id: outside.id, root_id: root.id })
  const mismatch2 = await executeSpec62Command(figma, 'spec62_analyze_spacing', { id: outside.id, root_id: root.id }, { graph, pageId: page.id })
  assert.equal(mismatch1.code, 'SCOPE_MISMATCH')
  assert.equal(mismatch2.code, 'SCOPE_MISMATCH')

  // AC-66-13: unknown root_id -> NODE_NOT_FOUND
  const missingRoot = await run('analyze_spacing', { root_id: 'nope:999' })
  assert.equal(missingRoot.code, 'NODE_NOT_FOUND')
})

// ── R4: Composite textStyle binding ─────────────────────────────────────────

test('AC-66-15/16/17: textStyle expands atomically and rejects invalid shapes', async () => {
  const { run, graph, page } = makeEnv()
  const col = await run('create_collection', { name: 'Type', modes: ['Default'] })
  const sizeVar = await run('create_variable', { name: 'fs/16', type: 'FLOAT', collection_id: col.id, value: '16' })
  const lhVar = await run('create_variable', { name: 'lh/24', type: 'FLOAT', collection_id: col.id, value: '24' })
  const text = graph.createNode('TEXT', page.id, { name: 'Title', characters: 'Hello' })

  // AC-66-15: valid composite bind
  const ok = await run('bind_variable', {
    node_id: text.id,
    field: 'textStyle',
    value: { fontSize: sizeVar.id, lineHeight: lhVar.id },
  })
  assert.equal(ok.field, 'textStyle')
  assert.equal(graph.getNode(text.id).boundVariables.fontSize, sizeVar.id)
  assert.equal(graph.getNode(text.id).boundVariables.lineHeight, lhVar.id)

  // AC-66-16: bad key rejects whole op atomically
  const text2 = graph.createNode('TEXT', page.id, { name: 'Body', characters: 'World' })
  const badKey = await run('bind_variable', {
    node_id: text2.id,
    field: 'textStyle',
    value: { fontSize: sizeVar.id, fontWeightX: sizeVar.id },
  })
  assert.equal(badKey.ok, false)
  assert.equal(badKey.code, 'UNKNOWN_FIELD')
  assert.equal(badKey.errors[0].field, 'textStyle.fontWeightX')
  assert.equal(badKey.errors[0].code, 'UNKNOWN_FIELD')
  assert.equal(graph.getNode(text2.id).boundVariables.fontSize, undefined)

  // AC-66-17: string value & empty object
  const asString = await run('bind_variable', { node_id: text2.id, field: 'textStyle', value: sizeVar.id })
  assert.equal(asString.ok, false)
  assert.equal(asString.code, 'UNKNOWN_FIELD')
  assert.equal(asString.errors[0].reason, 'textStyle requires an object of text subfields')

  const asEmpty = await run('bind_variable', { node_id: text2.id, field: 'textStyle', value: {} })
  assert.equal(asEmpty.ok, false)
  assert.equal(asEmpty.code, 'INVALID_VALUE')
  assert.equal(asEmpty.errors[0].reason, 'textStyle object must contain at least one subfield')

  // Edge case: raw number for subfield
  const asNum = await run('bind_variable', { node_id: text2.id, field: 'textStyle', value: { fontSize: 16 } })
  assert.equal(asNum.ok, false)
  assert.equal(asNum.errors[0].code, 'INVALID_VALUE')
  assert.equal(asNum.errors[0].field, 'textStyle.fontSize')
})

// ── R5: get_variable & list_variables scopes ────────────────────────────────

test('AC-66-18/19/20: get_variable and list_variables always expose scopes and metadata', async () => {
  const { run, graph } = makeEnv()
  const col = await run('create_collection', { name: 'Vars', modes: ['Default'] })
  const v1 = await run('create_variable', { name: 'space/md', type: 'FLOAT', collection_id: col.id, value: '16' })
  const v2 = await run('create_variable', { name: 'plain', type: 'FLOAT', collection_id: col.id, value: '4' })

  const stored1 = graph.variables.get(v1.id)
  stored1.scopes = ['GAP', 'WIDTH_HEIGHT', 'CUSTOM_UNKNOWN_SCOPE']
  stored1.description = 'Medium gap'
  stored1.codeSyntax = { WEB: '--space-md' }

  const g1 = await run('get_variable', { id: v1.id })
  assert.deepEqual(g1.scopes, ['GAP', 'WIDTH_HEIGHT', 'CUSTOM_UNKNOWN_SCOPE'])
  assert.deepEqual(g1.metadata, { description: 'Medium gap', code_syntax: { WEB: '--space-md' } })
  assert.equal(g1.resolved_type, 'FLOAT')
  assert.equal(g1.collection_id, col.id)

  const g2 = await run('get_variable', { id: v2.id })
  assert.deepEqual(g2.scopes, [])
  assert.deepEqual(g2.metadata, { description: '', code_syntax: null })

  const list = await run('list_variables', {})
  assert.equal(list.count, 2)
  for (const item of list.variables) {
    assert.ok(Array.isArray(item.scopes))
    assert.equal(typeof item.metadata.description, 'string')
    assert.ok('code_syntax' in item.metadata)
  }
})

// ── AC-66-21: Tool schemas match runtime fields ─────────────────────────────

test('AC-66-21: enhanced tool schemas expose all Spec 66 fields', () => {
  for (const name of ['get_variable', 'list_variables', 'bind_variable', 'set_selection', 'get_selection', 'switch_page']) {
    assert.equal(ENHANCED_CORE_TOKEN_TOOLS.includes(name), true, name)
  }
  for (const name of ['set_selection', 'get_selection', 'switch_page']) {
    assert.equal(ENHANCED_SELECTION_TOOLS.includes(name), true, name)
  }

  const batchSchema = TOKENS_MCP_TOOLS.find((t) => t.name === 'batch_bind_variables').schema
  assert.ok('~standard' in toolStandardJSONSchema(batchSchema))
  const opProps = batchSchema.entries.operations.item.entries
  assert.ok('value' in opProps)
  assert.ok('variable_id' in opProps)

  const spacingSchema = TOKENS_MCP_TOOLS.find((t) => t.name === 'analyze_spacing').schema
  assert.ok('~standard' in toolStandardJSONSchema(spacingSchema))
  assert.ok('id' in spacingSchema.entries)
  assert.ok('root_id' in spacingSchema.entries)

  const spec62SpacingSchema = SPEC62_MCP_TOOLS.find((t) => t.name === 'spec62_analyze_spacing').schema
  assert.ok('~standard' in toolStandardJSONSchema(spec62SpacingSchema))
  assert.ok('id' in spec62SpacingSchema.entries)
  assert.ok('root_id' in spec62SpacingSchema.entries)

  const setSelSchema = SELECTION_MCP_TOOLS.find((t) => t.name === 'set_selection').schema
  assert.ok('~standard' in toolStandardJSONSchema(setSelSchema))
  assert.ok('ids' in setSelSchema.entries)
  // Empty ids array is valid per R2 (no minLength constraint)
  const emptyCheck = setSelSchema['~standard'].validate({ ids: [] })
  assert.equal(emptyCheck.issues, undefined)
})

test('bind_variable lists its field paths and UNKNOWN_FIELD points to the fill path', async () => {
  const { run, graph, page } = makeEnv()
  const node = graph.createNode('RECTANGLE', page.id, { name: 'R' })
  for (const name of ['bind_variable', 'batch_bind_variables']) {
    const { description } = TOKENS_MCP_TOOLS.find((tool) => tool.name === name)
    const listed = description.slice(description.indexOf('Accepted field paths'))
    for (const path of ['fills/N/color', 'strokes/N/color', 'effects/N/radius', 'cornerRadius', 'fontFamily', 'visible']) {
      assert.ok(listed.includes(path), `${name} lists ${path}`)
    }
    const floats = listed.match(/FLOAT: (.*?)\. STRING/)[1].split(', ')
    for (const field of floats) assert.deepEqual(allowedVariableTypesForField(field.replace('/N/', '/0/')), ['FLOAT'], field)
  }
  const single = await run('bind_variable', { node_id: node.id, field: 'fill', variable_id: 'x' })
  assert.equal(single.code, 'UNKNOWN_FIELD')
  assert.match(single.error, /"fills\/0\/color"/)
  const batch = await run('batch_bind_variables', { operations: [{ node_id: node.id, field: 'fill', variable_id: 'x' }] })
  assert.match(batch.errors[0].message ?? batch.errors[0].reason, /"fills\/0\/color"/)
})
