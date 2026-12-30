import test from 'node:test'
import assert from 'node:assert/strict'
import { createDocumentGraph, createEditor } from '@open-pencil/core'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import {
  executeTokensTool,
  isTokensDryRun,
  isTokensMcpCommand,
  isTokensMutatingCommand,
} from '../src/editor/tokens/mcp/handle.ts'
import { ENHANCED_CORE_TOKEN_TOOLS, TOKENS_MCP_TOOLS } from '../src/editor/tokens/mcp/tools.ts'
import { ENHANCED_SELECTION_TOOLS } from '../src/editor/tokens/mcp/selection.ts'
import { LIVE_ONLY_TOOLS, routeTool } from '../src/stdio/route.ts'

function makeEnv() {
  const graph = createDocumentGraph('design', 'light')
  const page = graph.getPages()[0]
  const editor = createEditor({ graph })
  const figma = new FigmaAPI(graph)
  const run = (cmd, args = {}, ctx = {}) =>
    executeTokensTool(graph, figma, cmd, args, { pageId: page.id, ...ctx })
  return { graph, page, editor, figma, run }
}

function solidFill(r, g, b, a = 1) {
  return [{ type: 'SOLID', color: { r, g, b, a }, opacity: 1, visible: true }]
}

// ── P0-A: Mode & naming CRUD ────────────────────────────────────────────────

test('P0-A: create_mode, duplicate guard, rename_mode, set_default_mode, delete_mode', async () => {
  const { run, graph } = makeEnv()

  const col = await run('create_collection', { name: 'Theme' })
  assert.equal(col.name, 'Theme')
  assert.equal(col.modes.length, 1)

  const dark = await run('create_mode', { collection: 'Theme', name: 'Dark' })
  assert.equal(dark.name, 'Dark')
  assert.equal(dark.is_default, false)

  const dup = await run('create_mode', { collection: 'Theme', name: '  Dark  ' })
  assert.equal(dup.code, 'DUPLICATE_NAME')

  const empty = await run('create_mode', { collection: 'Theme', name: '   ' })
  assert.equal(empty.code, 'INVALID_NAME')

  const missingCol = await run('create_mode', { collection: 'Nope', name: 'X' })
  assert.equal(missingCol.code, 'NOT_FOUND')

  const renamed = await run('rename_mode', { collection: 'Theme', mode: dark.mode_id, name: 'Night' })
  assert.equal(renamed.name, 'Night')

  const noop = await run('rename_mode', { collection: 'Theme', mode: 'Night', name: 'Night' })
  assert.equal(noop.changed, false)

  const defErr = await run('delete_mode', { collection: 'Theme', mode: col.defaultModeId })
  assert.equal(defErr.code, 'DEFAULT_MODE')

  // Dry run delete does not mutate
  const dry = await run('delete_mode', { collection: 'Theme', mode: 'Night', dry_run: true })
  assert.equal(dry.applied, false)
  assert.equal(graph.variableCollections.get(col.id).modes.length, 2)

  // Delete default mode with set_default_to succeeds in one call
  const delDef = await run('delete_mode', {
    collection: 'Theme',
    mode: col.defaultModeId,
    set_default_to: 'Night',
  })
  assert.equal(delDef.applied, true)
  assert.equal(graph.variableCollections.get(col.id).defaultModeId, dark.mode_id)

  // Last mode cannot be deleted
  const lastErr = await run('delete_mode', { collection: 'Theme', mode: 'Night' })
  assert.equal(lastErr.code, 'LAST_MODE')
})

test('P0-A: create_collection with modes + default_mode', async () => {
  const { run } = makeEnv()

  const dup = await run('create_collection', { name: 'Dup', modes: ['Light', 'Light'] })
  assert.equal(dup.code, 'DUPLICATE_NAME')

  const col = await run('create_collection', {
    name: 'Palette',
    modes: ['Light', 'Dark', 'HighContrast'],
    default_mode: 'Dark',
  })
  assert.deepEqual(col.modes.map((m) => m.name), ['Dark', 'Light', 'HighContrast'])
  const defaultMode = col.modes.find((m) => m.modeId === col.defaultModeId)
  assert.equal(defaultMode.name, 'Dark')
})

