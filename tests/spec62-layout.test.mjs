import test from 'node:test'
import assert from 'node:assert/strict'
import { ALL_TOOLS } from '@open-pencil/core/tools'
import {
  analyzeSpacingScoped,
  applyExtendedBatch,
  checkMissingGlyphs,
  collectMissingGlyphWarning,
  compactNodeResult,
  compileGlob,
  createGraphGlyphChecker,
  diagnoseXPathSelector,
  enhanceQueryError,
  enhanceQueryResult,
  executeSpec62Command,
  findNodesEnhanced,
  installSpec62ToolPatches,
  isOnGrid,
  isSpec62McpCommand,
  isSpec62MutatingCommand,
  levenshtein,
  lintMissingGlyphIssues,
  normalizeSpacingResult,
  resizeNodeWithReflow,
  resolveAliases,
  roundSpacing,
  SPEC62_MCP_TOOLS,
  unknownArgumentError,
  withExportGlyphWarnings,
} from '../src/stdio/spec62/index.ts'
import { coreOutput, routeRpc } from '../src/stdio/router.ts'

// --- Item 1: Missing-glyph warnings & lint parity ---

test('collectMissingGlyphWarning flags missing glyphs via core missingGlyphOccurrences', () => {
  const text = 'Close ×'
  // UTF-8 byte offsets: 'Close ' is 6 bytes, '×' (U+00D7) is 2 bytes (offset 6)
  const lines = [
    {
      textRange: { last: 8 },
      runs: [
        {
          glyphs: new Uint16Array([1, 2, 3, 4, 5, 6, 0]),
          offsets: new Uint32Array([0, 1, 2, 3, 4, 5, 6]),
        },
      ],
    },
  ]
  const warning = collectMissingGlyphWarning({
    id: '1:234',
    name: 'Close',
    path: 'Top Header / Close',
    text,
    fontFamily: 'Inter',
    fontStyle: 'Regular',
    lines,
  })
  assert.ok(warning)
  assert.equal(warning.code, 'MISSING_GLYPH')
  assert.equal(warning.node_id, '1:234')
  assert.deepEqual(warning.codepoints, ['U+00D7'])
})

test('collectMissingGlyphWarning flags missing script glyph and matches lint issue', () => {
  // Cyrillic 'Ж' (U+0416) is definitely a fallback script in core
  const text = 'Ж'
  const lines = [
    {
      textRange: { last: 2 },
      runs: [
        {
          glyphs: new Uint16Array([0]),
          offsets: new Uint32Array([0]),
        },
      ],
    },
  ]
  const warning = collectMissingGlyphWarning({
    id: '1:10',
    name: 'Label',
    path: 'Header / Label',
    text,
    fontFamily: 'Inter',
    fontStyle: 'Regular',
    lines,
  })
  assert.ok(warning)
  assert.equal(warning.code, 'MISSING_GLYPH')
  assert.equal(warning.node_id, '1:10')
  assert.deepEqual(warning.characters, ['Ж'])
  assert.deepEqual(warning.codepoints, ['U+0416'])
  assert.match(warning.message, /U\+0416/)

  const issues = lintMissingGlyphIssues([warning])
  assert.equal(issues.length, 1)
  assert.equal(issues[0].ruleId, 'missing-glyph')
  assert.equal(issues[0].severity, 'error')
  assert.equal(issues[0].nodeId, '1:10')
})

test('collectMissingGlyphWarning skips fallback-covered characters, whitespace, and ZWJ', () => {
  const lines = [
    {
      textRange: { last: 4 },
      runs: [
        {
          glyphs: new Uint16Array([0, 0, 0]),
          offsets: new Uint32Array([0, 1, 2]),
        },
      ],
    },
  ]
  // Fallback covers 'Ж'
  const covered = collectMissingGlyphWarning({
    id: '1:11',
    name: 'Fallback',
    text: 'Ж',
    fontFamily: 'Inter',
    fontStyle: 'Regular',
    lines: [{ textRange: { last: 2 }, runs: [{ glyphs: new Uint16Array([0]), offsets: new Uint32Array([0]) }] }],
    isCoveredByFallback: (ch) => ch === 'Ж',
  })
  assert.equal(covered, null)

  // Whitespace and ZWJ produce no warnings
  const ws = collectMissingGlyphWarning({
    id: '1:12',
    name: 'Space',
    text: ' \u200d ',
    fontFamily: 'Inter',
    fontStyle: 'Regular',
    lines,
  })
  assert.equal(ws, null)
})

