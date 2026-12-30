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
  executePrototypeMcpCommand,
  isPrototypeMcpCommand,
  PROTOTYPE_PRESENT_COMMANDS,
  PROTOTYPE_READ_COMMANDS,
  PROTOTYPE_WRITE_COMMANDS,
} from '../src/editor/prototype/mcp/handle.ts'
import { PROTOTYPE_MCP_TOOLS } from '../src/editor/prototype/mcp/tools.ts'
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

test('command classification covers all 21 Spec 55 + Spec 58 prototype_* commands', () => {
  const all = [
    ...PROTOTYPE_READ_COMMANDS,
    ...PROTOTYPE_WRITE_COMMANDS,
    ...PROTOTYPE_PRESENT_COMMANDS,
  ]
  assert.equal(all.length, 21)
  for (const cmd of all) {
    assert.equal(isPrototypeMcpCommand(cmd), true, cmd)
  }
  assert.equal(isPrototypeMcpCommand('create_node'), false)
})

test('prototype_get_state and prototype_list_frames on an empty page', async () => {
  const { editor, page } = makeEditor()
  const stateRes = await executePrototypeMcpCommand(editor, 'prototype_get_state', {})
  assert.equal(stateRes.mutates, false)
  assert.deepEqual(stateRes.output, {
    page: { id: page.id, name: page.name },
    presentation: {
      device: 'Desktop 1440',
      width: 1440,
      height: 900,
      backgroundColor: '#FFFFFF',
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
  const { editor, f2, f3, btn, label, instChild } = makeRichEditor()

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

  // All 7 actions
  for (const opt of ACTION_OPTIONS) {
    let action
    if (opt.value === 'NAVIGATE' || opt.value === 'OPEN_OVERLAY' || opt.value === 'SWAP_OVERLAY') {
      action = { type: opt.value, destinationId: f3.id }
    } else if (opt.value === 'SCROLL_TO') {
      action = { type: opt.value, destinationId: label.id }
    } else if (opt.value === 'OPEN_LINK') {
      action = { type: opt.value, url: 'http://example.com/docs' }
    } else if (opt.value === 'SET_VARIABLE_MODE') {
      continue // Tested separately with a variable collection fixture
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
  // PHASE2_UNSUPPORTED
  await expectErrorCode(
    executePrototypeMcpCommand(editor, 'prototype_add_interaction', {
      sourceNodeId: btn.id,
      trigger: { type: 'ON_CLICK' },
      action: { type: 'CHANGE_TO', destinationId: f2.id },
    }),
    'PHASE2_UNSUPPORTED',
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
