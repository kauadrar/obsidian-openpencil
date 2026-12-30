import test from 'node:test'
import assert from 'node:assert/strict'
import { createDocumentGraph, createEditor } from '@open-pencil/core'
import { exportFigFile } from '@open-pencil/core/io/formats/fig'
import { ALL_TOOLS, toolStandardJSONSchema } from '@open-pencil/core/tools'
import { FigmaAPI } from '@open-pencil/core/figma-api'
import {
  ACTION_OPTIONS,
  ANIMATION_OPTIONS,
  CONDITION_OPERATOR_OPTIONS,
  DIRECTION_OPTIONS,
  EASING_OPTIONS,
  normalizeEnumInput,
  normalizeScrollBehaviorInput,
  OVERFLOW_DIRECTION_OPTIONS,
  OVERLAY_POSITION_OPTIONS,
  PROPAGATE_MATCH_BY_OPTIONS,
  requiresDestination,
  requiresFrameDestination,
  requiresNodeInFrame,
  SCROLL_AXIS_OPTIONS,
  SCROLL_BEHAVIOR_OPTIONS,
  TRIGGER_OPTIONS,
  stripTrigger,
} from '../src/editor/prototype/interactions.ts'
import {
  readNodeInteractions,
  readOverflowDirection,
  readScrollBehavior,
  resolvePresentationSettings,
  writeNodeInteractions,
  writeNodeScrollSettings,
  writePagePrototypeData,
} from '../src/editor/prototype/persist.ts'
import {
  normalizePrototypeToolArgs,
  PROTOTYPE_MCP_TOOLS,
} from '../src/editor/prototype/mcp/tools.ts'
import { executePrototypeMcpCommand } from '../src/editor/prototype/mcp/handle.ts'
import {
  ProtoMcpError,
  validateAction,
  validateAnimation,
  validateOverflowDirection,
  validatePropagateMatchBy,
  validateScreenshotScale,
  validateScrollBehavior,
  validateTrigger,
} from '../src/editor/prototype/mcp/validate.ts'
import {
  installSpec64NodeScrollPatches,
} from '../src/editor/prototype/mcp/node-scroll.ts'
import {
  computeFramePlacement,
  computeMaxScroll,
  computeScrolledPosition,
  computeScrollToOffset,
  createPresentSessionState,
  detectOnScrollTriggers,
  evaluateCondition,
  resolveBoundFillColorHex,
  resolveEffectiveOverflow,
  setSessionVariableMode,
} from '../src/editor/prototype/present/runtime.ts'
import {
  createPresentNavState,
  navigateTo,
  setFrameScroll,
} from '../src/editor/prototype/present/history.ts'
import {
  registerPresentController,
  unregisterPresentController,
} from '../src/editor/prototype/present/controller.ts'
import { executeHeadlessTool } from '../src/stdio/headless.ts'
import { LIVE_ONLY_TOOLS, routeTool } from '../src/stdio/route.ts'

function solidFill(r, g, b, opacity = 1, a = 1) {
  return { type: 'SOLID', color: { r, g, b, a }, opacity, visible: true }
}

async function expectCode(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof ProtoMcpError, `Expected ProtoMcpError(${code}), got ${err}`)
    assert.equal(err.code, code, `Expected ${code}, got ${err.code}: ${err.message}`)
    return true
  })
}

function makeFixture() {
  const graph = createDocumentGraph('spec64', 'light')
  const editor = createEditor({ graph })
  const page = graph.getPages()[0]
  return { graph, editor, page }
}

