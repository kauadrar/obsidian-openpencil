import test from 'node:test'
import assert from 'node:assert/strict'
import { createDocumentGraph } from '@open-pencil/core'
import { exportFigFile, parseFigFile } from '@open-pencil/core/io/formats/fig'
import {
  clampDuration,
  createDefaultInteraction,
  isSafeLinkUrl,
  nextFlowName,
} from '../src/editor/prototype/interactions.ts'
import {
  collectPageInteractions,
  readNodeInteractions,
  readPagePrototypeData,
  removeWiresTo,
  writeNodeInteractions,
  writePagePrototypeData,
} from '../src/editor/prototype/persist.ts'
import { computeWireCurve, distanceToWire, evalCubicBezier, wireSvgPath } from '../src/editor/prototype/wires.ts'
import {
  closeTopOverlay,
  createPresentNavState,
  goBack,
  goForward,
  handlePresentEscape,
  navigateTo,
  openOverlay,
  swapOverlay,
} from '../src/editor/prototype/present/history.ts'
import {
  isValidStoredPageData,
} from '../src/editor/prototype/mcp/validate.ts'
import { EASING_CSS, effectiveAnimationType, matchSmartAnimateLayers } from '../src/editor/prototype/present/transitions.ts'

test('interactions helpers validate URLs, durations, and flow names', () => {
  assert.equal(isSafeLinkUrl('https://example.com'), true)
  assert.equal(isSafeLinkUrl('http://example.com/a'), true)
  assert.equal(isSafeLinkUrl('javascript:alert(1)'), false)
  assert.equal(isSafeLinkUrl(''), false)
  assert.equal(clampDuration(-50), 0)
  assert.equal(clampDuration(5000), 3000)
  assert.equal(clampDuration(300), 300)
  assert.equal(nextFlowName([]), 'Flow 1')
  assert.equal(nextFlowName([{ id: '1', name: 'Flow 1', startNodeId: 'a' }]), 'Flow 2')
})

test('pluginData round-trip preserves interactions, flows, and settings across two .fig saves', async () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]
  const f1 = g.createNode('FRAME', page.id, { name: 'Home', x: 0, y: 0, width: 390, height: 844 })
  const f2 = g.createNode('FRAME', page.id, { name: 'Detail', x: 450, y: 0, width: 390, height: 844 })
  const btn = g.createNode('RECTANGLE', f1.id, { name: 'CTA', x: 20, y: 20, width: 120, height: 44 })

  const ix = createDefaultInteraction(f2.id)
  ix.animation = { type: 'PUSH', direction: 'LEFT', durationMs: 350, easing: 'BOUNCY' }
  writeNodeInteractions(g, btn.id, [ix])
  writePagePrototypeData(g, page.id, {
    flows: [{ id: 'fl_1', name: 'Flow 1', startNodeId: f1.id }],
    settings: { devicePreset: 'iPhone 14', backgroundColor: '#111111' },
  })

  // Pass 1
  const bytes1 = await exportFigFile(g, { documentName: 'proto-test' })
  const g2 = await parseFigFile(bytes1.buffer.slice(bytes1.byteOffset, bytes1.byteOffset + bytes1.byteLength))
  const p2 = g2.getPages()[0]
  const pageData2 = readPagePrototypeData(g2, p2.id)
  assert.equal(pageData2.flows.length, 1)
  assert.equal(pageData2.flows[0].name, 'Flow 1')
  assert.equal(pageData2.settings.devicePreset, 'iPhone 14')
  assert.equal(pageData2.settings.backgroundColor, '#111111')
  const list2 = collectPageInteractions(g2, p2.id)
  assert.equal(list2.length, 1)
  assert.equal(list2[0].interactions[0].animation.easing, 'BOUNCY')
  assert.equal(list2[0].interactions[0].animation.durationMs, 350)

  // Pass 2 (save again and reopen)
  const bytes2 = await exportFigFile(g2, { documentName: 'proto-test' })
  const g3 = await parseFigFile(bytes2.buffer.slice(bytes2.byteOffset, bytes2.byteOffset + bytes2.byteLength))
  const p3 = g3.getPages()[0]
  assert.deepEqual(readPagePrototypeData(g3, p3.id), pageData2)
  assert.equal(collectPageInteractions(g3, p3.id).length, 1)
})

test('removeWiresTo cleans wires and flows targeting deleted frames', () => {
  const g = createDocumentGraph('design', 'light')
  const page = g.getPages()[0]
  const f1 = g.createNode('FRAME', page.id, { name: 'A', x: 0, y: 0, width: 100, height: 100 })
  const f2 = g.createNode('FRAME', page.id, { name: 'B', x: 200, y: 0, width: 100, height: 100 })
  writeNodeInteractions(g, f1.id, [createDefaultInteraction(f2.id)])
  writePagePrototypeData(g, page.id, {
    flows: [{ id: 'fl', name: 'Flow 1', startNodeId: f2.id }],
    settings: { devicePreset: 'Desktop 1440', backgroundColor: '#FFFFFF' },
  })
  assert.equal(removeWiresTo(g, page.id, new Set([f2.id])), 1)
  assert.equal(readNodeInteractions(g, f1.id).length, 0)
  assert.equal(readPagePrototypeData(g, page.id).flows.length, 0)
})

