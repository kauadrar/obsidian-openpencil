import test from 'node:test'
import assert from 'node:assert/strict'
import { createDocumentGraph, createEditor } from '@open-pencil/core'
import { toolStandardJSONSchema } from '@open-pencil/core/tools'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import {
  ACTION_OPTIONS,
  DEVICE_PRESETS,
  TRIGGER_COMPATIBILITY_MATRIX,
  TRIGGER_OPTIONS,
} from '../src/editor/prototype/interactions.ts'
import {
  PROTO_KEY,
  readNodeInteractions,
  readPagePrototypeData,
  removeWiresTo,
  writeNodeInteractions,
} from '../src/editor/prototype/persist.ts'
import {
  PROTOTYPE_MCP_TOOLS,
} from '../src/editor/prototype/mcp/tools.ts'
import {
  executePrototypeMcpCommand,
  isPrototypeMcpCommand,
  PROTOTYPE_PRESENT_COMMANDS,
  PROTOTYPE_READ_COMMANDS,
  PROTOTYPE_WRITE_COMMANDS,
} from '../src/editor/prototype/mcp/handle.ts'
import {
  ProtoMcpError,
} from '../src/editor/prototype/mcp/validate.ts'
import { runProtoWrite } from '../src/editor/prototype/mcp/write.ts'
import {
  registerPresentController,
  registerPresentOpener,
  unregisterPresentController,
  unregisterPresentOpener,
} from '../src/editor/prototype/present/controller.ts'

function makeEditor() {
  const graph = createDocumentGraph('design', 'light')
  const editor = createEditor({ graph })
  const page = graph.getPages()[0]
  return { editor, graph, page }
}

function makeRichEditor() {
  const { editor, graph, page } = makeEditor()
  const f1 = graph.createNode('FRAME', page.id, { name: 'Home', x: 0, y: 0, width: 390, height: 844 })
  const f2 = graph.createNode('FRAME', page.id, { name: 'Detail', x: 450, y: 0, width: 390, height: 844 })
  const f3 = graph.createNode('FRAME', page.id, { name: 'Modal', x: 900, y: 0, width: 320, height: 480 })
  const btn = graph.createNode('RECTANGLE', f1.id, { name: 'CTA', x: 20, y: 20, width: 120, height: 44 })
  const label = graph.createNode('TEXT', f1.id, { name: 'Title', x: 20, y: 80, width: 120, height: 24 })
  const nestedFrame = graph.createNode('FRAME', f1.id, { name: 'Nested', x: 10, y: 140, width: 100, height: 100 })
  const comp = graph.createNode('COMPONENT', page.id, { name: 'ButtonComp', x: 0, y: 920, width: 100, height: 40 })
  const inst = graph.createInstance(comp.id, page.id, { name: 'ButtonInst', x: 140, y: 920 })
  const instChild = inst ? graph.getChildren(inst.id)[0] ?? null : null
  return { editor, graph, page, f1, f2, f3, btn, label, nestedFrame, comp, inst, instChild }
}

async function expectErrorCode(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof ProtoMcpError, `Expected ProtoMcpError, got ${err}`)
    assert.equal(err.code, code, `Expected code ${code}, got ${err.code} (${err.message})`)
    assert.ok(err.message.startsWith(`${code}: `), `Expected message prefix "${code}: ", got "${err.message}"`)
    return true
  })
}

function hasUndoSteps(editor) {
  return Boolean(editor.undo.canUndo)
}

test('command classification covers all 26 Spec 55/58/59 prototype_* commands', () => {
  const all = [
    ...PROTOTYPE_READ_COMMANDS,
    ...PROTOTYPE_WRITE_COMMANDS,
    ...PROTOTYPE_PRESENT_COMMANDS,
  ]
  assert.equal(all.length, 26)
  assert.equal(PROTOTYPE_MCP_TOOLS.length, 26)
  for (const cmd of all) {
    assert.equal(isPrototypeMcpCommand(cmd), true, cmd)
  }
  assert.equal(isPrototypeMcpCommand('create_node'), false)
})

test('prototype_list_device_presets and device enum in inputSchema match spec', async () => {
  const { editor } = makeEditor()
  const res = await executePrototypeMcpCommand(editor, 'prototype_list_device_presets', {})
  assert.equal(res.mutates, false)
  assert.deepEqual(res.output, {
    presets: [
      { name: 'Desktop 1440', width: 1440, height: 900 },
      { name: 'iPhone 14', width: 390, height: 844 },
      { name: 'iPhone 15 Pro', width: 393, height: 852 },
      { name: 'iPad Pro 11', width: 834, height: 1194 },
      { name: 'None (fit frame)', width: null, height: null },
    ],
    custom: { name: 'Custom', requires: ['width', 'height'] },
  })

  const setTool = PROTOTYPE_MCP_TOOLS.find((t) => t.name === 'prototype_set_presentation_settings')
  assert.ok(setTool)
  const jsonSchema = toolStandardJSONSchema(setTool.schema)['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
  assert.deepEqual(jsonSchema.properties.device.enum, [
    'Desktop 1440',
    'iPhone 14',
    'iPhone 15 Pro',
    'iPad Pro 11',
    'None (fit frame)',
    'Custom',
  ])
})

test('prototype_get_state and prototype_list_frames on an empty page', async () => {
  const { editor, page } = makeEditor()
  const stateRes = await executePrototypeMcpCommand(editor, 'prototype_get_state', {})
  assert.equal(stateRes.mutates, false)
  assert.deepEqual(stateRes.output, {
    page: { id: page.id, name: page.name },
    presentation: {
      device: 'None (fit frame)',
      width: null,
      height: null,
      backgroundColor: '#1E1E1E',
      source: { device: 'inferred', backdrop: 'theme' },
    },
    flows: [],
    interactions: [],
    present: {
      running: false,
      overlayStack: [],
      canGoBack: false,
      canGoForward: false,
    },
  })

  const framesRes = await executePrototypeMcpCommand(editor, 'prototype_list_frames', {})
  assert.equal(framesRes.mutates, false)
  assert.deepEqual(framesRes.output.frames, [])
  assert.equal(hasUndoSteps(editor), false)
})

test('prototype_list_frames returns top-level frames only with isFlowStart', async () => {
  const { editor, f1, f2, f3, comp, inst } = makeRichEditor()
  const add = await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f1.id })
  assert.equal(add.mutates, true)

  const res = await executePrototypeMcpCommand(editor, 'prototype_list_frames', {})
  assert.equal(res.mutates, false)
  const ids = res.output.frames.map((f) => f.id)
  assert.ok(ids.includes(f1.id))
  assert.ok(ids.includes(f2.id))
  assert.ok(ids.includes(f3.id))
  assert.ok(ids.includes(comp.id))
  if (inst) assert.ok(ids.includes(inst.id))
  assert.equal(res.output.frames.find((f) => f.id === f1.id).isFlowStart, true)
  assert.equal(res.output.frames.find((f) => f.id === f2.id).isFlowStart, false)
  assert.equal(res.output.frames.every((f) => f.validDestination === true), true)
})

