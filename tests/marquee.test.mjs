// Unit tests for the marquee's selection rule (spec 50). The SDK selected a top-level frame that opens by itself
// only when the rectangle fully enclosed it, so a drag across the top of a frame selected nothing. These cover the
// intersect rule, the page-level scope, hidden and locked layers, edge touch, and the click threshold.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SceneGraph } from '@open-pencil/scene-graph'
import { finishMarquee, handleMarqueeMove, intersects, isPastPointerDragThreshold, marqueeHits } from '../src/editor/marquee.ts'

/** A page with the layers the spec's acceptance criteria name. */
function scene() {
  const graph = new SceneGraph()
  const page = graph.createNode('PAGE', null, { name: 'Page' })
  const frame = graph.createNode('FRAME', page.id, { name: 'Compare', x: 100, y: 100, width: 400, height: 300 })
  const childA = graph.createNode('RECTANGLE', frame.id, { name: 'Sample', x: 120, y: 120, width: 60, height: 40 })
  const childB = graph.createNode('RECTANGLE', frame.id, { name: 'Phosphor', x: 300, y: 200, width: 80, height: 60 })
  const rect = graph.createNode('RECTANGLE', page.id, { name: 'Loose', x: 700, y: 100, width: 120, height: 90 })
  const hidden = graph.createNode('RECTANGLE', page.id, { name: 'Hidden', x: 700, y: 300, width: 100, height: 60 })
  graph.updateNode(hidden.id, { visible: false })
  const locked = graph.createNode('RECTANGLE', page.id, { name: 'Locked', x: 700, y: 400, width: 100, height: 60 })
  graph.updateNode(locked.id, { locked: true })
  return { graph, page, frame, childA, childB, rect, hidden, locked }
}

test('a rectangle that shares any area intersects; one that only touches an edge does not', () => {
  const layer = { x: 100, y: 100, width: 100, height: 100 }
  assert.equal(intersects({ x: 50, y: 50, width: 100, height: 100 }, layer), true) // overlaps the top-left corner
  assert.equal(intersects({ x: 0, y: 0, width: 150, height: 150 }, layer), true)
  assert.equal(intersects({ x: 100, y: 0, width: 10, height: 10 }, layer), false) // touches the left edge
  assert.equal(intersects({ x: 0, y: 100, width: 10, height: 10 }, layer), false) // touches the top edge
  assert.equal(intersects({ x: 0, y: 0, width: 100, height: 100 }, layer), false) // corner only
  assert.equal(intersects({ x: 200, y: 100, width: 10, height: 10 }, layer), false) // right edge
})

test('a page-level marquee selects a top-level frame it only partly covers', () => {
  const { graph, page, frame } = scene()
  // The drag covers the top 20% of "Compare", from empty space to its left: QA's screenshot.
  const hits = marqueeHits(graph, null, page.id, { x: 0, y: 90, width: 200, height: 50 })
  assert.deepEqual(hits, [frame.id])
})

test('a page-level marquee selects a plain top-level layer it partly covers', () => {
  const { graph, page, rect } = scene()
  const hits = marqueeHits(graph, null, page.id, { x: 760, y: 150, width: 20, height: 20 })
  assert.deepEqual(hits, [rect.id])
})

test('a page-level marquee selects top-level layers, never their children', () => {
  const { graph, page, frame, childA, childB } = scene()
  // A drag over the whole frame, covering both children.
  const hits = marqueeHits(graph, null, page.id, { x: 90, y: 90, width: 450, height: 350 })
  assert.deepEqual(hits, [frame.id])
  assert.ok(!hits.includes(childA.id) && !hits.includes(childB.id))
})

test('a marquee started inside a frame selects its children, not the frame', () => {
  const { graph, page, frame, childA, childB } = scene()
  const hits = marqueeHits(graph, frame.id, page.id, { x: 210, y: 210, width: 400, height: 200 })
  assert.deepEqual(hits.sort(), [childA.id, childB.id].sort())
})

test('hidden and locked layers are never selected, even partly inside', () => {
  const { graph, page, hidden, locked } = scene()
  assert.deepEqual(marqueeHits(graph, null, page.id, { x: 690, y: 290, width: 130, height: 80 }), [])
  assert.deepEqual(marqueeHits(graph, null, page.id, { x: 690, y: 390, width: 130, height: 80 }), [])
  assert.ok(!marqueeHits(graph, null, page.id, { x: 0, y: 0, width: 2000, height: 2000 }).includes(hidden.id))
  assert.ok(!marqueeHits(graph, null, page.id, { x: 0, y: 0, width: 2000, height: 2000 }).includes(locked.id))
})