test('checkMissingGlyphs honors ids scope and withExportGlyphWarnings leaves clean result untouched', () => {
  const nodes = [
    {
      id: '1:1',
      name: 'A',
      text: 'Ж',
      fontFamily: 'Inter',
      fontStyle: 'Regular',
      lines: [{ textRange: { last: 2 }, runs: [{ glyphs: new Uint16Array([0]), offsets: new Uint32Array([0]) }] }],
    },
    {
      id: '1:2',
      name: 'B',
      text: 'Б',
      fontFamily: 'Inter',
      fontStyle: 'Regular',
      lines: [{ textRange: { last: 2 }, runs: [{ glyphs: new Uint16Array([0]), offsets: new Uint32Array([0]) }] }],
    },
  ]
  const warnings = checkMissingGlyphs(nodes, ['1:2'])
  assert.equal(warnings.length, 1)
  assert.equal(warnings[0].node_id, '1:2')

  const base = { mimeType: 'image/png', base64: 'AAA', byteLength: 3, width: 10, height: 10, scale: 1 }
  const clean = withExportGlyphWarnings(base, [])
  assert.equal('warnings' in clean, false)
  assert.deepEqual(clean, base)

  const dirty = withExportGlyphWarnings(base, warnings)
  assert.equal(dirty.warnings?.length, 1)
})

// --- Item 2 & Item 8: Aliases, unknown-arg hints, spacing rounding & scope ---

test('levenshtein and unknownArgumentError suggest alias or closest accepted param', () => {
  assert.equal(levenshtein('depht', 'depth'), 2)
  const typo = unknownArgumentError('get_page_tree', 'depht', ['depth', 'root_id', 'node_types'])
  assert.equal(typo.code, 'UNKNOWN_ARGUMENT')
  assert.deepEqual(typo.suggestions, ['depth'])
  assert.match(typo.error, /Did you mean 'depth'\?/)

  const aliasErr = unknownArgumentError('get_page_tree', 'max_depth', ['depth', 'root_id', 'node_types'])
  assert.equal(aliasErr.code, 'UNKNOWN_ARGUMENT')
  assert.deepEqual(aliasErr.suggestions, ['depth'])
})

test('resolveAliases maps aliases and rejects conflicting canonical/alias values', () => {
  const ok = resolveAliases('get_page_tree', { max_depth: 2 })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.args, { depth: 2 })

  const conflict = resolveAliases('get_page_tree', { max_depth: 2, depth: 3 })
  assert.equal(conflict.ok, false)
  assert.equal(conflict.error.code, 'CONFLICTING_ARGUMENTS')

  const sp = resolveAliases('analyze_spacing', { id: '1:5', gridSize: 4 })
  assert.equal(sp.ok, true)
  assert.deepEqual(sp.args, { id: '1:5', grid: 4 })

  const spConflict = resolveAliases('analyze_spacing', { grid: 4, gridSize: 8 })
  assert.equal(spConflict.ok, false)
  assert.equal(spConflict.error.code, 'CONFLICTING_ARGUMENTS')
})

test('roundSpacing, isOnGrid, and normalizeSpacingResult fix float32 noise', () => {
  assert.equal(roundSpacing(3.5999999046325684), 3.6)
  assert.equal(isOnGrid(4, 4), true)
  assert.equal(isOnGrid(12, 4), true)
  assert.equal(isOnGrid(20, 4), true)
  assert.equal(isOnGrid(3.5999999046325684, 3.6), true)
  assert.equal(isOnGrid(10, 8), false)

  const normalized = normalizeSpacingResult({
    totalNodes: 10,
    gridSize: 4,
    gaps: [
      { value: 3.5999999046325684, count: 2, onGrid: false },
      { value: 3.6, count: 1, onGrid: false },
      { value: 12, count: 5, onGrid: false },
    ],
    paddings: [{ value: 20, count: 3, onGrid: false }],
    offGridGaps: [3.5999999046325684, 12],
    offGridPaddings: [20],
  })
  assert.deepEqual(normalized.gaps, [
    { value: 12, count: 5, onGrid: true },
    { value: 3.6, count: 3, onGrid: false },
  ])
  assert.deepEqual(normalized.offGridGaps, [3.6])
  assert.deepEqual(normalized.offGridPaddings, [])
})