test('flows CRUD: add -> get_state -> rename -> remove with undo/redo and errors', async () => {
  const { editor, f1, f2, nestedFrame, label } = makeRichEditor()

  // Add default name
  const a1 = await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f1.id })
  assert.equal(a1.output.name, 'Flow 1')
  assert.equal(a1.output.startNodeId, f1.id)
  assert.equal(a1.output.startNodeName, 'Home')
  assert.equal(a1.mutates, true)

  // Duplicate start refused
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f1.id }),
    'FLOW_EXISTS',
  )
  // Nested frame refused
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: nestedFrame.id }),
    'NOT_TOP_LEVEL',
  )
  // Text layer refused
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: label.id }),
    'NOT_A_FRAME',
  )
  // Missing node refused
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: '999:999' }),
    'NODE_NOT_FOUND',
  )

  // Add second flow with custom name
  const a2 = await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f2.id, name: '  Onboarding  ' })
  assert.equal(a2.output.name, 'Onboarding')

  // Rename flow
  const r1 = await executePrototypeMcpCommand(editor, 'prototype_rename_flow', { flowId: a1.output.id, name: 'Main Flow' })
  assert.equal(r1.mutates, true)
  assert.equal(r1.output.name, 'Main Flow')
  assert.equal(r1.output.changed, true)

  // Same name -> no-op, no undo step
  const rSame = await executePrototypeMcpCommand(editor, 'prototype_rename_flow', { flowId: a1.output.id, name: 'Main Flow' })
  assert.equal(rSame.mutates, false)
  assert.equal(rSame.output.changed, false)

  // Rename validation errors
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_rename_flow', { flowId: 'missing', name: 'X' }),
    'FLOW_NOT_FOUND',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_rename_flow', { flowId: a1.output.id, name: '   ' }),
    'BAD_ACTION',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_rename_flow', { flowId: a1.output.id, name: 'a'.repeat(61) }),
    'BAD_ACTION',
  )

  // Verify state
  let st = await executePrototypeMcpCommand(editor, 'prototype_get_state', {})
  assert.equal(st.output.flows.length, 2)
  assert.equal(st.output.flows[0].name, 'Main Flow')

  // Remove flow
  const rem = await executePrototypeMcpCommand(editor, 'prototype_remove_flow', { flowId: a1.output.id })
  assert.equal(rem.mutates, true)
  assert.equal(rem.output.removed, true)
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_remove_flow', { flowId: a1.output.id }),
    'FLOW_NOT_FOUND',
  )

  st = await executePrototypeMcpCommand(editor, 'prototype_get_state', {})
  assert.equal(st.output.flows.length, 1)

  // Undo remove -> restores flow; Redo -> removes again
  editor.undo.undo()
  st = await executePrototypeMcpCommand(editor, 'prototype_get_state', {})
  assert.equal(st.output.flows.length, 2)
  editor.undo.redo()
  st = await executePrototypeMcpCommand(editor, 'prototype_get_state', {})
  assert.equal(st.output.flows.length, 1)
})

test('interactions CRUD covers all 10 triggers, all 7 actions, instance children, and default Instant animation', async () => {
  const { editor, f1, f2, f3, btn, label, instChild } = makeRichEditor()

  // All 10 triggers
  for (const opt of TRIGGER_OPTIONS) {
    const trigger =
      opt.value === 'AFTER_DELAY'
        ? { type: opt.value, delayMs: 500 }
        : opt.value === 'KEY'
          ? { type: opt.value, key: 'Enter' }
          : { type: opt.value }
    const res = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger,
      action: { type: 'NAVIGATE', destinationId: f2.id },
    })
    assert.equal(res.mutates, true)
    assert.equal(res.output.trigger.type, opt.value)
    assert.equal(res.output.animation.type, 'INSTANT')
  }

  // All actions (mark f1 as VERTICAL scrolling for SCROLL_TO; skip actions requiring dedicated fixtures)
  editor.graph.updateNode(f1.id, { pluginData: [{ pluginId: 'open-pencil', key: 'openpencil.scroll', value: JSON.stringify({ overflowDirection: 'VERTICAL' }) }] })
  for (const opt of ACTION_OPTIONS) {
    let action
    if (opt.value === 'NAVIGATE' || opt.value === 'OPEN_OVERLAY' || opt.value === 'SWAP_OVERLAY') {
      action = { type: opt.value, destinationId: f3.id }
    } else if (opt.value === 'SCROLL_TO') {
      action = { type: opt.value, destinationId: label.id }
    } else if (opt.value === 'OPEN_LINK') {
      action = { type: opt.value, url: 'http://example.com/docs' }
    } else if (
      opt.value === 'SET_VARIABLE_MODE' ||
      opt.value === 'SET_VARIABLE' ||
      opt.value === 'CHANGE_TO' ||
      opt.value === 'CONDITIONAL'
    ) {
      continue // Tested separately with variable/component fixtures (Spec 64)
    } else {
      action = { type: opt.value }
    }
    const res = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action,
    })
    assert.equal(res.output.action.type, opt.value)
  }

  // Instance child allowed
  if (instChild) {
    const instIx = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: instChild.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'OPEN_LINK', url: 'https://example.com/secure' },
    })
    assert.equal(instIx.output.sourceNodeId, instChild.id)
  }

  // Update interaction + clearedFields
  const created = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: btn.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'OPEN_OVERLAY', destinationId: f3.id },
    animation: { type: 'PUSH', direction: 'RIGHT', durationMs: 400, easing: 'EASE_IN_OUT' },
  })
  const updated = await executePrototypeMcpCommand(editor, 'prototype_update_interaction', {
    interactionId: created.output.id,
    trigger: { type: 'KEY', key: 'k' },
    action: { type: 'OPEN_LINK', url: 'https://openpencil.dev' },
    animation: { type: 'DISSOLVE', durationMs: 250, easing: 'BOUNCY' },
  })
  assert.equal(updated.mutates, true)
  assert.equal(updated.output.changed, true)
  assert.deepEqual(updated.output.clearedFields.sort(), ['destinationId', 'overlay'])
  assert.equal(updated.output.action.url, 'https://openpencil.dev')
  assert.equal(updated.output.animation.easing, 'BOUNCY')

  // No-op update -> changed: false
  const noOp = await executePrototypeMcpCommand(editor, 'prototype_update_interaction', {
    interactionId: created.output.id,
    animation: { durationMs: 250 },
  })
  assert.equal(noOp.mutates, false)
  assert.equal(noOp.output.changed, false)

  // Empty update refused
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_update_interaction', { interactionId: created.output.id }),
    'BAD_ACTION',
  )

  // Remove single interaction
  const rem = await executePrototypeMcpCommand(editor, 'prototype_remove_interaction', {
    interactionId: created.output.id,
  })
  assert.equal(rem.output.removed, true)
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_remove_interaction', { interactionId: created.output.id }),
    'INTERACTION_NOT_FOUND',
  )
})

test('prototype_clear_node_interactions removes all wires in one undo step', async () => {
  const { editor, f2, f3, btn } = makeRichEditor()
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: btn.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'NAVIGATE', destinationId: f2.id },
  })
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: btn.id,
    trigger: { type: 'MOUSE_ENTER' },
    action: { type: 'OPEN_OVERLAY', destinationId: f3.id },
  })
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: btn.id,
    trigger: { type: 'ON_DRAG' },
    action: { type: 'BACK' },
  })

  const cleared = await executePrototypeMcpCommand(editor, 'prototype_clear_node_interactions', { nodeId: btn.id })
  assert.equal(cleared.mutates, true)
  assert.equal(cleared.output.removedCount, 3)
  assert.equal(readNodeInteractions(editor.graph, btn.id).length, 0)

  // Single undo restores all 3
  editor.undo.undo()
  assert.equal(readNodeInteractions(editor.graph, btn.id).length, 3)
  editor.undo.redo()
  assert.equal(readNodeInteractions(editor.graph, btn.id).length, 0)

  // Clearing empty node is a no-op
  const emptyClear = await executePrototypeMcpCommand(editor, 'prototype_clear_node_interactions', { nodeId: btn.id })
  assert.equal(emptyClear.mutates, false)
  assert.equal(emptyClear.output.removedCount, 0)
})