test('a drag off every layer selects nothing again', () => {
  const { graph, page } = scene()
  assert.deepEqual(marqueeHits(graph, null, page.id, { x: 5000, y: 5000, width: 10, height: 10 }), [])
  // A straight, zero-height drag is a click's worth of area and selects nothing.
  assert.deepEqual(marqueeHits(graph, null, page.id, { x: 100, y: 150, width: 300, height: 0 }), [])
  // A zero-width drag likewise.
  assert.deepEqual(marqueeHits(graph, null, page.id, { x: 150, y: 100, width: 0, height: 300 }), [])
})

test('a rotated layer is selected by its axis-aligned bounding box', () => {
  const graph = new SceneGraph()
  const page = graph.createNode('PAGE', null, { name: 'Page' })
  const node = graph.createNode('RECTANGLE', page.id, { name: 'Tilted', x: 200, y: 200, width: 100, height: 40 })
  graph.updateNode(node.id, { rotation: 45 })
  // The box of a 45° 100×40 rectangle spans about 200..300 across and 170..270 down; a corner drag must catch it.
  const hits = marqueeHits(graph, null, page.id, { x: 195, y: 165, width: 20, height: 20 })
  assert.deepEqual(hits, [node.id])
})

test('the click threshold is the SDK 3 screen pixels', () => {
  assert.equal(isPastPointerDragThreshold(0, 0, 2, 0), false)
  assert.equal(isPastPointerDragThreshold(0, 0, 3, 0), true)
  assert.equal(isPastPointerDragThreshold(0, 0, 0, 2), false)
  assert.equal(isPastPointerDragThreshold(0, 0, 2, 2), false) // 2.8px is under 3
  assert.equal(isPastPointerDragThreshold(0, 0, 3, 1), true)
})

/** The parts of the editor the marquee rule touches, with their state read as the SDK reads it. */
function fakeEditor(graph, page, extra = {}) {
  const state = {
    currentPageId: page.id,
    enteredContainerId: null,
    marquee: null,
    zoom: 1,
    ...extra,
  }
  const selected = []
  return {
    graph,
    state,
    selected,
    select(ids) {
      selected.length = 0
      selected.push(...ids)
    },
    setMarquee(rect) {
      state.marquee = rect
    },
  }
}

test('a marquee move selects the intersecting layers and draws the rectangle', () => {
  const { graph, page, frame } = scene()
  const editor = fakeEditor(graph, page)
  handleMarqueeMove(editor, { startX: 0, startY: 90, containerId: undefined, selectsSection: false }, 200, 140)
  assert.deepEqual(editor.selected, [frame.id])
  assert.deepEqual(editor.state.marquee, { x: 0, y: 90, width: 200, height: 50 })
})

test('a marquee move inside the entered container selects its children', () => {
  const { graph, page, frame, childA } = scene()
  const editor = fakeEditor(graph, page, { enteredContainerId: frame.id })
  // The children sit at world 220..280, 220..260, since their frame starts at 100,100.
  handleMarqueeMove(editor, { startX: 210, startY: 210, containerId: undefined, selectsSection: false }, 250, 240)
  assert.deepEqual(editor.selected, [childA.id])
})

test('a marquee move dragged backwards builds the same rectangle', () => {
  const { graph, page, frame } = scene()
  const editor = fakeEditor(graph, page)
  handleMarqueeMove(editor, { startX: 200, startY: 140, containerId: undefined, selectsSection: false }, 0, 90)
  assert.deepEqual(editor.state.marquee, { x: 0, y: 90, width: 200, height: 50 })
  assert.deepEqual(editor.selected, [frame.id])
})

test('a click on a section without a drag selects the section; with a drag it does not', () => {
  const graph = new SceneGraph()
  const page = graph.createNode('PAGE', null, { name: 'Page' })
  const section = graph.createNode('SECTION', page.id, { name: 'Section', x: 0, y: 0, width: 300, height: 300 })
  const editor = fakeEditor(graph, page, { marquee: { x: 10, y: 10, width: 0, height: 0 } })
  finishMarquee(editor, { startX: 10, startY: 10, containerId: section.id, selectsSection: true })
  assert.deepEqual(editor.selected, [section.id])
  assert.equal(editor.state.marquee, null)

  // A real drag (past the threshold) never falls back to selecting the section.
  const dragged = fakeEditor(graph, page, { marquee: { x: 10, y: 10, width: 40, height: 40 } })
  finishMarquee(dragged, { startX: 10, startY: 10, containerId: section.id, selectsSection: true })
  assert.deepEqual(dragged.selected, [])
})