test('analyzeSpacingScoped walks only requested subtree and handles errors', () => {
  const leafText = { id: '1:3', name: 'T', type: 'TEXT' }
  const subFrame = {
    id: '1:2',
    name: 'Card',
    type: 'FRAME',
    layoutMode: 'VERTICAL',
    itemSpacing: 3.5999999046325684,
    paddingTop: 12,
    paddingRight: 12,
    paddingBottom: 12,
    paddingLeft: 12,
    children: [leafText],
  }
  const otherFrame = {
    id: '1:9',
    name: 'Other',
    type: 'FRAME',
    layoutMode: 'VERTICAL',
    itemSpacing: 24,
    children: [],
  }
  const page = { id: '0:0', name: 'Page 1', type: 'PAGE', children: [subFrame, otherFrame] }
  const byId = new Map([
    ['0:0', page],
    ['1:2', subFrame],
    ['1:3', leafText],
    ['1:9', otherFrame],
  ])
  const figma = { currentPage: page, getNodeById: (id) => byId.get(id) ?? null }

  const res = analyzeSpacingScoped(figma, { root_id: '1:2', gridSize: 4 })
  assert.equal('error' in res, false)
  assert.equal(res.totalNodes, 2)
  assert.equal(res.gridSize, 4)
  assert.deepEqual(res.scope, { id: '1:2', name: 'Card', type: 'FRAME' })
  assert.deepEqual(res.gaps, [{ value: 3.6, count: 1, boundCount: 0, onGrid: false }])
  assert.deepEqual(res.paddings, [{ value: 12, count: 4, boundCount: 0, onGrid: true }])

  const missing = analyzeSpacingScoped(figma, { root_id: 'missing' })
  assert.equal(missing.code, 'NODE_NOT_FOUND')

  const leaf = analyzeSpacingScoped(figma, { root_id: '1:3' })
  assert.equal(leaf.code, 'NOT_A_CONTAINER')
})

// --- Item 3: Extended atomic batch_update ---

test('applyExtendedBatch applies fills, strokes, clips_content, effects, font, text, and partial corner_radii', async () => {
  const banner = {
    id: '1:1',
    type: 'FRAME',
    topLeftRadius: 0,
    topRightRadius: 4,
    bottomRightRadius: 4,
    bottomLeftRadius: 0,
    clipsContent: false,
    fills: [{ type: 'SOLID' }],
    strokes: [],
    effects: [],
  }
  const title = {
    id: '1:2',
    type: 'TEXT',
    characters: 'Old',
    fontName: { family: 'Inter', style: 'Regular' },
  }
  const loadedFonts = []
  const byId = new Map([
    ['1:1', banner],
    ['1:2', title],
  ])
  const figma = {
    getNodeById: (id) => byId.get(id) ?? null,
    loadFontAsync: async (font) => {
      loadedFonts.push(`${font.family}:${font.style}`)
    },
  }

  const res = await applyExtendedBatch(figma, [
    {
      id: '1:1',
      props: {
        fills: [],
        strokes: [{ type: 'SOLID' }],
        stroke_weight: 2,
        clips_content: true,
        effects: [],
        corner_radii: { top_left: 16 },
      },
    },
    {
      id: '1:2',
      props: {
        font: { family: 'Inter', style: 'Bold' },
        text: 'New',
      },
    },
  ])

  assert.equal(res.updated, 2)
  assert.deepEqual(banner.fills, [])
  assert.deepEqual(banner.effects, [])
  assert.equal(banner.strokeWeight, 2)
  assert.equal(banner.clipsContent, true)
  assert.equal(banner.topLeftRadius, 16)
  assert.equal(banner.topRightRadius, 4) // untouched
  assert.equal(title.characters, 'New')
  assert.deepEqual(title.fontName, { family: 'Inter', style: 'Bold' })
  assert.ok(loadedFonts.includes('Inter:Bold'))
  assert.ok(loadedFonts.includes('Inter:Regular'))
})