test('presentation settings support all presets, Custom dimensions, hex colors, and validation errors', async () => {
  const { editor } = makeEditor()
  for (const preset of DEVICE_PRESETS) {
    const res = await executePrototypeMcpCommand(editor, 'prototype_set_presentation_settings', {
      device: preset.name,
    })
    assert.equal(res.output.device, preset.name)
    assert.equal(res.output.width, preset.width ?? null)
    assert.equal(res.output.height, preset.height ?? null)
  }

  const custom = await executePrototypeMcpCommand(editor, 'prototype_set_presentation_settings', {
    device: 'Custom',
    width: 1280,
    height: 720,
    backgroundColor: '#1a2b3cff',
  })
  assert.equal(custom.mutates, true)
  assert.equal(custom.output.device, 'Custom')
  assert.equal(custom.output.width, 1280)
  assert.equal(custom.output.height, 720)
  assert.equal(custom.output.backgroundColor, '#1A2B3CFF')

  const getRes = await executePrototypeMcpCommand(editor, 'prototype_get_presentation_settings', {})
  assert.equal(getRes.output.backgroundColor, '#1A2B3CFF')
  assert.equal(getRes.output.width, 1280)

  // No-op
  const same = await executePrototypeMcpCommand(editor, 'prototype_set_presentation_settings', {
    backgroundColor: '#1A2B3CFF',
  })
  assert.equal(same.mutates, false)

  // Error cases
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_set_presentation_settings', { backgroundColor: 'red' }),
    'BAD_COLOR',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_set_presentation_settings', { device: 'Nokia 3310' }),
    'BAD_DEVICE',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_set_presentation_settings', { device: 'Custom', width: 500 }),
    'BAD_DEVICE',
  )
})

test('Present player controller handles open, back, forward, restart, switch_flow, set_controls, close', async () => {
  const { editor, f1, f2 } = makeRichEditor()
  // Empty page -> NO_FLOW
  const empty = makeEditor()
  await expectErrorCode(executePrototypeMcpCommand(empty.editor, 'prototype_present_open', {}), 'NO_FLOW')

  // Closed Present errors
  await expectErrorCode(executePrototypeMcpCommand(editor, 'prototype_present_back', {}), 'PRESENT_NOT_OPEN')
  await expectErrorCode(executePrototypeMcpCommand(editor, 'prototype_present_forward', {}), 'PRESENT_NOT_OPEN')
  await expectErrorCode(executePrototypeMcpCommand(editor, 'prototype_present_restart', {}), 'PRESENT_NOT_OPEN')
  await expectErrorCode(executePrototypeMcpCommand(editor, 'prototype_present_set_controls', { visible: false }), 'PRESENT_NOT_OPEN')
  // Close is a no-op when closed
  const closeNoop = await executePrototypeMcpCommand(editor, 'prototype_present_close', {})
  assert.equal(closeNoop.output.running, false)

  const fl1 = (await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f1.id, name: 'F1' })).output
  const fl2 = (await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f2.id, name: 'F2' })).output

  // Mock Present controller registered via opener
  let activeFlow = fl1.id
  let frame = f1.id
  let backStack = []
  let fwdStack = []
  let controls = true
  const mockCtrl = {
    open(flowId) {
      if (flowId === fl2.id) {
        activeFlow = fl2.id
        frame = f2.id
      } else {
        activeFlow = flowId ?? fl1.id
        frame = activeFlow === fl2.id ? f2.id : f1.id
      }
      backStack = []
      fwdStack = []
      return { running: true, flowId: activeFlow, currentFrameId: frame }
    },
    close() {
      unregisterPresentController(editor, mockCtrl)
    },
    back() {
      if (backStack.length === 0) return { moved: false, currentFrameId: frame }
      fwdStack.unshift(frame)
      frame = backStack.pop()
      return { moved: true, currentFrameId: frame }
    },
    forward() {
      if (fwdStack.length === 0) return { moved: false, currentFrameId: frame }
      backStack.push(frame)
      frame = fwdStack.shift()
      return { moved: true, currentFrameId: frame }
    },
    restart() {
      frame = activeFlow === fl2.id ? f2.id : f1.id
      backStack = []
      fwdStack = []
      return { currentFrameId: frame }
    },
    switchFlow(flowId) {
      return this.open(flowId)
    },
    setControlsVisible(visible) {
      controls = visible
      return { visible: controls }
    },
    state() {
      return {
        running: true,
        flowId: activeFlow,
        currentFrameId: frame,
        overlayStack: [],
        canGoBack: backStack.length > 0,
        canGoForward: fwdStack.length > 0,
      }
    },
  }

  registerPresentOpener(editor, () => {
    registerPresentController(editor, mockCtrl)
  })

  try {
    const opened = await executePrototypeMcpCommand(editor, 'prototype_present_open', {})
    assert.equal(opened.output.running, true)
    assert.equal(opened.output.flowId, fl1.id)

    // Back / forward at end of history return moved: false
    assert.equal((await executePrototypeMcpCommand(editor, 'prototype_present_back', {})).output.moved, false)
    assert.equal((await executePrototypeMcpCommand(editor, 'prototype_present_forward', {})).output.moved, false)

    // Open while already open switches flow and restarts
    const reopened = await executePrototypeMcpCommand(editor, 'prototype_present_open', { flowId: fl2.id })
    assert.equal(reopened.output.flowId, fl2.id)
    assert.equal(reopened.output.currentFrameId, f2.id)

    // Switch flow
    const switched = await executePrototypeMcpCommand(editor, 'prototype_present_switch_flow', { flowId: fl1.id })
    assert.equal(switched.output.flowId, fl1.id)
    await expectErrorCode(
      executePrototypeMcpCommand(editor, 'prototype_present_switch_flow', { flowId: 'nonexistent' }),
      'FLOW_NOT_FOUND',
    )

    // Controls toggle
    const ctrlRes = await executePrototypeMcpCommand(editor, 'prototype_present_set_controls', { visible: false })
    assert.equal(ctrlRes.output.visible, false)
    await expectErrorCode(
      executePrototypeMcpCommand(editor, 'prototype_present_set_controls', { visible: 'no' }),
      'BAD_ACTION',
    )

    // Restart
    const restarted = await executePrototypeMcpCommand(editor, 'prototype_present_restart', {})
    assert.equal(restarted.output.currentFrameId, f1.id)

    // Live state reports running: true
    const st = await executePrototypeMcpCommand(editor, 'prototype_get_state', {})
    assert.equal(st.output.present.running, true)

    // Close
    const closed = await executePrototypeMcpCommand(editor, 'prototype_present_close', {})
    assert.equal(closed.output.running, false)
    const stAfter = await executePrototypeMcpCommand(editor, 'prototype_get_state', {})
    assert.equal(stAfter.output.present.running, false)
  } finally {
    unregisterPresentController(editor, mockCtrl)
    unregisterPresentOpener(editor)
  }
})

test('prototype_set_flow_presentation overrides device/background per flow and supports auto', async () => {
  const { editor, f1, f2 } = makeRichEditor()
  const fl1 = (await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f1.id, name: 'Web' })).output
  const fl2 = (await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f2.id, name: 'Mobile' })).output

  await executePrototypeMcpCommand(editor, 'prototype_set_presentation_settings', {
    device: 'Desktop 1440',
    backgroundColor: '#101010',
  })

  const setFlow = await executePrototypeMcpCommand(editor, 'prototype_set_flow_presentation', {
    flowId: fl2.id,
    device: 'iPhone 14',
    backgroundColor: '#FFFFFF',
  })
  assert.equal(setFlow.mutates, true)
  assert.equal(setFlow.output.changed, true)
  assert.equal(setFlow.output.device, 'iPhone 14')
  assert.equal(setFlow.output.width, 390)
  assert.equal(setFlow.output.height, 844)
  assert.equal(setFlow.output.backgroundColor, '#FFFFFF')
  assert.deepEqual(setFlow.output.source, { device: 'stored', backdrop: 'stored' })

  // auto clears only flow background, falling back to page stored color
  const cleared = await executePrototypeMcpCommand(editor, 'prototype_set_flow_presentation', {
    flowId: fl2.id,
    backgroundColor: 'auto',
  })
  assert.equal(cleared.mutates, true)
  assert.equal(cleared.output.device, 'iPhone 14')
  assert.equal(cleared.output.backgroundColor, '#101010')
  assert.deepEqual(cleared.output.source, { device: 'stored', backdrop: 'stored' })

  // Unknown flow -> FLOW_NOT_FOUND
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_set_flow_presentation', { flowId: 'nope', device: 'iPhone 14' }),
    'FLOW_NOT_FOUND',
  )
  // Flow 1 untouched
  const p = readPagePrototypeData(editor.graph, editor.state.currentPageId)
  assert.equal(p.flows.find((f) => f.id === fl1.id).device, undefined)
})

