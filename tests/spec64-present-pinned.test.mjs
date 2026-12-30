import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEditor } from '@open-pencil/core'
import { getCanvasKit } from '@open-pencil/core/canvaskit'
import { pngFormat } from '@open-pencil/core/io'
import { writeNodeScrollSettings } from '../src/editor/prototype/persist.ts'
import {
  frameLayerGraph,
  frameLayers,
  liftableSets,
  nodeShift,
  pinnedChildren,
} from '../src/editor/prototype/present/layers.ts'

const solid = (r, g, b) => [{ type: 'SOLID', color: { r, g, b, a: 1 }, opacity: 1, visible: true }]
const RED = [255, 0, 0]
const GREEN = [0, 255, 0]
const BLUE = [0, 0, 255]
const WHITE = [255, 255, 255]
const VIEWPORT = { width: 100, height: 200 }

// A 100x600 scrolling frame: sticky cover at y=40, fixed bar at y=150 with a button inside,
// and blue content at y=300 that scrolls up underneath the cover.
function scene() {
  const graph = createEditor().graph
  const page = graph.getPages()[0].id
  const rect = (type, parent, name, x, y, width, height, fills) =>
    graph.createNode(type, parent, { name, x, y, width, height, fills })
  const frame = rect('FRAME', page, 'Screen', 30, 70, 100, 600, solid(1, 1, 1))
  const cover = rect('RECTANGLE', frame.id, 'Cover', 0, 40, 100, 30, solid(1, 0, 0))
  const bar = rect('FRAME', frame.id, 'Bar', 0, 150, 100, 40, solid(0, 1, 0))
  const go = rect('RECTANGLE', bar.id, 'Go', 10, 10, 20, 20, solid(0, 1, 0))
  rect('RECTANGLE', frame.id, 'Content', 0, 300, 100, 120, solid(0, 0, 1))
  writeNodeScrollSettings(graph, cover.id, { scrollBehavior: 'STICKY_SCROLLS' })
  writeNodeScrollSettings(graph, bar.id, { scrollBehavior: 'FIXED' })
  return { graph, frame, cover, bar, go }
}

/** The pixels Present puts on screen at `scroll`: its layer images, composited as it stacks them. */
async function renderScreen({ graph, frame }, scroll) {
  const ck = await getCanvasKit()
  const pins = pinnedChildren(graph, frame.id, VIEWPORT)
  const { split, lifted, layers } = frameLayers(pins, scroll, true)
  const surface = ck.MakeSurface(VIEWPORT.width, VIEWPORT.height)
  const canvas = surface.getCanvas()
  canvas.clear(ck.TRANSPARENT)
  const paint = new ck.Paint()
  for (const layer of layers) {
    const source = split ? frameLayerGraph(graph, frame.id, lifted, layer.nodeId) : graph
    const { data } = await pngFormat.exportContent(
      { graph: source, target: { scope: 'node', nodeId: frame.id } },
      { scale: 1 },
    )
    const image = ck.MakeImageFromEncoded(data)
    assert.equal(image.width(), frame.width)
    assert.equal(image.height(), frame.height)
    canvas.drawImage(image, layer.x - scroll.x, layer.y - scroll.y, paint)
    image.delete()
  }
  const snapshot = surface.makeImageSnapshot()
  const pixels = snapshot.readPixels(0, 0, {
    ...VIEWPORT,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  })
  snapshot.delete()
  surface.delete()
  paint.delete()
  return (x, y) => Array.from(pixels.slice((y * VIEWPORT.width + x) * 4, (y * VIEWPORT.width + x) * 4 + 3))
}

test('AC-64-05c/d: sticky and fixed children stay on screen, above what scrolls under them', async () => {
  const s = scene()

  const atTop = await renderScreen(s, { x: 0, y: 0 })
  assert.deepEqual(atTop(50, 50), RED)
  assert.deepEqual(atTop(50, 170), GREEN)

  const scrolled = await renderScreen(s, { x: 0, y: 300 })
  assert.deepEqual(scrolled(50, 5), RED, 'sticky cover is at the top edge')
  assert.deepEqual(scrolled(50, 60), BLUE, 'content scrolls below the cover')
  assert.deepEqual(scrolled(50, 130), WHITE)
  assert.deepEqual(scrolled(50, 170), GREEN, 'fixed bar keeps its screen position')

  // Both layers have left their scrolled places.
  const short = await renderScreen(s, { x: 0, y: 100 })
  assert.deepEqual(short(50, 5), RED)
  assert.deepEqual(short(50, 50), WHITE, 'the bar does not ride up with the content')
  assert.deepEqual(short(50, 170), GREEN)

  assert.equal(s.graph.getNode(s.cover.id).visible, true, 'the document is not changed')
  assert.equal(s.graph.getNode(s.bar.id).visible, true)
  assert.equal(s.graph.getNode(s.frame.id).fills.length, 1)
})

test('a hotspot inside a pinned node follows it on screen', () => {
  const { graph, frame, go, bar } = scene()
  const pins = pinnedChildren(graph, frame.id, VIEWPORT)
  const scroll = { x: 0, y: 300 }
  for (const id of [bar.id, go.id]) {
    assert.deepEqual(nodeShift(graph, pins, id, scroll), { x: 0, y: 300 })
  }
  // Screen position = stored position in the frame + shift - scroll.
  assert.equal(bar.y + go.y + nodeShift(graph, pins, go.id, scroll).y - scroll.y, 160)
  assert.deepEqual(nodeShift(graph, pins, frame.id, scroll), { x: 0, y: 0 })
})