// ---------------------------------------------------------------------------
// 1. SCROLL_TO (P0 #1)
// ---------------------------------------------------------------------------
test('AC-64-01: SCROLL_TO helpers, write validation, scroll offset, and audit exclusion', async () => {
  assert.equal(requiresDestination('SCROLL_TO'), true)
  assert.equal(requiresFrameDestination('SCROLL_TO'), false)
  assert.equal(requiresNodeInFrame('SCROLL_TO'), true)
  assert.equal(requiresNodeInFrame('NAVIGATE'), false)

  const { graph, editor, page } = makeFixture()
  const screen = graph.createNode('FRAME', page.id, { name: 'Home', x: 0, y: 0, width: 390, height: 844 })
  const other = graph.createNode('FRAME', page.id, { name: 'Other', x: 500, y: 0, width: 390, height: 844 })
  const banner = graph.createNode('RECTANGLE', screen.id, { name: 'Banner', x: 0, y: 600, width: 390, height: 500 })
  const outsideChild = graph.createNode('RECTANGLE', other.id, { name: 'Outside', x: 0, y: 100, width: 100, height: 40 })
  const goBtn = graph.createNode('RECTANGLE', screen.id, { name: 'Go', x: 20, y: 20, width: 100, height: 44 })

  await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: screen.id, name: 'Main' })

  // Missing destinationId -> INVALID_ACTION
  await expectCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: goBtn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'SCROLL_TO' },
    }),
    'INVALID_ACTION',
  )

  // Owning frame NONE -> SCROLL_REQUIRES_SCROLLING_FRAME
  await expectCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: goBtn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'SCROLL_TO', destinationId: banner.id },
    }),
    'SCROLL_REQUIRES_SCROLLING_FRAME',
  )

  writeNodeScrollSettings(graph, screen.id, { overflowDirection: 'VERTICAL' })

  // Outside frame -> SCROLL_TARGET_NOT_IN_FRAME
  await expectCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: goBtn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'SCROLL_TO', destinationId: outsideChild.id },
    }),
    'SCROLL_TARGET_NOT_IN_FRAME',
  )

  // Top-level frame -> SCROLL_TARGET_IS_FRAME
  await expectCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: goBtn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'SCROLL_TO', destinationId: other.id },
    }),
    'SCROLL_TARGET_IS_FRAME',
  )

  // Valid SCROLL_TO inside scrolling frame
  const added = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: screen.id,
    trigger: { type: 'AFTER_DELAY', delayMs: 1000 },
    action: { type: 'SCROLL_TO', destinationId: banner.id },
  })
  assert.equal(added.output.action.type, 'SCROLL_TO')
  assert.equal(added.output.action.destinationId, banner.id)

  // Runtime scroll offset calculation clamps to [0, maxScroll] and keeps currentFrameId
  const offset = computeScrollToOffset(graph, screen.id, banner.id, 390, 844, 'VERTICAL')
  assert.equal(offset.x, 0)
  assert.equal(offset.y, 256) // maxY=1100 - viewportH=844 = 256

  let nav = createPresentNavState(screen.id)
  nav = setFrameScroll(nav, screen.id, offset)
  assert.equal(nav.currentFrameId, screen.id)
  assert.deepEqual(nav.scroll[screen.id], { x: 0, y: 256 })

  // Navigating away resets scroll offset
  nav = navigateTo(nav, other.id)
  assert.equal(nav.currentFrameId, other.id)
  assert.equal(nav.scroll[screen.id], undefined)

  // Audit ignores SCROLL_TO targets as frames / dead ends
  const audit = await executePrototypeMcpCommand(editor, 'prototype_audit', {})
  assert.equal(audit.output.source, 'live')
  assert.equal(audit.output.deadEnds.some((f) => f.frameId === banner.id), false)
  assert.equal(audit.output.flows[0].reachableFrameIds.includes(banner.id), false)
})

// ---------------------------------------------------------------------------
// 2. prototype_propagate_interactions (P0 #2)
// ---------------------------------------------------------------------------
test('AC-64-02: propagate matches only strict matching descendants, never roots', async () => {
  const { graph, editor, page } = makeFixture()
  const s1 = graph.createNode('FRAME', page.id, { name: 'Screen A', x: 0, y: 0, width: 390, height: 844 })
  const s2 = graph.createNode('FRAME', page.id, { name: 'Screen B', x: 450, y: 0, width: 390, height: 844 })
  const s3 = graph.createNode('FRAME', page.id, { name: 'Screen C', x: 900, y: 0, width: 390, height: 844 })
  const tabBarRoot = graph.createNode('FRAME', page.id, { name: 'Tab Bar', x: 0, y: 900, width: 390, height: 80 })
  const srcTopBar = graph.createNode('FRAME', page.id, { name: 'Top bar', x: 500, y: 900, width: 390, height: 60 })

  const t1 = graph.createNode('FRAME', s1.id, { name: 'Top bar', x: 0, y: 0, width: 390, height: 60 })
  const t2 = graph.createNode('FRAME', s2.id, { name: 'Top bar', x: 0, y: 0, width: 390, height: 60 })
  const t3 = graph.createNode('FRAME', s3.id, { name: 'Top bar', x: 0, y: 0, width: 390, height: 60 })
  const trailingSpace = graph.createNode('FRAME', s3.id, { name: 'Top bar ', x: 0, y: 80, width: 390, height: 60 })

  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: srcTopBar.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'BACK' },
  })

  // Missing targetScope -> INVALID_INPUT
  await expectCode(
    executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', {
      sourceNodeId: srcTopBar.id,
      matchBy: 'name',
    }),
    'INVALID_INPUT',
  )

  // Empty targetScope -> INVALID_INPUT
  await expectCode(
    executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', {
      sourceNodeId: srcTopBar.id,
      targetScope: [],
      matchBy: 'name',
    }),
    'INVALID_INPUT',
  )

  // Dry run and apply match identically
  const dry = await executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', {
    sourceNodeId: srcTopBar.id,
    targetScope: [s1.id, s2.id, s3.id, tabBarRoot.id],
    matchBy: 'name',
    dryRun: true,
  })
  assert.equal(dry.mutates, false)
  assert.equal(dry.output.matched, 3)
  assert.deepEqual(new Set(dry.output.candidateIds), new Set([t1.id, t2.id, t3.id]))

  const applied = await executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', {
    sourceNodeId: srcTopBar.id,
    targetScope: [s1.id, s2.id, s3.id, tabBarRoot.id],
    matchBy: 'name',
  })
  assert.equal(applied.mutates, true)
  assert.equal(applied.output.matched, 3)
  assert.deepEqual(new Set(applied.output.candidateIds), new Set([t1.id, t2.id, t3.id]))
  assert.equal(readNodeInteractions(graph, t1.id).length, 1)
  assert.equal(readNodeInteractions(graph, t2.id).length, 1)
  assert.equal(readNodeInteractions(graph, t3.id).length, 1)
  assert.equal(readNodeInteractions(graph, trailingSpace.id).length, 0)
  assert.equal(readNodeInteractions(graph, s1.id).length, 0)
  assert.equal(readNodeInteractions(graph, tabBarRoot.id).length, 0)

  // Zero matches -> success with matched: 0
  const noneSrc = graph.createNode('RECTANGLE', s1.id, { name: 'NoMatchesHere', x: 10, y: 10, width: 10, height: 10 })
  const zero = await executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', {
    sourceNodeId: noneSrc.id,
    targetScope: [s2.id],
    matchBy: 'name',
  })
  assert.equal(zero.mutates, false)
  assert.equal(zero.output.matched, 0)
})