test('present_get_state, present_tap, and present_screenshot MCP tools', async () => {
  const { editor, f1 } = makeRichEditor()
  // Closed player: present_get_state returns running: false (not an error)
  const closedState = await executePrototypeMcpCommand(editor, 'prototype_present_get_state', {})
  assert.equal(closedState.mutates, false)
  assert.equal(closedState.output.running, false)

  await expectErrorCode(executePrototypeMcpCommand(editor, 'prototype_present_tap', { nodeId: f1.id }), 'PRESENT_NOT_OPEN')
  await expectErrorCode(executePrototypeMcpCommand(editor, 'prototype_present_screenshot', {}), 'PRESENT_NOT_OPEN')

  const mockCtrl = {
    open: () => ({ running: true, flowId: null, currentFrameId: f1.id }),
    close: () => {},
    back: () => ({ moved: false, currentFrameId: f1.id }),
    forward: () => ({ moved: false, currentFrameId: f1.id }),
    restart: () => ({ currentFrameId: f1.id }),
    switchFlow: (flowId) => ({ flowId, currentFrameId: f1.id }),
    setControlsVisible: (visible) => ({ visible }),
    state: () => ({
      running: true,
      currentFrameId: f1.id,
      overlayStack: [],
      canGoBack: false,
      canGoForward: false,
      controlsVisible: true,
      device: { name: 'iPhone 14', width: 390, height: 844 },
      viewport: { width: 390, height: 844 },
      scale: 0.75,
      zoomMode: 'fit',
      backdropColor: '#1E1E1E',
      pendingLink: null,
      hotspots: [],
    }),
    tap: (nodeId, trigger) => ({
      fired: true,
      interactionId: 'ix_1',
      actionType: 'NAVIGATE',
      currentFrameId: f1.id,
      moved: true,
      pendingLink: null,
      echoed: { nodeId, trigger },
    }),
    screenshot: async ({ scale, includeOverlays }) => ({
      __mcpImage: true,
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
      meta: { width: 390 * scale, height: 844 * scale, scale, currentFrameId: f1.id, overlayStack: includeOverlays ? [] : [] },
    }),
  }

  registerPresentController(editor, mockCtrl)
  try {
    const st = await executePrototypeMcpCommand(editor, 'prototype_present_get_state', {}, { mobile: true })
    assert.equal(st.mutates, false)
    assert.equal(st.output.running, true)
    assert.deepEqual(st.output.viewport, { width: 390, height: 844 })
    assert.equal(st.output.scale, 0.75)

    const tapRes = await executePrototypeMcpCommand(editor, 'prototype_present_tap', { nodeId: f1.id }, { mobile: true })
    assert.equal(tapRes.mutates, false)
    assert.equal(tapRes.output.fired, true)

    await expectErrorCode(
      executePrototypeMcpCommand(editor, 'prototype_present_tap', { nodeId: f1.id, trigger: 'AFTER_DELAY' }),
      'BAD_TRIGGER',
    )

    const shot = await executePrototypeMcpCommand(editor, 'prototype_present_screenshot', { scale: 2 }, { mobile: true })
    assert.equal(shot.mutates, false)
    assert.equal(shot.output.__mcpImage, true)
    assert.equal(shot.output.meta.width, 780)
    assert.equal(shot.output.meta.scale, 2)

    await expectErrorCode(
      executePrototypeMcpCommand(editor, 'prototype_present_screenshot', { scale: 4 }),
      'SCALE_OUT_OF_RANGE',
    )
  } finally {
    unregisterPresentController(editor, mockCtrl)
  }
})

test('every remaining validation error code and READ_ONLY mobile guard work as specified', async () => {
  const { editor, f1, f2, btn, label } = makeRichEditor()

  // Missing page_id
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_get_state', { page_id: 'no-such-page' }),
    'NODE_NOT_FOUND',
  )
  // NOT_A_FRAME destination
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'NAVIGATE', destinationId: label.id },
    }),
    'NOT_A_FRAME',
  )
  // BAD_TRIGGER
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'KEY' },
      action: { type: 'BACK' },
    }),
    'BAD_TRIGGER',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'AFTER_DELAY', delayMs: -10 },
      action: { type: 'BACK' },
    }),
    'BAD_TRIGGER',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'AFTER_DELAY', delayMs: 65000 },
      action: { type: 'BACK' },
    }),
    'BAD_TRIGGER',
  )
  // BAD_ACTION
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'NAVIGATE' },
    }),
    'BAD_ACTION',
  )
  // BAD_URL (javascript:, >2048 chars; http:// allowed)
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'OPEN_LINK', url: 'javascript:alert(1)' },
    }),
    'BAD_URL',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'OPEN_LINK', url: `https://example.com/${'a'.repeat(2050)}` },
    }),
    'BAD_URL',
  )
  // BAD_ANIMATION (durationMs 5000 refused, not clamped!)
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'NAVIGATE', destinationId: f2.id },
      animation: { type: 'DISSOLVE', durationMs: 5000, easing: 'LINEAR' },
    }),
    'BAD_ANIMATION',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'NAVIGATE', destinationId: f2.id },
      animation: { type: 'WARP', durationMs: 300, easing: 'LINEAR' },
    }),
    'BAD_ANIMATION',
  )
  // CHANGE_TO on non-instance -> NOT_AN_INSTANCE (Spec 64 §3 promoted CHANGE_TO out of Phase 2)
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'CHANGE_TO', componentId: f2.id },
    }),
    'NOT_AN_INSTANCE',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'GAMEPAD' },
      action: { type: 'BACK' },
    }),
    'PHASE2_UNSUPPORTED',
  )
  // READ_ONLY on mobile & readOnly
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f1.id }, { mobile: true }),
    'READ_ONLY',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f1.id }, { readOnly: true }),
    'READ_ONLY',
  )
  // Read works on mobile
  const mobileRead = await executePrototypeMcpCommand(editor, 'prototype_get_state', {}, { mobile: true })
  assert.equal(mobileRead.mutates, false)

  // Failed validations created zero undo steps
  assert.equal(hasUndoSteps(editor), false)
  assert.equal(readNodeInteractions(editor.graph, btn.id).length, 0)

  // Post-write rollback returns INTERNAL
  assert.throws(() => {
    runProtoWrite(editor, { label: 'corrupt test', nodeIds: [btn.id] }, () => {
      editor.graph.updateNode(btn.id, {
        pluginData: [{ pluginId: 'open-pencil', key: PROTO_KEY, value: '{not-json' }],
      })
    })
  }, (err) => {
    assert.ok(err instanceof ProtoMcpError)
    assert.equal(err.code, 'INTERNAL')
    return true
  })
  assert.equal(readNodeInteractions(editor.graph, btn.id).length, 0)
})