test('P0-A & P1-A: rename_variable, rename_collection, create_variable values map, set_variable mode resolution', async () => {
  const { run, graph } = makeEnv()

  const theme = await run('create_collection', { name: 'Theme', modes: ['Light', 'Dark'] })
  const other = await run('create_collection', { name: 'Other', modes: ['Desktop'] })

  // Bad mode key creates nothing
  const badVar = await run('create_variable', {
    name: 'bg',
    type: 'COLOR',
    collection_id: 'Theme',
    values: { Light: '#ffffff', Missing: '#000000' },
  })
  assert.equal(badVar.code, 'NOT_FOUND')
  assert.equal(graph.getLiveVariables().length, 0)

  // Duplicate key resolving to same mode returns CONFLICT
  const lightId = theme.modes.find((m) => m.name === 'Light').modeId
  const conflict = await run('create_variable', {
    name: 'bg',
    type: 'COLOR',
    collection_id: 'Theme',
    values: { Light: '#ffffff', [lightId]: '#eeeeee' },
  })
  assert.equal(conflict.code, 'CONFLICT')

  // Valid per-mode creation by collection name
  const bg = await run('create_variable', {
    name: 'color/bg',
    type: 'COLOR',
    collection_id: 'Theme',
    values: { Light: '#ffffff', Dark: '#000000' },
  })
  assert.equal(bg.name, 'color/bg')
  const darkId = theme.modes.find((m) => m.name === 'Dark').modeId
  assert.equal(bg.valuesByMode[lightId].r, 1)
  assert.equal(bg.valuesByMode[darkId].r, 0)

  // set_variable accepts mode name
  const updated = await run('set_variable', { id: bg.id, mode: 'Dark', value: '#333333' })
  assert.equal(updated.mode, darkId)

  // set_variable rejects mode from another collection
  const otherModeId = other.modes[0].modeId
  const wrongMode = await run('set_variable', { id: bg.id, mode: otherModeId, value: '#111111' })
  assert.equal(wrongMode.code, 'NOT_FOUND')

  // rename_variable & rename_collection
  const badName = await run('rename_variable', { id: bg.id, name: 'a.b' })
  assert.equal(badName.code, 'INVALID_NAME')
  const rv = await run('rename_variable', { id: bg.id, name: 'surface/bg' })
  assert.equal(rv.name, 'surface/bg')
  const rc = await run('rename_collection', { id: 'Theme', name: 'AppTheme' })
  assert.equal(rc.name, 'AppTheme')
})

// ── P0-B: batch_bind_variables & bind_variables_by_value ────────────────────