// ---------------------------------------------------------------------------
// 3. New action & trigger types (SET_VARIABLE, CHANGE_TO, CONDITIONAL, ON_SCROLL)
// ---------------------------------------------------------------------------
test('AC-64-03: new action/trigger enums, validation, and Present runtime', async () => {
  const { graph, editor, page } = makeFixture()
  const addTool = PROTOTYPE_MCP_TOOLS.find((t) => t.name === 'prototype_add_interaction')
  const jsonSchema = toolStandardJSONSchema(addTool.schema)['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
  assert.ok(jsonSchema.properties.action.properties.type.enum.includes('SET_VARIABLE'))
  assert.ok(jsonSchema.properties.action.properties.type.enum.includes('CHANGE_TO'))
  assert.ok(jsonSchema.properties.action.properties.type.enum.includes('CONDITIONAL'))
  assert.ok(jsonSchema.properties.trigger.properties.type.enum.includes('ON_SCROLL'))

  const col = graph.createCollection('App')
  const flagVar = graph.createVariable('isOpen', 'BOOLEAN', col.id, false)
  const frameA = graph.createNode('FRAME', page.id, { name: 'A', x: 0, y: 0, width: 390, height: 844 })
  const frameB = graph.createNode('FRAME', page.id, { name: 'B', x: 450, y: 0, width: 390, height: 844 })
  const compA = graph.createNode('COMPONENT', page.id, { name: 'CompA', x: 0, y: 920, width: 100, height: 40 })
  const compB = graph.createNode('COMPONENT', page.id, { name: 'CompB', x: 140, y: 920, width: 100, height: 40 })
  const inst = graph.createInstance(compA.id, page.id, { name: 'Inst', x: 280, y: 920 })

  // SET_VARIABLE type mismatch
  await expectCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: frameA.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'SET_VARIABLE', variable: { variableId: flagVar.id, value: 'nope' } },
    }),
    'TYPE_MISMATCH',
  )

  // SET_VARIABLE valid
  const setVarRes = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: frameA.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'SET_VARIABLE', variable: { variableId: flagVar.id, value: true } },
  })
  assert.equal(setVarRes.output.action.variable.value, true)

  // CHANGE_TO on non-instance -> NOT_AN_INSTANCE
  await expectCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: frameA.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'CHANGE_TO', componentId: compB.id },
    }),
    'NOT_AN_INSTANCE',
  )

  // CHANGE_TO on instance -> valid, does not mutate document bytes
  const changeRes = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: inst.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'CHANGE_TO', componentId: compB.id },
  })
  assert.equal(changeRes.output.action.componentId, compB.id)
  const beforeBytes = await exportFigFile(graph, { documentName: 'unchanged' })
  const session = createPresentSessionState(graph)
  session.instanceOverrides.set(inst.id, compB.id)
  const afterBytes = await exportFigFile(graph, { documentName: 'unchanged' })
  assert.deepEqual(afterBytes, beforeBytes)

  // CONDITIONAL nesting depth > 2 -> CONDITIONAL_TOO_DEEP
  assert.throws(
    () =>
      validateAction(
        graph,
        page.id,
        {
          type: 'CONDITIONAL',
          condition: { variableId: flagVar.id, operator: 'EQ', value: true },
          ifActions: [
            {
              type: 'CONDITIONAL',
              condition: { variableId: flagVar.id, operator: 'EQ', value: true },
              ifActions: [
                {
                  type: 'CONDITIONAL',
                  condition: { variableId: flagVar.id, operator: 'EQ', value: true },
                  ifActions: [{ type: 'NAVIGATE', destinationId: frameB.id }],
                },
              ],
            },
          ],
        },
        frameA.id,
      ),
    (err) => err instanceof ProtoMcpError && err.code === 'CONDITIONAL_TOO_DEEP',
  )

  // CONDITIONAL evaluation: unset -> false, set -> true
  assert.equal(evaluateCondition(session, { variableId: 'missing_var', operator: 'EQ', value: true }), false)
  session.variables[flagVar.id] = true
  assert.equal(evaluateCondition(session, { variableId: flagVar.id, operator: 'EQ', value: true }), true)

  // ON_SCROLL threshold crossing fires once, resets below threshold
  const scrollTrig = validateTrigger({ type: 'ON_SCROLL', scrollAxis: 'vertical', scrollThresholdPx: 100 })
  assert.equal(scrollTrig.scrollAxis, 'VERTICAL')
  assert.equal(scrollTrig.scrollThresholdPx, 100)
  assert.throws(() => validateTrigger({ type: 'ON_SCROLL', scrollThresholdPx: -1 }), /INVALID_INPUT/)

  const scrollIx = [{ id: 's1', trigger: scrollTrig, action: { type: 'BACK' }, animation: { type: 'INSTANT', durationMs: 0, easing: 'LINEAR' } }]
  assert.equal(detectOnScrollTriggers(scrollIx, session, { x: 0, y: 50 }).length, 0)
  assert.equal(detectOnScrollTriggers(scrollIx, session, { x: 0, y: 120 }).length, 1)
  assert.equal(detectOnScrollTriggers(scrollIx, session, { x: 0, y: 200 }).length, 0)
  assert.equal(detectOnScrollTriggers(scrollIx, session, { x: 0, y: 80 }).length, 0)
  assert.equal(detectOnScrollTriggers(scrollIx, session, { x: 0, y: 101 }).length, 1)
})