test('.fig save/reopen round-trip preserves full prototype_get_state and never writes page-node pluginData', async () => {
  const { editor, graph, page, f1, f2, btn } = makeRichEditor()
  await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: f1.id, name: 'Checkout' })
  await executePrototypeMcpCommand(editor, 'prototype_set_presentation_settings', {
    device: 'iPhone 15 Pro',
    backgroundColor: '#0F172A',
  })
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: btn.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'NAVIGATE', destinationId: f2.id },
    animation: { type: 'PUSH', direction: 'LEFT', durationMs: 300, easing: 'EASE_OUT' },
  })

  // Page node itself must NEVER have prototype pluginData
  const pagePluginData = page.pluginData ?? []
  assert.equal(pagePluginData.some((e) => e.key === PROTO_KEY), false)

  const before = (await executePrototypeMcpCommand(editor, 'prototype_get_state', {})).output

  const bytes = await exportFigFile(graph, { documentName: 'mcp-roundtrip' })
  const g2 = await parseFigFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  const e2 = createEditor({ graph: g2 })
  const after = (await executePrototypeMcpCommand(e2, 'prototype_get_state', {})).output

  assert.deepEqual(after.presentation, before.presentation)
  assert.deepEqual(after.flows, before.flows)
  assert.deepEqual(after.interactions, before.interactions)
  assert.equal(after.present.running, false)

  // Clean .fig with no prototype data has no root PROTO_KEY
  const empty = makeEditor()
  const emptyBytes = await exportFigFile(empty.graph, { documentName: 'empty' })
  const emptyGraph = await parseFigFile(emptyBytes.buffer.slice(emptyBytes.byteOffset, emptyBytes.byteOffset + emptyBytes.byteLength))
  const rootPd = emptyGraph.getNode(emptyGraph.rootId)?.pluginData ?? []
  assert.equal(rootPd.some((e) => e.key === PROTO_KEY), false)
})

test('broken destination stays visible with destinationName: null and removeWiresTo cleans deleted targets', async () => {
  const { editor, graph, page, f1, f2, btn } = makeRichEditor()
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: btn.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'NAVIGATE', destinationId: f2.id },
  })
  // Simulate external deletion of destination without cleanup
  graph.deleteNode(f2.id)
  const st = await executePrototypeMcpCommand(editor, 'prototype_get_state', {})
  assert.equal(st.output.interactions.length, 1)
  assert.equal(st.output.interactions[0].action.destinationId, f2.id)
  assert.equal(st.output.interactions[0].action.destinationName, null)

  // removeWiresTo cleans it up
  assert.equal(removeWiresTo(graph, page.id, new Set([f2.id])), 1)
  assert.equal(readNodeInteractions(graph, btn.id).length, 0)
})

test('wildcard page_id: "*" returns all pages and 500 interactions read under 500ms', async () => {
  const { editor, graph, page, f1, f2, btn } = makeRichEditor()
  const page2 = graph.createNode('CANVAS', graph.rootId, { name: 'Page 2' })
  const p2f1 = graph.createNode('FRAME', page2.id, { name: 'P2 Start', x: 0, y: 0, width: 400, height: 300 })
  await executePrototypeMcpCommand(editor, 'prototype_add_flow', { page_id: page2.id, startNodeId: p2f1.id })

  const many = Array.from({ length: 500 }, (_, i) => ({
    id: `ix_${i}`,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'NAVIGATE', destinationId: f2.id },
    animation: { type: 'INSTANT', direction: 'LEFT', durationMs: 300, easing: 'EASE_OUT' },
  }))
  writeNodeInteractions(graph, btn.id, many)

  const t0 = performance.now()
  const st = await executePrototypeMcpCommand(editor, 'prototype_get_state', { page_id: page.id })
  const elapsed = performance.now() - t0
  assert.equal(st.output.interactions.length, 500)
  assert.ok(elapsed < 500, `Expected < 500ms, got ${elapsed.toFixed(1)}ms`)

  const all = await executePrototypeMcpCommand(editor, 'prototype_get_state', { page_id: '*' })
  assert.equal(all.output.pages.length, 2)
  assert.equal(all.output.pages[1].flows.length, 1)
})

test('Spec 58 A: prototype_batch_interactions atomic add/update/remove, ref, dryRun, limits, and 1 undo step', async () => {
  const { editor, graph, page, f1, f2, f3, btn } = makeRichEditor()

  // Limits: empty & too large
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_batch_interactions', { ops: [] }),
    'BATCH_EMPTY',
  )
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_batch_interactions', {
      ops: Array.from({ length: 1001 }, () => ({ op: 'remove', interactionId: 'x' })),
    }),
    'BATCH_TOO_LARGE',
  )
  // Mobile read-only rejected
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_batch_interactions', {
      ops: [{ op: 'add', sourceNodeId: btn.id, trigger: { type: 'ON_CLICK' }, action: { type: 'BACK' } }],
    }, { mobile: true }),
    'READ_ONLY',
  )

  // dryRun writes nothing and creates no undo step
  const dry = await executePrototypeMcpCommand(editor, 'prototype_batch_interactions', {
    dryRun: true,
    ops: [
      { op: 'add', ref: 'a', sourceNodeId: btn.id, trigger: { type: 'ON_CLICK' }, action: { type: 'NAVIGATE', destinationId: f2.id } },
      { op: 'update', interactionId: 'ref:a', action: { type: 'NAVIGATE', destinationId: f3.id } },
    ],
  })
  assert.equal(dry.mutates, false)
  assert.equal(dry.output.dryRun, true)
  assert.equal(dry.output.addedCount, 1)
  assert.equal(dry.output.updatedCount, 1)
  assert.equal(readNodeInteractions(graph, btn.id).length, 0)
  assert.equal(hasUndoSteps(editor), false)

  // Atomicity: failing op at index 1 writes nothing
  await assert.rejects(
    executePrototypeMcpCommand(editor, 'prototype_batch_interactions', {
      ops: [
        { op: 'add', sourceNodeId: btn.id, trigger: { type: 'ON_CLICK' }, action: { type: 'NAVIGATE', destinationId: f2.id } },
        { op: 'add', sourceNodeId: btn.id, trigger: { type: 'ON_CLICK' }, action: { type: 'NAVIGATE', destinationId: 'missing-id' } },
      ],
    }),
    (err) => {
      assert.ok(err instanceof ProtoMcpError)
      assert.equal(err.code, 'BATCH_FAILED')
      assert.equal(err.details?.index, 1)
      assert.equal(err.details?.cause, 'NODE_NOT_FOUND')
      return true
    },
  )
  assert.equal(readNodeInteractions(graph, btn.id).length, 0)
  assert.equal(hasUndoSteps(editor), false)

  // Real batch with ref update + remove
  const res = await executePrototypeMcpCommand(editor, 'prototype_batch_interactions', {
    ops: [
      { op: 'add', ref: 'first', sourceNodeId: btn.id, trigger: { type: 'ON_CLICK' }, action: { type: 'NAVIGATE', destinationId: f2.id } },
      { op: 'add', ref: 'temp', sourceNodeId: btn.id, trigger: { type: 'MOUSE_ENTER' }, action: { type: 'BACK' } },
      { op: 'update', interactionId: 'ref:first', action: { type: 'OPEN_OVERLAY', destinationId: f3.id } },
      { op: 'remove', interactionId: 'ref:temp' },
    ],
  })
  assert.equal(res.mutates, true)
  assert.equal(res.output.addedCount, 2)
  assert.equal(res.output.updatedCount, 1)
  assert.equal(res.output.removedCount, 1)
  const stored = readNodeInteractions(graph, btn.id)
  assert.equal(stored.length, 1)
  assert.equal(stored[0].action.type, 'OPEN_OVERLAY')
  assert.equal(stored[0].action.overlay.position, 'CENTER')

  // Single undo removes the whole batch; redo restores it
  editor.undo.undo()
  assert.equal(readNodeInteractions(graph, btn.id).length, 0)
  editor.undo.redo()
  assert.equal(readNodeInteractions(graph, btn.id).length, 1)

  // Performance: 510 adds in one call < 2000ms and 1 undo step
  const perfFrames = Array.from({ length: 510 }, (_, i) =>
    graph.createNode('FRAME', page.id, { name: `Perf_${i}`, x: i * 10, y: 0, width: 100, height: 100 }),
  )
  const t0 = performance.now()
  const perfRes = await executePrototypeMcpCommand(editor, 'prototype_batch_interactions', {
    ops: perfFrames.map((fr) => ({
      op: 'add',
      sourceNodeId: f1.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'NAVIGATE', destinationId: fr.id },
    })),
  })
  const elapsed = performance.now() - t0
  assert.equal(perfRes.output.addedCount, 510)
  assert.ok(elapsed < 2000, `Expected 510 batch adds < 2000ms, got ${elapsed.toFixed(1)}ms`)
  editor.undo.undo()
  assert.equal(readNodeInteractions(graph, f1.id).length, 0)
})