test('P0-B: batch_bind_variables all-or-nothing, dry_run equivalence, limits, locked, type mismatch', async () => {
  const { run, graph, page } = makeEnv()

  const col = await run('create_collection', { name: 'Tokens', modes: ['Default'] })
  const colorVar = await run('create_variable', {
    name: 'primary',
    type: 'COLOR',
    collection_id: col.id,
    value: '#3b82f6',
  })
  const numVar = await run('create_variable', {
    name: 'gap',
    type: 'FLOAT',
    collection_id: col.id,
    value: '16',
  })

  const nodes = []
  for (let i = 0; i < 1000; i++) {
    nodes.push(
      graph.createNode('RECTANGLE', page.id, {
        name: `R${i}`,
        width: 20,
        height: 20,
        fills: solidFill(0.2, 0.4, 0.9),
      }),
    )
  }

  const ops = nodes.map((n) => ({ node_id: n.id, field: 'fills/0/color', variable_id: colorVar.id }))

  // Dry run equivalence
  const dry = await run('batch_bind_variables', { operations: ops, dry_run: true })
  assert.equal(dry.applied, false)
  assert.equal(dry.would_bind, 1000)
  assert.equal(graph.getNode(nodes[0].id).boundVariables['fills/0/color'], undefined)

  // Real run binds all 1000
  const real = await run('batch_bind_variables', { operations: ops })
  assert.equal(real.applied, true)
  assert.equal(real.would_bind, 1000)
  assert.equal(graph.getNode(nodes[0].id).boundVariables['fills/0/color'], colorVar.id)
  assert.equal(graph.getNode(nodes[999].id).boundVariables['fills/0/color'], colorVar.id)

  // Repeating marks all unchanged
  const repeat = await run('batch_bind_variables', { operations: ops })
  assert.equal(repeat.unchanged, 1000)
  assert.equal(repeat.would_bind, 0)

  // All-or-nothing rejection: one bad op prevents any writes
  const target = graph.createNode('RECTANGLE', page.id, { name: 'Target', width: 20, height: 20 })
  const rejected = await run('batch_bind_variables', {
    operations: [
      { node_id: target.id, field: 'cornerRadius', variable_id: numVar.id },
      { node_id: target.id, field: 'fills/0/color', variable_id: numVar.id },
    ],
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'BATCH_VALIDATION_FAILED')
  assert.equal(rejected.applied, 0)
  assert.equal(rejected.errors[0].code, 'TYPE_MISMATCH')
  assert.equal(graph.getNode(target.id).boundVariables['cornerRadius'], undefined)

  // Locked node is rejected with INVALID_VALUE
  const locked = graph.createNode('RECTANGLE', page.id, {
    name: 'Locked',
    width: 10,
    height: 10,
    locked: true,
  })
  const lockedRes = await run('batch_bind_variables', {
    operations: [{ node_id: locked.id, field: 'cornerRadius', variable_id: numVar.id }],
  })
  assert.equal(lockedRes.ok, false)
  assert.equal(lockedRes.code, 'BATCH_VALIDATION_FAILED')
  assert.equal(lockedRes.errors[0].code, 'INVALID_VALUE')

  // Limit > 10,000 returns LIMIT_EXCEEDED
  const tooMany = Array.from({ length: 10001 }, () => ({
    node_id: target.id,
    field: 'cornerRadius',
    variable_id: numVar.id,
  }))
  const limitRes = await run('batch_bind_variables', { operations: tooMany })
  assert.equal(limitRes.code, 'LIMIT_EXCEEDED')
  assert.equal(limitRes.next_index, 10000)
})

test('P0-B: bind_variables_by_value alpha guard, ambiguity, alias, formula exclusion, locked skip, dry_run default', async () => {
  const { run, graph, page } = makeEnv()

  const col = await run('create_collection', { name: 'DS', modes: ['Light', 'Dark'] })
  const blue = await run('create_variable', {
    name: 'blue',
    type: 'COLOR',
    collection_id: col.id,
    value: '#3b82f6',
  })
  const dupA = await run('create_variable', {
    name: 'green/a',
    type: 'COLOR',
    collection_id: col.id,
    value: '#10b981',
  })
  await run('create_variable', {
    name: 'green/b',
    type: 'COLOR',
    collection_id: col.id,
    value: '#10b981',
  })
  const baseGap = await run('create_variable', {
    name: 'space/base',
    type: 'FLOAT',
    collection_id: col.id,
    value: '16',
  })
  const aliasGap = await run('create_variable', {
    name: 'space/alias',
    type: 'FLOAT',
    collection_id: col.id,
    value: '0',
  })
  // Make aliasGap alias to baseGap -> wait: two vars at 16 would be ambiguous, so make base 16 hidden and alias live.
  // Actually let's test alias distinctly: alias to a 24 hidden base
  const hiddenBase = await run('create_variable', {
    name: 'space/hidden24',
    type: 'FLOAT',
    collection_id: col.id,
    value: '24',
  })
  graph.variables.get(hiddenBase.id).hiddenFromPublishing = true
  graph.variables.get(aliasGap.id).valuesByMode[col.defaultModeId] = { aliasId: hiddenBase.id }

  // Formula variable at 12 must NEVER match
  const formulaVar = await run('create_variable', {
    name: 'space/formula',
    type: 'FLOAT',
    collection_id: col.id,
    value: '12',
  })
  await run('set_variable', { id: formulaVar.id, mode: 'Light', formula: '8 + 4' })

  // Exact opaque blue -> matches
  const opaqueBlue = graph.createNode('RECTANGLE', page.id, {
    name: 'OpaqueBlue',
    fills: [{ type: 'SOLID', color: { r: 0x3b / 255, g: 0x82 / 255, b: 0xf6 / 255, a: 1 }, opacity: 1, visible: true }],
  })
  // Alpha 0.5 blue -> must NOT match opaque blue
  const alphaBlue = graph.createNode('RECTANGLE', page.id, {
    name: 'AlphaBlue',
    fills: [{ type: 'SOLID', color: { r: 0x3b / 255, g: 0x82 / 255, b: 0xf6 / 255, a: 0.5 }, opacity: 1, visible: true }],
  })
  // Ambiguous green -> must NOT bind
  const ambigNode = graph.createNode('RECTANGLE', page.id, {
    name: 'AmbigGreen',
    fills: [{ type: 'SOLID', color: { r: 0x10 / 255, g: 0xb9 / 255, b: 0x81 / 255, a: 1 }, opacity: 1, visible: true }],
  })
  // Shadow color match
  const shadowNode = graph.createNode('RECTANGLE', page.id, {
    name: 'ShadowNode',
    effects: [
      {
        type: 'DROP_SHADOW',
        visible: true,
        color: { r: 0x3b / 255, g: 0x82 / 255, b: 0xf6 / 255, a: 1 },
        offset: { x: 0, y: 2 },
        radius: 4,
        spread: 0,
      },
    ],
  })
  // Auto-layout frame with itemSpacing=24 (matches aliasGap) & paddingLeft=12 (formula -> no match)
  const frame = graph.createNode('FRAME', page.id, {
    name: 'Layout',
    layoutMode: 'HORIZONTAL',
    itemSpacing: 24,
    paddingLeft: 12,
  })
  // Locked node -> skipped
  const locked = graph.createNode('RECTANGLE', page.id, {
    name: 'LockedBlue',
    locked: true,
    fills: [{ type: 'SOLID', color: { r: 0x3b / 255, g: 0x82 / 255, b: 0xf6 / 255, a: 1 }, opacity: 1, visible: true }],
  })

  // Default dry_run is true
  const dry = await run('bind_variables_by_value', {})
  assert.equal(dry.applied, false)
  assert.equal(isTokensDryRun('bind_variables_by_value', {}), true)
  assert.equal(dry.would_bind, 3) // opaqueBlue fill + shadowNode effect + frame itemSpacing
  assert.equal(dry.ambiguous.length, 1)
  assert.equal(dry.ambiguous[0].node_id, ambigNode.id)
  assert.equal(dry.ambiguous[0].candidate_variable_ids.length, 2)
  assert.ok(dry.ambiguous[0].candidate_variable_ids.includes(dupA.id))
  assert.equal(graph.getNode(opaqueBlue.id).boundVariables['fills/0/color'], undefined)

  // Real run
  const real = await run('bind_variables_by_value', { dry_run: false })
  assert.equal(real.applied, true)
  assert.equal(graph.getNode(opaqueBlue.id).boundVariables['fills/0/color'], blue.id)
  assert.equal(graph.getNode(shadowNode.id).boundVariables['effects/0/color'], blue.id)
  assert.equal(graph.getNode(frame.id).boundVariables['itemSpacing'], aliasGap.id)
  assert.equal(graph.getNode(frame.id).boundVariables['paddingLeft'], undefined)
  assert.equal(graph.getNode(alphaBlue.id).boundVariables['fills/0/color'], undefined)
  assert.equal(graph.getNode(ambigNode.id).boundVariables['fills/0/color'], undefined)
  assert.equal(graph.getNode(locked.id).boundVariables['fills/0/color'], undefined)
  assert.ok(baseGap.id)
})

// ── P0-B: tokenize_selection ────────────────────────────────────────────────

test('P0-B: tokenize_selection returns NOT_LIVE when headless and scopes to selection when live', async () => {
  const { run, graph, page } = makeEnv()

  const col = await run('create_collection', { name: 'Sel', modes: ['Default'] })
  const blue = await run('create_variable', {
    name: 'blue',
    type: 'COLOR',
    collection_id: col.id,
    value: '#3b82f6',
  })

  const n1 = graph.createNode('RECTANGLE', page.id, {
    name: 'N1',
    fills: [{ type: 'SOLID', color: { r: 0x3b / 255, g: 0x82 / 255, b: 0xf6 / 255, a: 1 }, opacity: 1, visible: true }],
  })
  const n2 = graph.createNode('RECTANGLE', page.id, {
    name: 'N2',
    fills: [{ type: 'SOLID', color: { r: 0x3b / 255, g: 0x82 / 255, b: 0xf6 / 255, a: 1 }, opacity: 1, visible: true }],
  })

  const headless = await run('tokenize_selection', {}, { headless: true })
  assert.equal(headless.code, 'NOT_LIVE')

  const live = await run('tokenize_selection', { dry_run: false }, { selectedIds: [n1.id] })
  assert.equal(live.applied, true)
  assert.equal(graph.getNode(n1.id).boundVariables['fills/0/color'], blue.id)
  assert.equal(graph.getNode(n2.id).boundVariables['fills/0/color'], undefined)
})

// ── P1-B: Binding coverage ──────────────────────────────────────────────────

test('P1-B: analyze_spacing, analyze_colors, and list_collections report binding coverage', async () => {
  const { run, graph, page } = makeEnv()

  const col = await run('create_collection', { name: 'Space', modes: ['Default'] })
  const gapVar = await run('create_variable', { name: 'gap/16', type: 'FLOAT', collection_id: col.id, value: '16' })
  const radVar = await run('create_variable', { name: 'rad/8', type: 'FLOAT', collection_id: col.id, value: '8' })
  const colVar = await run('create_variable', { name: 'primary', type: 'COLOR', collection_id: col.id, value: '#3b82f6' })

  const f1 = graph.createNode('FRAME', page.id, {
    name: 'Bound',
    layoutMode: 'VERTICAL',
    itemSpacing: 16,
    cornerRadius: 8,
    fills: [{ type: 'SOLID', color: { r: 0x3b / 255, g: 0x82 / 255, b: 0xf6 / 255, a: 1 }, opacity: 1, visible: true }],
  })
  const f2 = graph.createNode('FRAME', page.id, {
    name: 'Unbound',
    layoutMode: 'VERTICAL',
    itemSpacing: 16,
    cornerRadius: 12,
  })
  assert.ok(f2.id)

  await run('batch_bind_variables', {
    operations: [
      { node_id: f1.id, field: 'itemSpacing', variable_id: gapVar.id },
      { node_id: f1.id, field: 'cornerRadius', variable_id: radVar.id },
      { node_id: f1.id, field: 'fills/0/color', variable_id: colVar.id },
    ],
  })

  const spacing = await run('analyze_spacing', { grid: 8 })
  assert.equal(spacing.boundNodes, 1)
  assert.equal(spacing.unboundNodes, 1)
  const g16 = spacing.gaps.find((g) => g.value === 16)
  assert.equal(g16.count, 2)
  assert.equal(g16.boundCount, 1)
  assert.equal(g16.onGrid, true)
  assert.deepEqual(spacing.radii.values, [8, 12])
  assert.equal(spacing.radii.bound, 1)
  assert.equal(spacing.radii.unbound, 1)
  assert.equal(spacing.radii.coverage_pct, 50)
  assert.deepEqual(spacing.spacing.values, [16])
  assert.equal(spacing.spacing.bound, 1)
  assert.equal(spacing.spacing.unbound, 1)
  assert.equal(spacing.numeric_variable_binding.bound, 2)
  assert.equal(spacing.numeric_variable_binding.unbound, 2)
  assert.equal(spacing.numeric_variable_binding.coverage_pct, 50)

  const colors = await run('analyze_colors', {})
  assert.equal(colors.boundNodes, 1)
  assert.equal(colors.variableColors, 1)

  const listed = await run('list_collections', {})
  assert.deepEqual(listed.collections[0].usage, { COLOR: 1, FLOAT: 2, STRING: 0, BOOLEAN: 0 })
})

// ── P1-C: Style CRUD ────────────────────────────────────────────────────────

test('P1-C: list_styles, create_style, rename_style, apply_style, delete_style', async () => {
  const { run, graph, page } = makeEnv()

  const rect = graph.createNode('RECTANGLE', page.id, {
    name: 'Box',
    fills: solidFill(1, 0, 0),
  })
  const style = await run('create_style', { type: 'PAINT', name: 'Danger', from_node_id: rect.id })
  assert.equal(style.type, 'PAINT')

  const dup = await run('create_style', { type: 'PAINT', name: 'Danger', from_node_id: rect.id })
  assert.equal(dup.code, 'DUPLICATE_NAME')

  const list = await run('list_styles', { type: 'PAINT' })
  assert.equal(list.count, 1)

  const renamed = await run('rename_style', { id: style.id, name: 'Error' })
  assert.equal(renamed.name, 'Error')

  const applied = await run('apply_style', { ids: [rect.id], style_id: style.id, type: 'PAINT' })
  assert.equal(applied.applied, true)
  assert.equal(graph.getNode(rect.id).fillStyleId, style.id)

  const dryDel = await run('delete_style', { id: style.id, dry_run: true })
  assert.equal(dryDel.applied, false)
  assert.equal(dryDel.affected_nodes, 1)

  const del = await run('delete_style', { id: style.id })
  assert.equal(del.applied, true)
  assert.equal(del.affected_nodes, 1)
  assert.equal(graph.getNode(rect.id).fillStyleId, '')
})

// ── P2-A: Import ergonomics ─────────────────────────────────────────────────

test('P2-A: import_design_tokens supports json object, optional path, and dry_run', async () => {
  const { run, graph } = makeEnv()

  const bad = await run('import_design_tokens', {
    files: [{ text: '{}', json: {} }],
  })
  assert.equal(bad.code, 'INVALID_VALUE')

  const tokenDoc = {
    color: {
      brand: { $type: 'color', $value: '#ff0000' },
    },
  }

  const dry = await run('import_design_tokens', {
    files: [{ json: tokenDoc }],
    dry_run: true,
  })
  assert.equal(dry.applied, false)
  assert.equal(graph.getLiveVariables().length, 0)

  const real = await run('import_design_tokens', {
    files: [{ json: tokenDoc }],
  })
  assert.equal(real.applied, true)
  assert.ok(graph.getLiveVariables().length >= 1)
})

// ── Undo & mid-call rollback verification ───────────────────────────────────

test('recordEditAsync rolls back cleanly and leaves no undo step on mid-call throw', async () => {
  const { editor, graph, page } = makeEnv()
  const rect = graph.createNode('RECTANGLE', page.id, { name: 'R', cornerRadius: 4 })
  const undoBefore = editor.undo.undoCount

  await assert.rejects(
    () =>
      editor.recordEditAsync({ label: 'MCP: failing_test' }, async () => {
        graph.updateNode(rect.id, { cornerRadius: 99 })
        throw new Error('boom mid-call')
      }),
    /boom mid-call/,
  )

  assert.equal(graph.getNode(rect.id).cornerRadius, 4)
  assert.equal(editor.undo.undoCount, undoBefore)
})

test('delete_mode restores mode and values in one undo step', async () => {
  const { editor, graph, figma } = makeEnv()
  const col = await executeTokensTool(graph, figma, 'create_collection', {
    name: 'Theme',
    modes: ['Light', 'Dark'],
  })
  const darkId = col.modes.find((m) => m.name === 'Dark').modeId
  const v = await executeTokensTool(graph, figma, 'create_variable', {
    name: 'accent',
    type: 'COLOR',
    collection_id: col.id,
    values: { Light: '#ffffff', Dark: '#000000' },
  })

  await editor.recordEditAsync({ label: 'MCP: delete_mode' }, async () =>
    executeTokensTool(graph, figma, 'delete_mode', { collection: col.id, mode: 'Dark' }),
  )
  assert.equal(graph.variableCollections.get(col.id).modes.length, 1)
  assert.equal(darkId in graph.variables.get(v.id).valuesByMode, false)

  assert.equal(editor.undo.undoStack.length, 1)
  editor.undo.undo()
  assert.equal(graph.variableCollections.get(col.id).modes.length, 2)
  assert.equal(darkId in graph.variables.get(v.id).valuesByMode, true)
})

// ── Mobile / read-only & registration / stdio routing ───────────────────────

test('mobile read-only refuses mutating token tools but allows dry runs and reads', async () => {
  const { run } = makeEnv()
  const refused = await run('create_collection', { name: 'X' }, { mobile: true })
  assert.equal(refused.code, 'READ_ONLY')

  const dry = await run('bind_variables_by_value', { dry_run: true }, { mobile: true })
  assert.equal(dry.applied, false)

  const list = await run('list_collections', {}, { mobile: true })
  assert.equal(Array.isArray(list.collections), true)
})

test('registration, predicates, and stdio routing for Spec 60 tools', () => {
  assert.ok(TOKENS_MCP_TOOLS.length >= 20)
  for (const enhanced of ENHANCED_CORE_TOKEN_TOOLS) {
    if (ENHANCED_SELECTION_TOOLS.includes(enhanced)) continue
    assert.equal(isTokensMcpCommand(enhanced), true, enhanced)
  }
  assert.equal(isTokensMutatingCommand('list_collections'), false)
  assert.equal(isTokensMutatingCommand('batch_bind_variables'), true)
  assert.equal(isTokensDryRun('bind_variables_by_value', {}), true)
  assert.equal(isTokensDryRun('bind_variables_by_value', { dry_run: false }), false)
  assert.equal(isTokensDryRun('batch_bind_variables', {}), false)
  assert.equal(isTokensDryRun('batch_bind_variables', { dry_run: true }), true)

  // Only tokenize_selection is live-only
  assert.equal(LIVE_ONLY_TOOLS.has('tokenize_selection'), true)
  assert.equal(routeTool('tokenize_selection', false).kind, 'unavailable')
  for (const tool of TOKENS_MCP_TOOLS) {
    if (tool.name === 'tokenize_selection') continue
    assert.equal(LIVE_ONLY_TOOLS.has(tool.name), false, `${tool.name} should not be live-only`)
    assert.deepEqual(routeTool(tool.name, false), { kind: 'disk' }, tool.name)
  }
})

test('create_style refuses a node with nothing to capture, and an empty stored style clears no layer', async () => {
  const { run, graph, page, figma } = makeEnv()
  const bare = graph.createNode('RECTANGLE', page.id, { name: 'Bare', fills: [], effects: [] })
  for (const type of ['PAINT', 'EFFECT']) {
    const refused = await run('create_style', { type, name: 'Nothing', from_node_id: bare.id })
    assert.equal(refused.code, 'INVALID_VALUE', JSON.stringify(refused))
    assert.equal((await run('list_styles', { type })).count, 0)
  }

  const shadow = [{ type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 1 }, offset: { x: 0, y: 2 }, radius: 4, spread: 0, visible: true }]
  const target = graph.createNode('RECTANGLE', page.id, { name: 'Target', fills: solidFill(1, 0, 0), effects: shadow })
  const before = structuredClone(graph.getNode(target.id))
  for (const [type, style] of [['PAINT', figma.createPaintStyle()], ['EFFECT', figma.createEffectStyle()]]) {
    const out = await run('apply_style', { ids: [target.id], style_id: style.id, type })
    assert.equal(out.applied, false)
    assert.deepEqual(out.skipped, [{ id: target.id, reason: 'EMPTY_STYLE' }])
    assert.deepEqual(graph.getNode(target.id), before)
  }
})