// ---------------------------------------------------------------------------
// 4. Case-insensitive enum normalization
// ---------------------------------------------------------------------------
test('AC-64-04: normalizeEnumInput normalizes every enum field case-insensitively', () => {
  assert.equal(normalizeEnumInput('On Click'), 'ON_CLICK')
  assert.equal(normalizeEnumInput('on-click'), 'ON_CLICK')
  assert.equal(normalizeEnumInput('  open_overlay '), 'OPEN_OVERLAY')
  assert.equal(normalizeScrollBehaviorInput('sticky'), 'STICKY_SCROLLS')
  assert.equal(normalizeEnumInput(123), 123)

  for (const t of TRIGGER_OPTIONS.map((o) => o.value)) {
    assert.equal(normalizeEnumInput(t.toLowerCase()), t)
  }
  for (const a of ACTION_OPTIONS.map((o) => o.value)) {
    assert.equal(normalizeEnumInput(a.toLowerCase()), a)
  }
  for (const anim of ANIMATION_OPTIONS.map((o) => o.value)) {
    assert.equal(normalizeEnumInput(anim.toLowerCase()), anim)
  }
  for (const d of DIRECTION_OPTIONS.map((o) => o.value)) {
    assert.equal(normalizeEnumInput(d.toLowerCase()), d)
  }
  for (const e of EASING_OPTIONS.map((o) => o.value)) {
    assert.equal(normalizeEnumInput(e.toLowerCase()), e)
  }
  for (const p of OVERLAY_POSITION_OPTIONS) {
    assert.equal(normalizeEnumInput(p.toLowerCase()), p)
  }
  for (const o of OVERFLOW_DIRECTION_OPTIONS) {
    assert.equal(validateOverflowDirection(o.toLowerCase()), o)
  }
  for (const s of SCROLL_BEHAVIOR_OPTIONS) {
    assert.equal(validateScrollBehavior(s.toLowerCase()), s)
  }
  for (const m of PROPAGATE_MATCH_BY_OPTIONS) {
    assert.equal(validatePropagateMatchBy(m.toLowerCase()), m)
  }
  for (const ax of SCROLL_AXIS_OPTIONS) {
    assert.equal(normalizeEnumInput(ax.toLowerCase()), ax)
  }
  for (const op of CONDITION_OPERATOR_OPTIONS) {
    assert.equal(normalizeEnumInput(op.toLowerCase()), op)
  }

  const normalized = normalizePrototypeToolArgs({
    trigger: { type: 'on_click' },
    action: { type: 'open_overlay', overlay: { position: 'center' } },
    animation: { type: 'dissolve' },
  })
  assert.equal(normalized.trigger.type, 'ON_CLICK')
  assert.equal(normalized.action.type, 'OPEN_OVERLAY')
  assert.equal(normalized.action.overlay.position, 'CENTER')
  assert.equal(normalized.animation.type, 'DISSOLVE')

  assert.equal(validateAnimation({ type: 'dissolve' }).type, 'DISSOLVE')
  assert.throws(() => validateTrigger({ type: 'ON_CLICKX' }), /ON_CLICK/)
})