test('applyExtendedBatch rejects invalid type, conflict, missing node, and read-only mobile atomically', async () => {
  const frame = { id: '1:1', type: 'FRAME', name: 'Original' }
  const figma = { getNodeById: (id) => (id === '1:1' ? frame : null) }

  const wrongType = await applyExtendedBatch(figma, [
    { id: '1:1', props: { name: 'Changed' } },
    { id: '1:1', props: { text: 'oops' } },
  ])
  assert.equal(wrongType.code, 'INVALID_ARGUMENT')
  assert.match(wrongType.error, /operations\[1\] \(id 1:1\)/)
  assert.equal(frame.name, 'Original')

  const conflict = await applyExtendedBatch(figma, [
    { id: '1:1', props: { corner_radius: 8, corner_radii: { top_left: 4 } } },
  ])
  assert.equal(conflict.code, 'CONFLICTING_ARGUMENTS')

  const missing = await applyExtendedBatch(figma, [
    { id: '1:1', props: { name: 'Changed' } },
    { id: '9:9', props: { name: 'Missing' } },
  ])
  assert.equal(missing.code, 'NODE_NOT_FOUND')
  assert.equal(frame.name, 'Original')

  const ro = await applyExtendedBatch(figma, [{ id: '1:1', props: { fills: [] } }], {
    readOnlyPlatform: true,
  })
  assert.equal(ro.code, 'READ_ONLY_PLATFORM')
})

// --- Item 4: query_nodes diagnostics ---

test('diagnoseXPathSelector flags lowercase frame and missing @ attribute syntax', () => {
  const warnings = diagnoseXPathSelector('frame[cornerRadius>0]')
  const codes = warnings.map((w) => w.code)
  assert.ok(codes.includes('XPATH_ELEMENT_CASE'))
  assert.ok(codes.includes('XPATH_ATTRIBUTE_NEEDS_AT'))
  assert.ok(warnings.some((w) => w.hint.includes('//FRAME[@cornerRadius > 0]')))

  const unknownAttr = diagnoseXPathSelector('//FRAME[@radius > 0]')
  assert.ok(unknownAttr.some((w) => w.code === 'XPATH_UNKNOWN_ATTRIBUTE'))

  const unknownEl = diagnoseXPathSelector('//FRAMES')
  assert.ok(unknownEl.some((w) => w.code === 'XPATH_UNKNOWN_ELEMENT'))

  assert.deepEqual(diagnoseXPathSelector('//FRAME[@cornerRadius > 0]'), [])
})

test('enhanceQueryResult sets truncated and warnings appropriately; enhanceQueryError sets code', () => {
  const emptyBad = enhanceQueryResult('frame[cornerRadius>0]', { count: 0, nodes: [] }, 1000)
  assert.equal(emptyBad.limit, 1000)
  assert.equal(emptyBad.truncated, undefined)
  assert.ok(emptyBad.warnings && emptyBad.warnings.length >= 2)

  const emptyGood = enhanceQueryResult('//FRAME[@cornerRadius > 0]', { count: 0, nodes: [] }, 1000)
  assert.equal(emptyGood.warnings, undefined)

  const capped = enhanceQueryResult('//FRAME', { count: 2, nodes: [{ id: '1', name: 'a', type: 'FRAME' }, { id: '2', name: 'b', type: 'FRAME' }] }, 2)
  assert.equal(capped.truncated, true)

  const err = enhanceQueryError({ error: 'XPath error: bad syntax' })
  assert.equal(err.code, 'XPATH_SYNTAX_ERROR')
  assert.equal(err.error, 'XPath error: bad syntax')
})

// --- Item 5: Enhanced find_nodes ---