test('Spec 58 C: cross-page destinations, PAGE_MISMATCH, pageId:nodeId rejected, and list_frames all_pages', async () => {
  const { editor, graph, page } = makeEditor()
  const page2 = graph.createNode('CANVAS', graph.rootId, { name: 'Screens' })
  const compFrame = graph.createNode('COMPONENT', page.id, { name: 'NavBar', x: 0, y: 0, width: 390, height: 60 })
  const screenHome = graph.createNode('FRAME', page2.id, { name: 'HomeScreen', x: 0, y: 0, width: 390, height: 844 })

  // Cross-page add accepted
  const added = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    page_id: page.id,
    sourceNodeId: compFrame.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'NAVIGATE', destinationId: screenHome.id, destinationPageId: page2.id },
  })
  assert.equal(added.output.action.destinationId, screenHome.id)
  assert.equal(added.output.action.destinationPageId, page2.id)

  // State shows destinationName & destinationPageName
  const st = await executePrototypeMcpCommand(editor, 'prototype_get_state', { page_id: page.id })
  assert.equal(st.output.interactions[0].action.destinationName, 'HomeScreen')
  assert.equal(st.output.interactions[0].action.destinationPageId, page2.id)
  assert.equal(st.output.interactions[0].action.destinationPageName, 'Screens')

  // Wrong destinationPageId -> PAGE_MISMATCH
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      page_id: page.id,
      sourceNodeId: compFrame.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'NAVIGATE', destinationId: screenHome.id, destinationPageId: page.id },
    }),
    'PAGE_MISMATCH',
  )

  // "pageId:nodeId" is not parsed -> NODE_NOT_FOUND
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      page_id: page.id,
      sourceNodeId: compFrame.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'NAVIGATE', destinationId: `${page2.id}:${screenHome.id}` },
    }),
    'NODE_NOT_FOUND',
  )

  // list_frames({ all_pages: true })
  const allFrames = await executePrototypeMcpCommand(editor, 'prototype_list_frames', { all_pages: true })
  assert.equal(allFrames.output.frames.length, 2)
  const screenEntry = allFrames.output.frames.find((f) => f.id === screenHome.id)
  assert.equal(screenEntry.pageId, page2.id)
  assert.equal(screenEntry.pageName, 'Screens')
})

test('Spec 58 D: prototype_audit detects orphans, deadEnds, brokenLinks, duplicateTriggers, excludes overlays, allowed on mobile', async () => {
  const { editor, graph, page } = makeEditor()
  const home = graph.createNode('FRAME', page.id, { name: 'Home', x: 0, y: 0, width: 390, height: 844 })
  const deadEnd = graph.createNode('FRAME', page.id, { name: 'DeadEnd', x: 420, y: 0, width: 390, height: 844 })
  const overlay = graph.createNode('FRAME', page.id, { name: 'Overlay', x: 840, y: 0, width: 320, height: 400 })
  const orphan = graph.createNode('FRAME', page.id, { name: 'Orphan', x: 1200, y: 0, width: 390, height: 844 })
  const btn = graph.createNode('RECTANGLE', home.id, { name: 'Btn', x: 10, y: 10, width: 80, height: 40 })

  await executePrototypeMcpCommand(editor, 'prototype_add_flow', { startNodeId: home.id, name: 'Main' })
  // Duplicate ON_CLICK on btn
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: btn.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'NAVIGATE', destinationId: deadEnd.id },
  })
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: btn.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'OPEN_OVERLAY', destinationId: overlay.id },
  })
  // Broken link (deleted node)
  const ghost = graph.createNode('FRAME', page.id, { name: 'Ghost', x: 1600, y: 0, width: 100, height: 100 })
  const brokenIx = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: home.id,
    trigger: { type: 'KEY', key: 'g' },
    action: { type: 'NAVIGATE', destinationId: ghost.id },
  })
  graph.deleteNode(ghost.id)

  // Audit allowed on mobile
  const audit = await executePrototypeMcpCommand(editor, 'prototype_audit', {}, { mobile: true })
  assert.equal(audit.mutates, false)
  assert.deepEqual(audit.output.orphans.map((f) => f.frameId), [orphan.id])
  assert.deepEqual(audit.output.deadEnds.map((f) => f.frameId), [deadEnd.id]) // overlay excluded
  assert.equal(audit.output.brokenLinks.length, 1)
  assert.equal(audit.output.brokenLinks[0].interactionId, brokenIx.output.id)
  assert.equal(audit.output.brokenLinks[0].reason, 'NODE_NOT_FOUND')
  assert.equal(audit.output.duplicateTriggers.length, 1)
  assert.equal(audit.output.duplicateTriggers[0].sourceNodeId, btn.id)
  assert.equal(audit.output.duplicateTriggers[0].trigger, 'ON_CLICK')
  assert.equal(audit.output.summary.reachable, 3)
  assert.equal(audit.output.summary.orphans, 1)
  assert.equal(audit.output.summary.deadEnds, 1)
  assert.equal(audit.output.summary.brokenLinks, 1)
  assert.equal(audit.output.summary.duplicateTriggers, 1)
})

test('Spec 58 E/F/I/J: enum JSON schema, case-insensitive input, OPEN_OVERLAY default CENTER, direction stripping, and delayMs rule', async () => {
  // E1: JSON Schema contains enum for all six fields
  const addTool = PROTOTYPE_MCP_TOOLS.find((t) => t.name === 'prototype_add_interaction')
  const jsonSchema = toolStandardJSONSchema(addTool.schema)['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
  assert.ok(Array.isArray(jsonSchema.properties.trigger.properties.type.enum))
  assert.ok(Array.isArray(jsonSchema.properties.action.properties.type.enum))
  assert.ok(Array.isArray(jsonSchema.properties.action.properties.overlay.properties.position.enum))
  assert.ok(Array.isArray(jsonSchema.properties.animation.properties.type.enum))
  assert.ok(Array.isArray(jsonSchema.properties.animation.properties.direction.enum))
  assert.ok(Array.isArray(jsonSchema.properties.animation.properties.easing.enum))

  const { editor, graph, f2, f3, btn } = makeRichEditor()

  // E2 + I1: lowercase enums accepted & normalized; DISSOLVE ignores direction and reports ignoredFields
  const dissolve = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: btn.id,
    trigger: { type: ' on_click ' },
    action: { type: 'navigate', destinationId: f2.id },
    animation: { type: 'dissolve', direction: 'LEFT', durationMs: 200, easing: 'ease_in_out' },
  })
  assert.equal(dissolve.output.trigger.type, 'ON_CLICK')
  assert.equal(dissolve.output.action.type, 'NAVIGATE')
  assert.equal(dissolve.output.animation.type, 'DISSOLVE')
  assert.equal(dissolve.output.animation.easing, 'EASE_IN_OUT')
  assert.equal('direction' in dissolve.output.animation, false)
  assert.deepEqual(dissolve.output.ignoredFields, ['direction'])

  // I2: read normalization strips direction from legacy stored DISSOLVE
  graph.updateNode(btn.id, {
    pluginData: [{
      pluginId: 'open-pencil',
      key: PROTO_KEY,
      value: JSON.stringify([{
        id: 'ix_legacy',
        trigger: { type: 'ON_CLICK' },
        action: { type: 'BACK' },
        animation: { type: 'DISSOLVE', direction: 'LEFT', durationMs: 300, easing: 'EASE_OUT' },
      }]),
    }],
  })
  const readLegacy = readNodeInteractions(graph, btn.id)
  assert.equal('direction' in readLegacy[0].animation, false)

  // F1: OPEN_OVERLAY defaults position to CENTER for omitted, {}, and { closeOnOutside: true }
  for (const overlay of [undefined, {}, { closeOnOutside: true }]) {
    const ovRes = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'OPEN_OVERLAY', destinationId: f3.id, ...(overlay !== undefined ? { overlay } : {}) },
    })
    assert.equal(ovRes.output.action.overlay.position, 'CENTER')
  }

  // J2: delayMs on non-AFTER_DELAY rejected with BAD_TRIGGER
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK', delayMs: 500 },
      action: { type: 'BACK' },
    }),
    'BAD_TRIGGER',
  )
  assert.equal(TRIGGER_COMPATIBILITY_MATRIX.ON_CLICK.web, 'yes')
  assert.equal(TRIGGER_COMPATIBILITY_MATRIX.WHILE_HOVERING.mobile, 'no')
})