// ---------------------------------------------------------------------------
// 5. overflowDirection and FIXED / STICKY_SCROLLS
// ---------------------------------------------------------------------------
test('AC-64-05: overflowDirection and scrollBehavior on update_node/get_node and scroll math', async () => {
  installSpec64NodeScrollPatches()
  const { graph, page } = makeFixture()
  const figma = new FigmaAPI(graph)
  const frame = graph.createNode('FRAME', page.id, { name: 'ScrollFrame', x: 0, y: 0, width: 390, height: 844 })
  const rect = graph.createNode('RECTANGLE', frame.id, { name: 'TopBar', x: 0, y: 100, width: 390, height: 60 })

  const updateTool = ALL_TOOLS.find((t) => t.name === 'update_node')
  const getTool = ALL_TOOLS.find((t) => t.name === 'get_node')

  // Setting FIXED on child of NONE frame -> SCROLL_REQUIRES_SCROLLING_FRAME
  await assert.rejects(
    () => Promise.resolve(updateTool.execute(figma, { id: rect.id, scrollBehavior: 'FIXED' })),
    (err) => err instanceof ProtoMcpError && err.code === 'SCROLL_REQUIRES_SCROLLING_FRAME',
  )

  // Setting overflowDirection on rectangle -> NOT_A_FRAME
  await assert.rejects(
    () => Promise.resolve(updateTool.execute(figma, { id: rect.id, overflowDirection: 'vertical' })),
    (err) => err instanceof ProtoMcpError && err.code === 'NOT_A_FRAME',
  )

  // Setting overflowDirection on frame -> stores VERTICAL
  const upFrame = await updateTool.execute(figma, { id: frame.id, overflowDirection: 'vertical' })
  assert.equal(upFrame.overflowDirection, 'VERTICAL')
  assert.equal(readOverflowDirection(graph, frame.id), 'VERTICAL')

  const gotFrame = await getTool.execute(figma, { id: frame.id })
  assert.equal(gotFrame.overflowDirection, 'VERTICAL')

  // Setting scrollBehavior: "STICKY" -> stores STICKY_SCROLLS
  const upRect = await updateTool.execute(figma, { id: rect.id, scrollBehavior: 'STICKY' })
  assert.equal(upRect.scrollBehavior, 'STICKY_SCROLLS')
  assert.equal(readScrollBehavior(graph, rect.id), 'STICKY_SCROLLS')

  // Scroll down 300px: STICKY stays at y=0, FIXED stays at base y=100, SCROLLS moves to y=-200
  assert.deepEqual(computeScrolledPosition(0, 100, { x: 0, y: 300 }, 'STICKY_SCROLLS'), { x: 0, y: 0 })
  assert.deepEqual(computeScrolledPosition(0, 100, { x: 0, y: 300 }, 'FIXED'), { x: 0, y: 100 })
  assert.deepEqual(computeScrolledPosition(0, 100, { x: 0, y: 300 }, 'SCROLLS'), { x: 0, y: -200 })

  // Reverting frame to NONE while child is STICKY_SCROLLS -> SCROLL_REQUIRES_SCROLLING_FRAME
  await assert.rejects(
    () => Promise.resolve(updateTool.execute(figma, { id: frame.id, overflowDirection: 'NONE' })),
    (err) => err instanceof ProtoMcpError && err.code === 'SCROLL_REQUIRES_SCROLLING_FRAME',
  )
})