test('wire geometry leaves horizontally and hit-tests cleanly', () => {
  const curve = computeWireCurve({ x: 100, y: 50 }, { x: 300, y: 150 })
  assert.ok(curve.p1.x > curve.p0.x)
  assert.ok(curve.p2.x < curve.p3.x)
  assert.match(wireSvgPath(curve), /^M 100 50 C /)
  const mid = evalCubicBezier(curve, 0.5)
  assert.equal(distanceToWire(mid, curve), 0)
  assert.ok(distanceToWire({ x: 0, y: 500 }, curve) > 200)
})

test('present history handles Back, Forward, nested overlays, and Escape priority', () => {
  let s = createPresentNavState('home')
  s = navigateTo(s, 'detail')
  assert.equal(s.currentFrameId, 'detail')
  assert.deepEqual(s.backStack, ['home'])
  s = openOverlay(s, { frameId: 'modal1', closeOnOutside: true, dimColor: '#000', dimOpacity: 0.3, position: 'CENTER' })
  s = openOverlay(s, { frameId: 'modal2', closeOnOutside: true, dimColor: '#000', dimOpacity: 0.3, position: 'CENTER' })
  // Back pops screen only, NOT overlays
  const backed = goBack(s)
  assert.equal(backed.currentFrameId, 'home')
  assert.equal(backed.overlays.length, 2)
  assert.equal(goForward(backed).currentFrameId, 'detail')
  // Swap replaces top overlay
  s = swapOverlay(s, { frameId: 'modal3', closeOnOutside: true, dimColor: '#000', dimOpacity: 0.3, position: 'CENTER' })
  assert.equal(s.overlays[1].frameId, 'modal3')
  // Escape pops overlays LIFO before exiting
  const e1 = handlePresentEscape(s)
  assert.equal(e1.exit, false)
  assert.equal(e1.state.overlays.length, 1)
  const e2 = handlePresentEscape(e1.state)
  assert.equal(e2.exit, false)
  assert.equal(e2.state.overlays.length, 0)
  assert.equal(handlePresentEscape(e2.state).exit, true)
  assert.equal(closeTopOverlay(e2.state).overlays.length, 0)
})

test('Smart Animate matches by trimmed name + parent path in document order', () => {
  const res = matchSmartAnimateLayers(
    [
      { id: '1', name: ' Card ', parentPath: 'root' },
      { id: '2', name: 'Card', parentPath: 'root' },
      { id: '3', name: 'OldOnly', parentPath: 'root' },
    ],
    [
      { id: 'a', name: 'Card', parentPath: 'root' },
      { id: 'b', name: 'Card', parentPath: 'root' },
      { id: 'c', name: 'NewOnly', parentPath: 'root' },
    ],
  )
  assert.deepEqual(res.matched, [
    { fromId: '1', toId: 'a' },
    { fromId: '2', toId: 'b' },
  ])
  assert.deepEqual(res.exiting, ['3'])
  assert.deepEqual(res.entering, ['c'])
  assert.equal(effectiveAnimationType('PUSH', 0), 'INSTANT')
  assert.equal(EASING_CSS.GENTLE, 'cubic-bezier(0.25, 0.1, 0.25, 1)')
  assert.equal(EASING_CSS.BOUNCY, 'cubic-bezier(0.34, 1.56, 0.64, 1)')
})

test('isValidStoredPageData accepts missing keys and rejects invalid colors', () => {
  assert.equal(isValidStoredPageData({ flows: [], settings: {} }), true)
  assert.equal(isValidStoredPageData({ flows: [], settings: { devicePreset: 'iPhone 14' } }), true)
  assert.equal(isValidStoredPageData({ flows: [], settings: { backgroundColor: '#FFFFFF' } }), true)
  assert.equal(isValidStoredPageData({ flows: [], settings: { backgroundColor: 'auto' } }), false)
  assert.equal(isValidStoredPageData({ flows: [], settings: { backgroundColor: 'red' } }), false)
  assert.equal(
    isValidStoredPageData({
      flows: [{ id: 'f1', name: 'Flow 1', startNodeId: '1:1', device: 'iPhone 14', backgroundColor: '#1E1E1E' }],
      settings: {},
    }),
    true,
  )
  assert.equal(
    isValidStoredPageData({
      flows: [{ id: 'f1', name: 'Flow 1', startNodeId: '1:1', backgroundColor: 'not-a-hex' }],
      settings: {},
    }),
    false,
  )
})