test('compileGlob and findNodesEnhanced support glob, paging, parent_id, root_id, and aliases', () => {
  assert.equal(compileGlob('*Top bar*').test('Mobile Top Bar v2'), true)
  assert.equal(compileGlob('*Top bar*').test('Bottom nav'), false)

  const page = { id: '0:0', name: 'Main', type: 'PAGE', parent: null, children: [] }
  const frameA = { id: '1:1', name: 'Top bar container', type: 'FRAME', parent: page, children: [] }
  const child1 = { id: '1:2', name: 'Top bar title', type: 'TEXT', parent: frameA, children: [] }
  const sub = { id: '1:3', name: 'Actions', type: 'FRAME', parent: frameA, children: [] }
  const child2 = { id: '1:4', name: 'Top bar close', type: 'TEXT', parent: sub, children: [] }
  const frameB = { id: '2:1', name: 'Footer', type: 'FRAME', parent: page, children: [] }
  frameA.children = [child1, sub]
  sub.children = [child2]
  page.children = [frameA, frameB]

  const map = new Map([page, frameA, child1, sub, child2, frameB].map((n) => [n.id, n]))
  const figma = { currentPage: page, getNodeById: (id) => map.get(id) ?? null }

  const globRes = findNodesEnhanced(figma, { name: '*Top bar*' })
  assert.equal(globRes.total, 3)
  assert.equal(globRes.count, 3)
  assert.equal(globRes.returned, 3)
  assert.equal(globRes.truncated, false)
  assert.equal(globRes.nextOffset, null)
  assert.equal(globRes.nodes[0].parentId, '0:0')
  assert.equal(globRes.nodes[1].rootFrameId, '1:1')

  // Substring mode treats * literally
  const literalRes = findNodesEnhanced(figma, { name: '*Top bar*', name_match: 'substring' })
  assert.equal(literalRes.total, 0)

  // Paging
  const p1 = findNodesEnhanced(figma, { name: '*Top bar*', limit: 2, offset: 0 })
  assert.equal(p1.total, 3)
  assert.equal(p1.returned, 2)
  assert.equal(p1.truncated, true)
  assert.equal(p1.nextOffset, 2)
  const p2 = findNodesEnhanced(figma, { name: '*Top bar*', limit: 2, offset: 2 })
  assert.equal(p2.returned, 1)
  assert.equal(p2.truncated, false)
  assert.equal(p2.nextOffset, null)

  // Direct children vs subtree
  const direct = findNodesEnhanced(figma, { parentId: '1:1' })
  assert.equal(direct.total, 2)
  const subtree = findNodesEnhanced(figma, { rootFrameId: '1:1' })
  assert.equal(subtree.total, 3)

  // Conflict
  const conflict = findNodesEnhanced(figma, { root_id: '1:1', parent_id: '1:1' })
  assert.equal(conflict.code, 'CONFLICTING_ARGUMENTS')

  // Not a container
  const leaf = findNodesEnhanced(figma, { root_id: '1:2' })
  assert.equal(leaf.total, 0)
  assert.equal(leaf.warnings?.[0].code, 'NOT_A_CONTAINER')
})

// --- Item 7: Compact get_node ---

test('compactNodeResult leaves default untouched, strips noise in compact mode, and enforces fields', () => {
  const raw = {
    id: '1:1',
    name: 'Card',
    type: 'FRAME',
    parent: { id: '0:0', name: 'Page 1', type: 'PAGE' },
    x: 10,
    y: 20,
    width: 300,
    height: 180,
    opacity: 1,
    visible: true,
    rotation: 0,
    blendMode: 'NORMAL',
    locked: false,
    fillGeometry: [{ path: 'M0 0' }],
    strokeGeometry: [],
    emptyStr: '',
    nullable: null,
    children: [
      { id: '1:2', name: 'Title', type: 'TEXT', opacity: 1, visible: true, characters: 'Hi', vectorNetwork: {} },
    ],
  }

  assert.equal(compactNodeResult(raw), raw)

  const compact = compactNodeResult(raw, { compact: true })
  assert.equal('opacity' in compact, false)
  assert.equal('visible' in compact, false)
  assert.equal('fillGeometry' in compact, false)
  assert.equal('emptyStr' in compact, false)
  assert.equal('nullable' in compact, false)
  assert.equal(compact.width, 300)
  assert.equal('vectorNetwork' in compact.children[0], false)

  const fields = compactNodeResult(raw, { fields: ['x', 'y'] })
  assert.deepEqual(Object.keys(fields).sort(), ['id', 'name', 'parent', 'type', 'x', 'y'])

  const badField = compactNodeResult(raw, { fields: ['xx'] })
  assert.equal(badField.code, 'UNKNOWN_FIELD')
  assert.equal(badField.suggestions[0], 'x')
})