test('Spec 58 G/H: SET_VARIABLE_MODE validation and prototype_propagate_interactions', async () => {
  const { editor, graph, page, f2 } = makeRichEditor()
  // Create a variable collection with two modes
  const col = graph.createCollection('Theme')
  const modeId = col.modes[0].modeId

  const comp = graph.createNode('COMPONENT', page.id, { name: 'Card', x: 0, y: 1200, width: 200, height: 100 })
  const compBtn = graph.createNode('RECTANGLE', comp.id, { name: 'Action', x: 10, y: 10, width: 80, height: 32 })
  const inst1 = graph.createInstance(comp.id, page.id, { name: 'Card1', x: 250, y: 1200 })
  const inst2 = graph.createInstance(comp.id, page.id, { name: 'Card2', x: 500, y: 1200 })

  // SET_VARIABLE_MODE accepted for valid collection/mode
  const vmRes = await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: compBtn.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'SET_VARIABLE_MODE', collectionId: col.id, modeId },
  })
  assert.equal(vmRes.output.action.type, 'SET_VARIABLE_MODE')
  assert.equal(vmRes.output.action.collectionId, col.id)
  assert.equal(vmRes.output.action.modeId, modeId)

  // Invalid collection/mode -> VARIABLE_NOT_FOUND
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: compBtn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'SET_VARIABLE_MODE', collectionId: 'missing', modeId: 'missing' },
    }),
    'VARIABLE_NOT_FOUND',
  )

  // Add a navigate interaction on compBtn too, then propagate to instances
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
    sourceNodeId: compBtn.id,
    trigger: { type: 'ON_CLICK' },
    action: { type: 'NAVIGATE', destinationId: f2.id },
  })

  // Mobile read-only rejected
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', {
      sourceNodeId: compBtn.id,
      targetScope: { componentId: comp.id },
    }, { mobile: true }),
    'READ_ONLY',
  )

  // Dry run
  const dry = await executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', {
    sourceNodeId: compBtn.id,
    targetScope: { componentId: comp.id },
    dryRun: true,
  })
  assert.equal(dry.mutates, false)
  assert.equal(dry.output.propagatedTo, 2)
  assert.equal(dry.output.created, 4)

  // Real propagate in 1 undo step
  const prop = await executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', {
    sourceNodeId: compBtn.id,
    targetScope: { componentId: comp.id },
  })
  assert.equal(prop.mutates, true)
  assert.equal(prop.output.propagatedTo, 2)
  const inst1Btn = graph.getChildren(inst1.id).find((n) => n.name === 'Action')
  const inst2Btn = graph.getChildren(inst2.id).find((n) => n.name === 'Action')
  assert.equal(readNodeInteractions(graph, inst1Btn.id).length, 2)
  assert.equal(readNodeInteractions(graph, inst2Btn.id).length, 2)

  // Undo reverts all propagated writes in 1 step
  editor.undo.undo()
  assert.equal(readNodeInteractions(graph, inst1Btn.id).length, 0)
  assert.equal(readNodeInteractions(graph, inst2Btn.id).length, 0)
})

test('wiring refuses a deleted variable or collection, and a stored one stays readable and editable', async () => {
  const { editor, graph, btn } = makeRichEditor()
  const run = (cmd, args) => executePrototypeMcpCommand(editor, cmd, args)
  const theme = graph.createCollection('Theme')
  theme.modes.push({ modeId: 'dark', name: 'Dark' })
  const flag = graph.createVariable('flag', 'BOOLEAN', theme.id, false)
  const set = { type: 'SET_VARIABLE', variable: { variableId: flag.id, value: true } }
  const setMode = { type: 'SET_VARIABLE_MODE', collectionId: theme.id, modeId: 'dark' }
  const add = (action) => run('prototype_add_interaction', { sourceNodeId: btn.id, trigger: { type: 'ON_CLICK' }, action })
  const onVariable = (await add(set)).output.id
  const onCollection = (await add(setMode)).output.id
  const plain = (await add({ type: 'BACK' })).output.id

  graph.deleteVariable(flag.id)
  await assert.rejects(add(set), { code: 'VARIABLE_NOT_FOUND', message: /was deleted/ })
  await assert.rejects(run('prototype_update_interaction', { interactionId: plain, action: set }), { message: /was deleted/ })
  graph.deleteCollection(theme.id)
  await assert.rejects(add(setMode), { code: 'VARIABLE_NOT_FOUND', message: /collection .* was deleted/ })
  await assert.rejects(add({
    type: 'CONDITIONAL', condition: { variableId: flag.id, operator: 'EQ', value: true }, ifActions: [setMode],
  }), { message: /was deleted/ })
  await assert.rejects(
    run('prototype_batch_interactions', { ops: [{ op: 'update', interactionId: plain, action: setMode }] }),
    /was deleted/,
  )

  // Stored links still read back, and edits that keep the same id go through.
  assert.equal(readNodeInteractions(graph, btn.id).length, 3)
  await run('prototype_update_interaction', { interactionId: onVariable, action: { variable: { variableId: flag.id, value: false } } })
  await run('prototype_update_interaction', { interactionId: onCollection, action: { modeId: 'dark' }, trigger: { type: 'MOUSE_ENTER' } })
  await run('prototype_batch_interactions', {
    ops: [{ op: 'update', interactionId: onVariable, action: { variable: { variableId: flag.id, value: true } } }],
  })
  // Also after a hard delete, which leaves no record of the id.
  graph.removeVariable(flag.id)
  await run('prototype_update_interaction', { interactionId: onVariable, action: { variable: { variableId: flag.id, value: false } } })
  assert.equal(readNodeInteractions(graph, btn.id)[0].action.variable.value, false)
})

test('a CONDITIONAL condition needs a live variable, and a stored one stays editable', async () => {
  const { editor, graph, btn } = makeRichEditor()
  const run = (cmd, args) => executePrototypeMcpCommand(editor, cmd, args)
  const theme = graph.createCollection('Theme')
  const flag = graph.createVariable('flag', 'BOOLEAN', theme.id, false)
  const when = (variableId) => ({
    type: 'CONDITIONAL', condition: { variableId, operator: 'EQ', value: true }, ifActions: [{ type: 'BACK' }],
  })
  const add = (action) => run('prototype_add_interaction', { sourceNodeId: btn.id, trigger: { type: 'ON_CLICK' }, action })
  await assert.rejects(add(when('missing')), { code: 'VARIABLE_NOT_FOUND', message: /no variable with id/ })
  await assert.rejects(add({ type: 'CONDITIONAL', condition: { variableId: flag.id, operator: 'EQ', value: true }, ifActions: [when('missing')] }),
    { code: 'VARIABLE_NOT_FOUND' })
  const stored = (await add(when(flag.id))).output.id
  graph.deleteVariable(flag.id)
  await assert.rejects(add(when(flag.id)), { code: 'VARIABLE_NOT_FOUND', message: /was deleted/ })
  await run('prototype_update_interaction', { interactionId: stored, action: { elseActions: [{ type: 'BACK' }] } })
  assert.equal(readNodeInteractions(graph, btn.id)[0].action.elseActions.length, 1)
})