// ---------------------------------------------------------------------------
// 6. prototype_audit offline fallback
// ---------------------------------------------------------------------------
test('AC-64-06: prototype_audit offline disk fallback and DOC_NOT_OPEN parse error', async () => {
  assert.equal(LIVE_ONLY_TOOLS.has('prototype_audit'), false)
  assert.equal(routeTool('prototype_audit', false, false).kind, 'disk')

  const { graph, page } = makeFixture()
  const frame = graph.createNode('FRAME', page.id, { name: 'Home', x: 0, y: 0, width: 390, height: 844 })
  writePagePrototypeData(graph, page.id, {
    flows: [{ id: 'f1', name: 'Main', startNodeId: frame.id }],
    settings: {},
  })
  const bytes = await exportFigFile(graph, { documentName: 'audit-disk' })
  // Check fig-kiwi header compatibility; note: some Node builds emit zeroed header in exportFigFile zip
  const savedAt = '2026-12-30T12:00:00.000Z'
  const { unzipSync, zipSync } = await import('fflate')
  const entries = unzipSync(bytes)
  const canvas = entries['canvas.fig']
  const magic = new TextEncoder().encode('fig-kiwi')
  const normalizedBytes =
    canvas && canvas.length >= 8 && canvas[0] === 0
      ? zipSync({
          ...entries,
          'canvas.fig': new Uint8Array([...magic, ...canvas.subarray(8)]),
        })
      : bytes
  const res = await executeHeadlessTool(normalizedBytes, 'fig', 'prototype_audit', {}, { documentPath: 'audit.fig', savedAt })
  assert.equal(res.output.source, 'disk')
  assert.equal(res.output.savedAt, savedAt)
  assert.equal(res.output.summary.frames, 1)

  // Corrupt file -> DOC_NOT_OPEN with reason: PARSE_FAILED
  await expectCode(
    executeHeadlessTool(new Uint8Array([1, 2, 3, 4]), 'fig', 'prototype_audit', {}, { documentPath: 'corrupt.fig' }),
    'DOC_NOT_OPEN',
  )
})

// ---------------------------------------------------------------------------
// 7. SET_VARIABLE_MODE scoped mode switch
// ---------------------------------------------------------------------------
test('AC-64-07: SET_VARIABLE_MODE switches mode for scoped subtree only without mutating doc', async () => {
  const { graph, editor, page } = makeFixture()
  const col = graph.createCollection('Theme')
  const lightModeId = col.modes[0].modeId
  graph.addMode(col.id, 'Dark')
  const darkModeId = col.modes[col.modes.length - 1].modeId
  const bgVar = graph.createVariable('bg', 'COLOR', col.id, { r: 1, g: 1, b: 1, a: 1 })
  bgVar.valuesByMode[darkModeId] = { r: 0x10 / 255, g: 0x0e / 255, b: 0x0c / 255, a: 1 }

  const scopedFrame = graph.createNode('FRAME', page.id, { name: 'Scoped', x: 0, y: 0, width: 390, height: 844 })
  const scopedRect = graph.createNode('RECTANGLE', scopedFrame.id, { name: 'Box', x: 10, y: 10, width: 100, height: 100 })
  const siblingFrame = graph.createNode('FRAME', page.id, { name: 'Sibling', x: 450, y: 0, width: 390, height: 844 })
  const siblingRect = graph.createNode('RECTANGLE', siblingFrame.id, { name: 'SibBox', x: 10, y: 10, width: 100, height: 100 })
  graph.updateNode(scopedRect.id, { boundVariables: { 'fills/0/color': bgVar.id } })
  graph.updateNode(siblingRect.id, { boundVariables: { 'fills/0/color': bgVar.id } })

  // Invalid modeId -> MODE_NOT_FOUND
  await expectCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: scopedFrame.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'SET_VARIABLE_MODE', collectionId: col.id, modeId: 'nonexistent' },
    }),
    'MODE_NOT_FOUND',
  )

  const before = await exportFigFile(graph, { documentName: 'modes' })
  const session = createPresentSessionState(graph)
  assert.equal(resolveBoundFillColorHex(graph, session, scopedRect.id), '#FFFFFF')
  assert.equal(resolveBoundFillColorHex(graph, session, siblingRect.id), '#FFFFFF')

  setSessionVariableMode(session, col.id, darkModeId, scopedFrame.id)
  assert.equal(resolveBoundFillColorHex(graph, session, scopedRect.id), '#100E0C')
  assert.equal(resolveBoundFillColorHex(graph, session, siblingRect.id), '#FFFFFF')
  assert.notEqual(lightModeId, darkModeId)

  const after = await exportFigFile(graph, { documentName: 'modes' })
  assert.deepEqual(after, before)
})

// ---------------------------------------------------------------------------
// 8. Present default backdrop
// ---------------------------------------------------------------------------
test('AC-64-08: Present backdrop infers start frame opaque solid fill before #1E1E1E', () => {
  const { graph, page } = makeFixture()
  graph.createNode('FRAME', page.id, {
    name: 'DarkMobile',
    x: 0,
    y: 0,
    width: 390,
    height: 844,
    fills: [solidFill(0x10 / 255, 0x0e / 255, 0x0c / 255)],
  })
  const r1 = resolvePresentationSettings(graph, page.id)
  assert.equal(r1.device.name, 'iPhone 14')
  assert.equal(r1.backdropColor, '#100E0C')
  assert.equal(r1.source.backdrop, 'inferred')

  // Stored backdrop wins
  writePagePrototypeData(graph, page.id, { flows: [], settings: { backgroundColor: '#FFFFFF' } })
  const r2 = resolvePresentationSettings(graph, page.id)
  assert.equal(r2.backdropColor, '#FFFFFF')
  assert.equal(r2.source.backdrop, 'stored')
})