test('until pinning moves a node the frame stays one image in design order', () => {
  const { graph, frame, bar, cover } = scene()
  writeNodeScrollSettings(graph, cover.id, { scrollBehavior: 'SCROLLS' })
  writeNodeScrollSettings(graph, bar.id, { scrollBehavior: 'STICKY_SCROLLS' })
  const pins = pinnedChildren(graph, frame.id, VIEWPORT)
  assert.equal(frameLayers(pins, { x: 0, y: 150 }, true).split, false)
  assert.equal(frameLayers(pins, { x: 0, y: 151 }, true).split, true)
})

test('AC-64-05f/g/h: a FIXED child docks to the viewport edge its constraint names', async () => {
  const s = scene()
  const { graph, frame, bar, go } = s
  // 40px above the bottom of the 600px frame.
  graph.updateNode(bar.id, { y: 520, verticalConstraint: 'MAX' })
  for (const y of [0, 300, 400]) {
    const screen = await renderScreen(s, { x: 0, y })
    assert.deepEqual(screen(50, 121), GREEN, `bar top at scroll ${y}`)
    assert.deepEqual(screen(50, 159), GREEN, `bar bottom at scroll ${y}`)
    assert.deepEqual(screen(50, 165), WHITE, 'nothing of the bar below it')
    const shift = nodeShift(graph, pinnedChildren(graph, frame.id, VIEWPORT), go.id, { x: 0, y })
    assert.equal(520 + go.y + shift.y - y, 130, 'the hotspot follows the bar')
  }

  // Wider than the viewport: 16px from the frame's right edge stays 16px from the viewport's.
  graph.updateNode(frame.id, { width: 300 })
  graph.updateNode(bar.id, { x: 244, width: 40, horizontalConstraint: 'MAX' })
  for (const x of [0, 200]) {
    const shift = nodeShift(graph, pinnedChildren(graph, frame.id, VIEWPORT), bar.id, { x, y: 0 })
    assert.equal(244 + 40 + shift.x - x, VIEWPORT.width - 16)
  }

  // Top and left constraints, and a frame no larger than the viewport, keep the stored place.
  graph.updateNode(bar.id, { verticalConstraint: 'MIN', horizontalConstraint: 'MIN' })
  assert.deepEqual(nodeShift(graph, pinnedChildren(graph, frame.id, VIEWPORT), bar.id, { x: 0, y: 300 }), { x: 0, y: 300 })
  graph.updateNode(bar.id, { verticalConstraint: 'MAX', horizontalConstraint: 'MAX' })
  const roomy = { width: 400, height: 700 }
  assert.deepEqual(nodeShift(graph, pinnedChildren(graph, frame.id, roomy), bar.id, { x: 0, y: 0 }), { x: 0, y: 0 })
})

test('a STICKY node does not dock by its constraint', () => {
  const { graph, frame, cover } = scene()
  graph.updateNode(cover.id, { verticalConstraint: 'MAX', horizontalConstraint: 'MAX' })
  const pins = pinnedChildren(graph, frame.id, { width: 50, height: 200 })
  assert.deepEqual(nodeShift(graph, pins, cover.id, { x: 0, y: 0 }), { x: 0, y: 0 })
})

test('a pinned node that has not moved keeps its design paint order beside one that has', async () => {
  const s = scene()
  const { graph, frame, cover, bar } = s
  // As a profile screen: a sticky cover at the top with an avatar over its lower edge, and a docked bottom bar.
  graph.updateNode(cover.id, { y: 0 })
  graph.updateNode(bar.id, { y: 560, verticalConstraint: 'MAX' })
  graph.createNode('RECTANGLE', frame.id, { name: 'Avatar', x: 10, y: 10, width: 40, height: 40, fills: solid(0, 0, 1) })

  for (const y of [0, 5, 0]) {
    const screen = await renderScreen(s, { x: 0, y })
    assert.deepEqual(screen(20, 20), y === 0 ? BLUE : RED, `avatar against cover at scroll ${y}`)
    assert.deepEqual(screen(20, 170), GREEN, 'the bar is docked')
  }

  const pins = pinnedChildren(graph, frame.id, VIEWPORT)
  const sets = liftableSets(pins).map((set) => set.join(' '))
  for (const y of [0, 0.5, 5, 400]) {
    assert.ok(sets.includes(frameLayers(pins, { x: 0, y }, true).lifted.join(' ')), `a frame image for scroll ${y}`)
  }
})

test('05i: in a scrolling frame a FIXED node paints above a later sibling, before any scroll too', async () => {
  const s = scene()
  const { graph, frame } = s
  graph.createNode('RECTANGLE', frame.id, { name: 'Later', x: 0, y: 150, width: 100, height: 40, fills: solid(0, 0, 1) })
  const pins = pinnedChildren(graph, frame.id, VIEWPORT)

  for (const y of [0, 1, 0]) {
    const screen = await renderScreen(s, { x: 0, y })
    assert.deepEqual(screen(50, 170), GREEN, `fixed bar over the later sibling at scroll ${y}`)
  }
  // A sticky node is only raised while it is stuck.
  assert.equal(frameLayers(pins, { x: 0, y: 0 }, true).lifted.includes(s.cover.id), false)
  assert.ok(liftableSets(pins).some((set) => set.join() === s.bar.id), 'the image for scroll 0 is drawn ahead')
  // A frame that does not scroll keeps its layer order.
  assert.equal(frameLayers(pins, { x: 0, y: 0 }, false).split, false)
})