// --- Item 6: Reflow helper ---

test('resizeNodeWithReflow pushes siblings below, skips straddling edge, respects auto layout and dry_run', () => {
  const makeNode = (id, name, y, height, extra = {}) => ({
    id,
    name,
    type: 'FRAME',
    x: 0,
    y,
    width: 390,
    height,
    resize(w, h) {
      this.width = w
      this.height = h
    },
    ...extra,
  })
  const parent = { id: '0:1', name: 'Screen', type: 'FRAME', layoutMode: 'NONE', children: [] }
  const cover = makeNode('1:1', 'Cover', 0, 180, { parent })
  const badge = makeNode('1:2', 'Badge', 160, 40, { parent }) // straddles 180
  const card = makeNode('1:3', 'Card', 200, 120, { parent }) // below 180
  const above = makeNode('1:4', 'Nav', -40, 40, { parent }) // above 0
  parent.children = [cover, badge, card, above]

  const figma = { getNodeById: (id) => parent.children.find((n) => n.id === id) ?? null }

  // dry_run
  const dry = resizeNodeWithReflow(figma, { id: '1:1', height: 260, reflow: 'push_below', dry_run: true })
  assert.equal(dry.reflow?.delta_y, 80)
  assert.equal(dry.reflow?.moved.length, 1)
  assert.equal(dry.reflow?.skipped[0].reason, 'straddles_edge')
  assert.equal(cover.height, 180)
  assert.equal(card.y, 200)

  // actual grow
  const grown = resizeNodeWithReflow(figma, { id: '1:1', height: 260, reflow: 'push_below' })
  assert.equal(grown.reflow?.delta_y, 80)
  assert.equal(cover.height, 260)
  assert.equal(card.y, 280)
  assert.equal(badge.y, 160) // untouched
  assert.equal(above.y, -40) // untouched

  // shrink back
  const shrunk = resizeNodeWithReflow(figma, { id: '1:1', height: 180, reflow: 'push_below' })
  assert.equal(shrunk.reflow?.delta_y, -80)
  assert.equal(card.y, 200)

  // auto layout parent skips moving
  parent.layoutMode = 'VERTICAL'
  const al = resizeNodeWithReflow(figma, { id: '1:1', height: 220, reflow: 'push_below' })
  assert.equal(al.note, 'parent auto layout reflows its children')
  assert.equal(al.reflow?.moved.length, 0)
  assert.equal(card.y, 200)
})

// --- Tool patching & stdio routing ---

test('installSpec62ToolPatches is idempotent and registers all 6 spec62_* tools', () => {
  installSpec62ToolPatches()
  installSpec62ToolPatches()
  assert.equal(ALL_TOOLS.some((t) => t.name === 'analyze_spacing'), true)
  assert.equal(ALL_TOOLS.some((t) => t.name === 'query_nodes'), true)
  assert.equal(SPEC62_MCP_TOOLS.length, 6)
  for (const t of SPEC62_MCP_TOOLS) {
    assert.equal(isSpec62McpCommand(t.name), true)
  }
  assert.equal(isSpec62MutatingCommand('spec62_batch_update'), true)
  assert.equal(isSpec62MutatingCommand('spec62_find_nodes'), false)
})

test('coreOutput forwards companion warnings JSON block beside image without breaking image-only replies', () => {
  const imgOnly = coreOutput({
    content: [{ type: 'image', mimeType: 'image/png', data: 'AQID' }],
  })
  assert.deepEqual(imgOnly, { mimeType: 'image/png', base64: 'AQID', byteLength: 3 })

  const withWarnings = coreOutput({
    content: [
      { type: 'image', mimeType: 'image/png', data: 'AQID' },
      { type: 'text', text: JSON.stringify({ warnings: [{ code: 'MISSING_GLYPH', node_id: '1:1' }] }) },
    ],
  })
  assert.equal(withWarnings.warnings?.length, 1)
  assert.equal(withWarnings.warnings[0].code, 'MISSING_GLYPH')
})