// ---------------------------------------------------------------------------
// 9. prototype_present_screenshot scale validation & metadata
// ---------------------------------------------------------------------------
test('AC-64-09: screenshot scale accepts decimals 1..3 and rejects out-of-range/non-numbers', async () => {
  assert.equal(validateScreenshotScale(undefined), 1)
  assert.equal(validateScreenshotScale(1.5), 1.5)
  assert.equal(validateScreenshotScale(3), 3)
  assert.throws(() => validateScreenshotScale(0), (e) => e instanceof ProtoMcpError && e.code === 'SCALE_OUT_OF_RANGE')
  assert.throws(() => validateScreenshotScale(3.01), (e) => e instanceof ProtoMcpError && e.code === 'SCALE_OUT_OF_RANGE')
  assert.throws(() => validateScreenshotScale('2'), (e) => e instanceof ProtoMcpError && e.code === 'INVALID_INPUT')

  const shotTool = PROTOTYPE_MCP_TOOLS.find((t) => t.name === 'prototype_present_screenshot')
  const jsonSchema = toolStandardJSONSchema(shotTool.schema)['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
  assert.equal(jsonSchema.properties.scale.type, 'number')
  assert.equal(jsonSchema.properties.scale.minimum, 1)
  assert.equal(jsonSchema.properties.scale.maximum, 3)

  const { editor, graph, page } = makeFixture()
  const frame = graph.createNode('FRAME', page.id, { name: 'Home', x: 0, y: 0, width: 100, height: 200 })
  let lastScale = null
  const mockCtrl = {
    open: () => ({ running: true, flowId: null, currentFrameId: frame.id }),
    close: () => {},
    back: () => ({ moved: false, currentFrameId: frame.id }),
    forward: () => ({ moved: false, currentFrameId: frame.id }),
    restart: () => ({ currentFrameId: frame.id }),
    switchFlow: () => ({ flowId: 'f1', currentFrameId: frame.id }),
    setControlsVisible: (v) => ({ visible: v }),
    state: () => ({ running: true, overlayStack: [], canGoBack: false, canGoForward: false }),
    screenshot: async (opts) => {
      lastScale = opts?.scale ?? 1
      return {
        __mcpImage: true,
        data: 'aW1hZ2U=',
        mimeType: 'image/png',
        meta: {
          frameId: frame.id,
          width: Math.round(frame.width * lastScale),
          height: Math.round(frame.height * lastScale),
          scale: lastScale,
          bytes: 5,
          source: 'live',
          currentFrameId: frame.id,
          overlayStack: [],
        },
      }
    },
  }
  registerPresentController(editor, mockCtrl)
  try {
    const res = await executePrototypeMcpCommand(editor, 'prototype_present_screenshot', { scale: 1.5 })
    assert.equal(res.output.__mcpImage, true)
    assert.equal(res.output.mimeType, 'image/png')
    assert.equal(res.output.meta.width, 150)
    assert.equal(res.output.meta.height, 300)
    assert.equal('data' in res.output.meta, false)
    await expectCode(executePrototypeMcpCommand(editor, 'prototype_present_screenshot', { scale: 0 }), 'SCALE_OUT_OF_RANGE')
    await expectCode(executePrototypeMcpCommand(editor, 'prototype_present_screenshot', { scale: 3.01 }), 'SCALE_OUT_OF_RANGE')
  } finally {
    unregisterPresentController(editor, mockCtrl)
  }
})

// ---------------------------------------------------------------------------
// Addendum: Oversized frames in Present anchor top-left & scroll natively
// ---------------------------------------------------------------------------
test('Spec 64 addendum: oversized frame anchors top-left (0,0) with scroll bounds and SCROLL_TO clamping', () => {
  const { graph, page } = makeFixture()
  // Repro fixture: iPhone 14 viewport (390x844), Perfil frame (390x1546), no explicit overflowDirection authored
  const perfil = graph.createNode('FRAME', page.id, { name: 'Own profile, one column', x: 0, y: 0, width: 390, height: 1546 })
  const footer = graph.createNode('RECTANGLE', perfil.id, { name: 'Footer', x: 0, y: 1400, width: 390, height: 100 })
  const topBtn = graph.createNode('RECTANGLE', perfil.id, { name: 'TopHeader', x: 0, y: 0, width: 390, height: 60 })

  const vpW = 390
  const vpH = 844

  // Anchored at top-left (y=0), NOT centered (-351)
  const placement = computeFramePlacement(perfil.width, perfil.height, vpW, vpH)
  assert.deepEqual(placement, {
    x: 0,
    y: 0,
    anchorX: 'center',
    anchorY: 'start',
    overflowX: false,
    overflowY: true,
  })

  // Fitting frame stays centered
  const fitPlacement = computeFramePlacement(320, 480, vpW, vpH)
  assert.deepEqual(fitPlacement, {
    x: 35,
    y: 182,
    anchorX: 'center',
    anchorY: 'center',
    overflowX: false,
    overflowY: false,
  })

  // Effective overflow falls back to VERTICAL even when authored overflowDirection is NONE
  const effective = resolveEffectiveOverflow('NONE', perfil.width, perfil.height, vpW, vpH)
  assert.equal(effective, 'VERTICAL')

  // Max scroll is exactly 1546 - 844 = 702
  const maxScroll = computeMaxScroll(graph, perfil.id, vpW, vpH, effective)
  assert.deepEqual(maxScroll, { x: 0, y: 702 })

  // SCROLL_TO footer clamps to 702 and keeps currentFrameId on parent frame
  const footerOffset = computeScrollToOffset(graph, perfil.id, footer.id, vpW, vpH, effective)
  assert.deepEqual(footerOffset, { x: 0, y: 702 })

  // SCROLL_TO top returns to 0
  const topOffset = computeScrollToOffset(graph, perfil.id, topBtn.id, vpW, vpH, effective, footerOffset)
  assert.deepEqual(topOffset, { x: 0, y: 0 })

  let nav = createPresentNavState(perfil.id)
  nav = setFrameScroll(nav, perfil.id, footerOffset)
  assert.equal(nav.currentFrameId, perfil.id)
  assert.deepEqual(nav.scroll[perfil.id], { x: 0, y: 702 })

  // Oversized width + height anchors at (0,0) with BOTH overflow
  const wideTall = computeFramePlacement(800, 1200, vpW, vpH)
  assert.equal(wideTall.x, 0)
  assert.equal(wideTall.y, 0)
  assert.equal(resolveEffectiveOverflow('NONE', 800, 1200, vpW, vpH), 'BOTH')
})

test('a tap that only scrolls the frame counts as moved (SCROLL_TO)', async () => {
  const { navMoved, setFrameScroll, createPresentNavState } = await import('../src/editor/prototype/present/history.ts')
  const start = createPresentNavState('0:1')
  assert.equal(navMoved(start, setFrameScroll(start, '0:1', { x: 0, y: 776 })), true)
  assert.equal(navMoved(start, setFrameScroll(start, '0:1', { x: 0, y: 0 })), false)
})

test('a trigger field that does not apply to the trigger is refused, not dropped', () => {
  const fields = { delayMs: ['AFTER_DELAY', 5], key: ['KEY', 'a'], scrollAxis: ['ON_SCROLL', 'VERTICAL'], scrollThresholdPx: ['ON_SCROLL', 100] }
  for (const [field, [owner, value]] of Object.entries(fields)) {
    for (const type of ['ON_CLICK', 'AFTER_DELAY', 'KEY', 'ON_SCROLL']) {
      const trigger = { type, ...(type === 'KEY' ? { key: 'a' } : {}), [field]: value }
      if (type === owner) assert.equal(validateTrigger(trigger)[field], value)
      else assert.throws(() => validateTrigger(trigger), /BAD_TRIGGER/, `${field} on ${type}`)
    }
  }
})

test('leftover trigger fields are dropped from stored data and from writes, but refused from a caller', () => {
  const stale = { type: 'ON_CLICK', delayMs: 800, key: 'a', scrollAxis: 'VERTICAL', scrollThresholdPx: 100 }
  assert.deepEqual(stripTrigger(stale), { type: 'ON_CLICK' })
  assert.deepEqual(stripTrigger({ ...stale, type: 'ON_SCROLL' }), { type: 'ON_SCROLL', scrollAxis: 'VERTICAL', scrollThresholdPx: 100 })
  assert.throws(() => validateTrigger(stale), /BAD_TRIGGER/)

  const graph = createDocumentGraph()
  const node = graph.createNode('FRAME', graph.getPages()[0].id, { name: 'Screen' })
  const ix = { id: 'i', trigger: stale, action: { type: 'BACK' }, animation: { type: 'INSTANT', durationMs: 0, easing: 'LINEAR' } }
  writeNodeInteractions(graph, node.id, [ix])
  const written = graph.getNode(node.id).pluginData[0]
  assert.doesNotMatch(written.value, /delayMs/)

  // As a document saved before this stored it.
  graph.updateNode(node.id, { pluginData: [{ ...written, value: JSON.stringify([ix]) }] })
  const [read] = readNodeInteractions(graph, node.id)
  assert.deepEqual(read.trigger, { type: 'ON_CLICK' })
  assert.deepEqual(validateTrigger(read.trigger), { type: 'ON_CLICK' }, 'what is read can be passed back')
})