test('propagate skips links to deleted variables and collections, and says why', async () => {
  const { editor, graph, f1, btn } = makeRichEditor()
  const run = (cmd, args) => executePrototypeMcpCommand(editor, cmd, args)
  const theme = graph.createCollection('Theme')
  theme.modes.push({ modeId: 'dark', name: 'Dark' })
  const other = graph.createCollection('Other')
  const flag = graph.createVariable('flag', 'BOOLEAN', other.id, false)
  const add = async (sourceNodeId, action) =>
    (await run('prototype_add_interaction', { sourceNodeId, trigger: { type: 'ON_CLICK' }, action })).output.id
  const holder = graph.createNode('FRAME', f1.id, { name: 'Holder', width: 100, height: 100 })
  const twin = graph.createNode('RECTANGLE', holder.id, { name: btn.name })
  const own = await add(twin.id, { type: 'CLOSE_OVERLAY' })
  const onVariable = await add(btn.id, { type: 'SET_VARIABLE', variable: { variableId: flag.id, value: true } })
  const onMode = await add(btn.id, { type: 'SET_VARIABLE_MODE', collectionId: theme.id, modeId: 'dark' })
  graph.deleteVariable(flag.id)
  graph.deleteCollection(theme.id)
  const reasons = [
    { nodeId: btn.id, interactionId: onVariable, reason: 'DELETED_VARIABLE' },
    { nodeId: btn.id, interactionId: onMode, reason: 'DELETED_COLLECTION' },
  ]
  const forms = [{ targetScope: [holder.id] }, { targetScope: { nodeIds: [twin.id] }, matchBy: 'nodeId' }]

  // Nothing left to copy: the target keeps its own link.
  for (const form of forms) {
    const none = (await run('prototype_propagate_interactions', { sourceNodeId: btn.id, ...form })).output
    assert.deepEqual(none.skippedReasons.filter((r) => r.interactionId), reasons)
    assert.deepEqual([none.created, none.replaced, none.propagatedTo], [0, 0, 0])
    assert.deepEqual(readNodeInteractions(graph, twin.id).map((ix) => ix.id), [own])
  }

  await add(btn.id, { type: 'BACK' })
  for (const form of forms) {
    const some = (await run('prototype_propagate_interactions', { sourceNodeId: btn.id, ...form })).output
    assert.equal(some.created, 1)
    assert.deepEqual(some.skippedReasons.filter((r) => r.interactionId), reasons)
    assert.deepEqual(readNodeInteractions(graph, twin.id).map((ix) => ix.action.type), ['BACK'])
  }
  assert.equal(readNodeInteractions(graph, btn.id).length, 3)
})

test('propagate writes a supplied interaction for either targetScope form, and validates it', async () => {
  const { editor, graph, f1, btn } = makeRichEditor()
  const run = (args) => executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', { sourceNodeId: btn.id, ...args })
  const theme = graph.createCollection('Theme')
  const flag = graph.createVariable('flag', 'BOOLEAN', theme.id, false)
  const gone = graph.createVariable('gone', 'BOOLEAN', theme.id, false)
  graph.deleteVariable(gone.id)
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', { sourceNodeId: btn.id, trigger: { type: 'ON_CLICK' }, action: { type: 'CLOSE_OVERLAY' } })
  const holder = graph.createNode('FRAME', f1.id, { name: 'Holder', width: 100, height: 100 })
  const twin = graph.createNode('RECTANGLE', holder.id, { name: btn.name })
  const supplied = (variableId) => ({
    trigger: { type: 'ON_CLICK' },
    action: { type: 'CONDITIONAL', condition: { variableId, operator: 'EQ', value: true }, ifActions: [{ type: 'BACK' }] },
  })
  for (const form of [{ targetScope: [holder.id] }, { targetScope: { nodeIds: [twin.id] } }, { targetScope: { nodeIds: [twin.id] }, matchBy: 'nodeId' }]) {
    await assert.rejects(run({ ...form, interaction: supplied(gone.id) }), { code: 'VARIABLE_NOT_FOUND' })
    if (form.matchBy || Array.isArray(form.targetScope)) {
      graph.updateNode(twin.id, { pluginData: [] })
      assert.equal((await run({ ...form, interaction: supplied(flag.id) })).output.created, 1)
      const [written, ...rest] = readNodeInteractions(graph, twin.id)
      assert.equal(rest.length, 0)
      assert.equal(written.action.condition.variableId, flag.id)
    }
  }
})

test('propagate matchBy depends on the targetScope form, and an unfit one is an error', async () => {
  const { editor, f1, btn } = makeRichEditor()
  const run = (targetScope, matchBy) =>
    executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', { sourceNodeId: btn.id, targetScope, matchBy, dryRun: true })
  await assert.rejects(run([f1.id], 'nodeId'), { code: 'INVALID_INPUT', message: /object targetScope/ })
  await assert.rejects(run({ nodeIds: [f1.id] }, 'type'), { code: 'INVALID_INPUT', message: /name, nodeId/ })
  await run({ nodeIds: [f1.id] }, 'NODEID')
  await run({ nodeIds: [f1.id] }, 'name')
})

test('propagate from a source with no interactions leaves the targets as they are', async () => {
  const { editor, graph, f1, btn } = makeRichEditor()
  const holder = graph.createNode('FRAME', f1.id, { name: 'Holder', width: 100, height: 100 })
  const twin = graph.createNode('RECTANGLE', holder.id, { name: btn.name })
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', { sourceNodeId: twin.id, trigger: { type: 'ON_CLICK' }, action: { type: 'BACK' } })
  const before = readNodeInteractions(graph, twin.id)
  const page = graph.getPages()[0].id
  // A page scope reaches only its direct children, and root frames are excluded, so it needs a loose layer.
  const loose = graph.createNode('RECTANGLE', page, { name: 'Loose', width: 10, height: 10 })
  await executePrototypeMcpCommand(editor, 'prototype_add_interaction', { sourceNodeId: loose.id, trigger: { type: 'ON_CLICK' }, action: { type: 'BACK' } })
  const looseBefore = readNodeInteractions(graph, loose.id)
  for (const form of [
    { targetScope: [holder.id] },
    { targetScope: [holder.id], matchBy: 'type' },
    { targetScope: { nodeIds: [twin.id] } },
    { targetScope: { nodeIds: [twin.id] }, matchBy: 'nodeId' },
    { targetScope: { pageId: page }, matchBy: 'nodeId' },
  ]) {
    for (const mode of ['replace', 'append']) {
      const { output, mutates } = await executePrototypeMcpCommand(editor, 'prototype_propagate_interactions', { sourceNodeId: btn.id, mode, ...form })
      assert.deepEqual([output.propagatedTo, output.created, output.replaced, mutates], [0, 0, 0, false])
      assert.deepEqual(readNodeInteractions(graph, twin.id), before)
      const skippedTwin = output.skippedReasons.filter((s) => s.reason === 'NO_SOURCE_INTERACTIONS')
      assert.deepEqual(skippedTwin.map((s) => s.nodeId), [form.targetScope.pageId ? loose.id : twin.id], JSON.stringify(output))
      assert.deepEqual(readNodeInteractions(graph, loose.id), looseBefore)
    }
  }
})