test('routeRpc filters list_recent_documents on disk and preserves no-arg output', async () => {
  const files = [
    { path: 'a.fig', name: 'a.fig', updated_at: '2026-01-01T00:00:00.000Z' },
    { path: 'b.fig', name: 'b.fig', updated_at: '2026-01-02T00:00:00.000Z' },
  ]
  const deps = {
    blankDocument: async () => new Uint8Array(),
    liveReachable: async () => false,
    routeTool: () => ({ kind: 'disk' }),
    callLive: async () => ({}),
    vault: {
      listDesignFiles: () => files.map((f) => f.path),
      listRecentFiles: () => files,
      createDocumentFile: () => 'x.fig',
      readDocumentFile: () => ({ file: 'a.fig', data: new Uint8Array() }),
      writeDocumentFile: () => {},
    },
    executeTool: async () => ({ output: {} }),
  }

  const all = await routeRpc(deps, 0, { command: 'list_recent_documents', args: {} })
  assert.deepEqual(all, { ok: true, result: { files } })

  const filtered = await routeRpc(deps, 0, { command: 'list_recent_documents', args: { document_id: 'a.fig' } })
  assert.deepEqual(filtered, { ok: true, result: { files: [files[0]] } })

  await assert.rejects(
    () => routeRpc(deps, 0, { command: 'list_recent_documents', args: { document_id: 'missing.fig' } }),
    /NOT_FOUND.*list_recent_documents with no arguments/,
  )
})

test('executeSpec62Command dispatches spec62_check_glyphs cleanly', async () => {
  const res = await executeSpec62Command(
    { currentPage: { id: '0:0', name: 'P', type: 'PAGE', children: [] }, getNodeById: () => null },
    'spec62_check_glyphs',
    {
      nodes: [
        {
          id: '1:5',
          name: 'Cyr',
          text: 'Ж',
          fontFamily: 'Inter',
          fontStyle: 'Regular',
          lines: [{ textRange: { last: 2 }, runs: [{ glyphs: new Uint16Array([0]), offsets: new Uint32Array([0]) }] }],
        },
      ],
    },
  )
  assert.equal(res.warnings.length, 1)
  assert.equal(res.lint_issues.length, 1)
  assert.equal(res.lint_issues[0].ruleId, 'missing-glyph')
})

test('createGraphGlyphChecker scopes descendant text nodes under frame ids and emits Spec 63 GlyphIssues', async () => {
  const nodes = new Map([
    ['frame-1', { id: 'frame-1', name: 'Login', type: 'FRAME', visible: true, childIds: ['txt-1', 'txt-hidden'] }],
    ['txt-1', { id: 'txt-1', name: 'Title', type: 'TEXT', visible: true, text: 'Ж', childIds: [] }],
    ['txt-hidden', { id: 'txt-hidden', name: 'Hidden', type: 'TEXT', visible: false, text: 'Ж', childIds: [] }],
    ['txt-outside', { id: 'txt-outside', name: 'Outside', type: 'TEXT', visible: true, text: 'Ж', childIds: [] }],
  ])
  const graph = { getNode: (id) => nodes.get(id) }
  const checker = createGraphGlyphChecker({
    shapeTextNodes: async (_g, entries) =>
      entries.map(({ node, path }) => ({
        id: node.id,
        name: node.name,
        path,
        text: node.text,
        fontFamily: 'Inter',
        fontStyle: 'Regular',
        lines: [{ textRange: { last: 2 }, runs: [{ glyphs: new Uint16Array([0]), offsets: new Uint32Array([0]) }] }],
      })),
  })
  const result = await checker(graph, ['frame-1'])
  assert.equal(result.status, 'fail')
  assert.equal(result.issues.length, 1)
  assert.equal(result.issues[0].check, 'glyph')
  assert.equal(result.issues[0].severity, 'error')
  assert.equal(result.issues[0].nodeId, 'txt-1')
  assert.equal(result.issues[0].path, 'Login / Title')
})
